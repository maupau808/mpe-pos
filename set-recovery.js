// An open set sale belongs to one register tab. Only its lines and sale type
// survive a restart. Never serialize the Clear/Undo screen or customer fields.
(() => {
  'use strict';
  const prefix = 'mpeSetDraft1:', pointer = 'mpeSetActive1';
  const tabs = new Map();
  let current = 1, started = false, restoring = false, generation = 0, warned = false;

  function trouble() {
    if (!warned) flashScanCommand('Could not keep a recovery copy. Keep this sale open.', 'warn');
    warned = true;
  }

  function remember() {
    try {
      const entry = tabs.get(current);
      if (entry) sessionStorage.setItem(pointer, entry.key);
      else sessionStorage.removeItem(pointer);
    } catch { trouble(); }
  }

  function discard(tab) {
    const entry = tabs.get(tab);
    if (!entry) return;
    try { localStorage.removeItem(entry.key); } catch { trouble(); return; }
    tabs.delete(tab);
    entry.release?.();
    if (tab === current) remember();
  }

  function empty() {
    return !MPE_EDIT_SESSION_PAGE && !_currentTxnId && !_reprintSource && !_quoteSource &&
      !tabs.has(current) && !posSaleHasContent() && !_regDeposit.cents &&
      !['cvEntry', 'docPO', 'docReceivedBy', 'custState', 'tenderReference'].some(id => document.getElementById(id)?.value.trim());
  }

  function read(key) {
    if (!key?.startsWith(prefix)) return;
    try {
      const data = JSON.parse(localStorage.getItem(key));
      if (Array.isArray(data?.lines) && data.lines.length && data.lines.every(line => typeof line?.pn === 'string')) return data;
    } catch { /* A damaged entry must not affect other drafts or the register. */ }
  }

  function hideOffers() {
    generation++;
    document.querySelectorAll('.set-resume').forEach(el => el.remove());
  }

  // Browser tabs may inherit a copy of sessionStorage. An exclusive lock
  // protects the original even then, and disappears on crash or restart.
  function claim(tab, key, resume) {
    navigator.locks.request(key, { ifAvailable: true }, lock => {
      if (!lock) return offers();
      if (resume) {
        const data = read(key);
        if (!data || current !== tab || !empty()) return offers();
        hideOffers();
        restoring = true;
        try {
          loadSaleLines(data.lines, { restoreSnapshot: true });
          data.lines.screen = { customer: [], doc: data.doc, presell: data.presell, stock: data.stock };
          restoreClearedScreen(data.lines);
          flashScanCommand('Sale restored. Check customer details before saving.', 'ok');
        } finally { restoring = false; }
        tabs.set(tab, { key });
        remember();
      }
      const entry = tabs.get(tab);
      if (entry?.key === key) return new Promise(resolve => { entry.release = resolve; });
    }).catch(trouble);
  }

  // A different session has no reliable sale identity. Offer its unclaimed
  // drafts only on an empty register. Recheck inside the lock before loading.
  async function offers() {
    hideOffers();
    if (!started || !empty() || !navigator.locks) return;
    const ticket = generation;
    try {
      const keys = Object.keys(localStorage).filter(key => key.startsWith(prefix));
      if (!keys.length) return;
      const { held, pending } = await navigator.locks.query();
      if (ticket !== generation || !empty()) return;
      const busy = new Set([...held, ...pending].map(lock => lock.name));
      for (const key of keys) {
        if (busy.has(key)) continue;
        const data = read(key);
        if (!data) continue;
        const line = data.lines.find(item => item.setInfo) || data.lines[0];
        const label = String(line.desc || line.pn).slice(0, 40) + (line.serial ? ' · SN …' + String(line.serial).slice(-5) : '');
        const when = new Date(data.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
        for (const target of [document.querySelector('.cv-entry'), document.querySelector('#searchRows')?.closest('table')]) {
          if (!target) continue;
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'set-resume drive-btn signin no-print';
          button.style.cssText = 'margin:4px 0 4px 8px;padding:8px 12px;font-size:14px;white-space:normal;overflow-wrap:anywhere;max-width:calc(100% - 8px)';
          button.textContent = 'Resume sale · ' + label + ' · ' + when;
          button.onclick = () => {
            if (!empty()) return flashScanCommand('Open an empty sale to resume these items.', 'warn');
            claim(current, key, true);
          };
          target.after(button);
        }
      }
    } catch { trouble(); }
  }

  function ready() {
    if (started || !loaded || MPE_EDIT_SESSION_PAGE) return;
    started = true;
    try {
      const key = sessionStorage.getItem(pointer);
      if (navigator.locks && read(key) && empty()) claim(current, key, true);
      else void offers();
    } catch { trouble(); }
  }

  function sync(active) {
    if (restoring || MPE_EDIT_SESSION_PAGE) return;
    if (!active || _currentTxnId || _reprintSource || _quoteSource) {
      if (tabs.has(current)) { discard(current); queueMicrotask(offers); }
      return;
    }
    try {
      if (!navigator.locks) return trouble();
      // captureSaleLines contains only sale lines. Array properties (including
      // Undo's .screen) deliberately do not survive JSON serialization.
      const lines = captureSaleLines().filter(line => ![line.pn, line.issue?.rawValue, line.desc, ...(line.serials || [])].some(licenseCaptureOpens));
      if (!lines.length) return discard(current);
      const data = { lines, doc: _docType === 'internal' ? 'receipt' : _docType,
        presell: document.getElementById('presellChk')?.checked, stock: cartStockSession };
      const payload = JSON.stringify(data);
      let entry = tabs.get(current);
      if (entry?.payload === payload) return;
      if (!entry) {
        hideOffers();
        entry = { key: prefix + crypto.randomUUID() };
        tabs.set(current, entry);
        claim(current, entry.key, false);
        remember();
      }
      localStorage.setItem(entry.key, JSON.stringify({ at: Date.now(), ...data }));
      entry.payload = payload;
      warned = false;
    } catch { trouble(); }
  }

  function activate(tab) {
    current = tab;
    remember();
    queueMicrotask(offers); // the browser replaces the rows after changing tabs
  }

  window.MPESetRecovery = { sync, ready, activate, discard, saved: () => discard(current) };
  window.addEventListener('focus', () => { if (started && !tabs.has(current)) void offers(); });
  window.addEventListener('storage', e => { if (e.key?.startsWith(prefix) && !e.newValue) void offers(); });
})();
