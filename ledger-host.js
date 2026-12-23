/* The real MPELedgerHost for ledger.html (the fake one is ledger-host-fixture.js, ?fixture=1). It picks the environment:
 *   app      window.mpeDesktop with role 'ledger' (POSDesktop/src/ledger-tab-preload.js): printDocument, openSale, google.*
 *   website  the register in window.parent (same origin, POS/index.html): its sheetsGet / sheetsAppend / sheetsBatchUpdate,
 *            googleSessionAvailable, _emailIdentity and the token it keeps in localStorage. Nothing is forked.
 * Both use this page's own copies of email-draft.js (MIME, body) and document-renderer.js (the template filler).
 *
 * Payments tab (header row = MPELedgerData.PAYMENT_COLUMNS): rows are written durably (createPaymentsStore): saved in
 * localStorage first, appended as text, read back exactly, and only then removed locally. A row left behind (offline, a
 * failed read-back) is retried on the next load and is shown meanwhile; a payment_id already on the sheet is never sent
 * twice. A missing Payments tab shows "Payments tab not set up yet" and everything else keeps working. This file NEVER
 * creates the tab by itself: setupPaymentsTab is run once, by hand, after Trevor's go.
 *
 * Customers tab (header Company, Contact, Phone, Email, Street, City, State, Zip, Added + J "QBO Id"): History edits append ONE
 * row here through the same store (createRowStore with the Customers settings), so the durability is identical. A missing
 * Customers tab reads as no rows; saving then says so. History never creates the tab or its header.
 *
 * readTransactions also appends this computer's unsent documents (mpe_print_history entries still waiting to sync, built by the
 * register's own row writer, MPELedgerData.transactionRowsForOrder) so a document just saved shows at once; the sheet's copy wins
 * once it lands. It only reads local storage. readTransactionsLocal() rebuilds that list from the last sheet read with no Sheets call.
 *
 * Also loaded by index.html (no host there): MPELedgerHostKit.createPaymentsStore writes the 'edit' mark after an in-place
 * save of a record opened from Ledger's Edit.
 * Browser: window.MPELedgerHostKit, and window.MPELedgerHost on ledger.html. Node: module.exports. Test: node POS/test_ledger_host.cjs
 */
(function (root, factory) {
  const L = root.MPELedgerData || (typeof require === 'function' ? require('./ledger-data.js') : null);
  const api = factory(root, L);
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else {
    root.MPELedgerHostKit = api;
    if (root.MPE_LEDGER_PAGE) { const env = api.environment(root); if (env) root.MPELedgerHost = api.createHost(env, root); }
  }
})(typeof globalThis === 'object' ? globalThis : this, function (root, L) {
  'use strict';
  const TXN_RANGE = 'Transactions!A:Y';
  const TXN_RANGES_OLD = ['Transactions!A:X', 'Transactions!A:W']; // an app older than the Received by column refuses A:Y (older than the PO column, A:X): read narrower, and the saved name is unknown
  const PAY_RANGE = 'Payments!A:K';
  const PAY_RANGE_OLD = 'Payments!A:J'; // an app older than 0.3.67 refuses A:K: read A:J, and store credit stays off (creditReady false)
  const PAY_APPEND = 'Payments!A1';
  const CUST_RANGE = 'Customers!A:K';
  const CUST_RANGE_OLD = 'Customers!A:J'; // an app older than 0.3.72 refuses A:K: read A:J, and the memo stays off (memoReady false)
  const CUST_APPEND = 'Customers!A1';
  const CUST_PENDING_KEY = 'mpe.ledger.pendingCustomers.v1';
  const CUST_MISSING_TEXT = 'Customers tab not set up yet';
  const QBO_FILE_ID = '1TVEYXRKC8E_Db-46IUBPSCkQaBBROWBF'; // "MPE QuickBooks History.json.gz" in the private Drive folder (read-only copy)
  const PENDING_KEY = 'mpe.ledger.pendingPayments.v1';
  const MISSING_TEXT = 'Payments tab not set up yet';
  // Screen action -> the bridge's kind (POS/ledger-tab.js, POSDesktop/src/pos-tabs.js ledgerSaleRequest).
  const SALE_KINDS = Object.freeze({ quote: 'quote-to-sale', copy: 'copy-sale', newInvoice: 'new-invoice', edit: 'edit' });
  const TITLES = { invoice: 'Invoice', quote: 'Quote', receipt: 'Receipt' };

  const s = v => String(v == null ? '' : v).trim();
  const m2 = n => (Math.round((Number(n) || 0) * 100) / 100).toFixed(2);
  const coded = (message, code) => Object.assign(new Error(message), { code });
  const notSignedIn = () => coded('Not signed in', 'not_signed_in');
  const gmailRefused = (w, e) => typeof w._gmailRefusal === 'function' && w._gmailRefusal(e)
    ? new Error('This computer needs Google to approve email again. On a sale screen press Email once and approve, then try again here.') : e;
  const isMissingTab = e => /Unable to parse range/i.test(s(e && e.message)); // Google's answer for a tab that does not exist
  const signedOutError = e => /not signed in|401|unauthenticated|invalid authentication|invalid_grant/i.test(s(e && e.message));
  const asText = row => row.map(v => "'" + s(v)); // USER_ENTERED keeps text as typed: no date or number guessing
  const sameCols = (cols, a, b) => cols.every((_, i) => s(a && a[i]) === s(b && b[i]));
  const sameRow = (a, b) => sameCols(L.PAYMENT_COLUMNS, a, b);
  // What a durable store needs to know about one tab. A row is "on the sheet" when a sheet row has the same id.
  const PAY_TAB = { range: PAY_RANGE, oldRange: PAY_RANGE_OLD, appendRange: PAY_APPEND, pendingKey: PENDING_KEY, missingText: MISSING_TEXT, missingCode: 'payments_missing',
    noun: 'payment', idOf: r => s(r[0]), same: sameRow };
  const CUST_TAB = { range: CUST_RANGE, oldRange: CUST_RANGE_OLD, appendRange: CUST_APPEND, pendingKey: CUST_PENDING_KEY, missingText: CUST_MISSING_TEXT, missingCode: 'customers_missing',
    noun: 'customer change', idOf: r => L.CUSTOMER_COLUMNS.map((_, i) => s(r && r[i])).join('\u0001'), same: (a, b) => sameCols(L.CUSTOMER_COLUMNS, a, b) };
  async function guard(promise) {
    try { return await promise; } catch (e) { throw signedOutError(e) ? notSignedIn() : e; }
  }

  // ---- Durable tab writes (Payments, Customers) ----
  // get(range) -> rows; append(range, rows) -> truthy, or false when signed out; storage: localStorage. tab: PAY_TAB or CUST_TAB.
  function createRowStore({ get, append, storage }, tab) {
    const { range, appendRange, pendingKey, idOf, same } = tab;
    let chain = Promise.resolve();
    const serial = fn => { const run = chain.then(fn, fn); chain = run.catch(() => {}); return run; };
    const pending = () => { try { const v = JSON.parse(storage.getItem(pendingKey) || '[]'); return Array.isArray(v) ? v : []; } catch (_) { return []; } };
    function keep(rows) {
      const text = JSON.stringify(rows);
      storage.setItem(pendingKey, text);
      if (storage.getItem(pendingKey) !== text) throw new Error('Could not save on this computer');
    }
    let wide = true; // false once the app refused the wide range (tab.oldRange read instead)
    async function read() {
      try {
        if (wide || !tab.oldRange) return await guard(get(range));
        return await guard(get(tab.oldRange));
      } catch (e) {
        if (wide && tab.oldRange && /not allowed/i.test(s(e && e.message))) { wide = false; return read(); }
        throw isMissingTab(e) ? coded(tab.missingText, tab.missingCode) : e;
      }
    }
    // Send what is waiting, then keep only what the sheet does not show exactly. Returns the sheet rows read last.
    async function flush(sheet) {
      const queue = pending();
      if (!queue.length) return sheet;
      const onSheet = id => sheet.find(r => idOf(r) === id);
      const missing = queue.filter(r => !onSheet(idOf(r)));
      if (missing.length) {
        if (await guard(append(appendRange, missing.map(asText))) === false) throw notSignedIn();
        sheet = await read();
      }
      const done = new Set(queue.filter(r => same(onSheet(idOf(r)), r)).map(idOf));
      keep(pending().filter(r => !done.has(idOf(r)))); // re-read: another tab may have queued meanwhile
      if (done.size < queue.length) throw new Error(`A ${tab.noun} could not be checked on the sheet. It stays saved here and is tried again.`);
      return sheet;
    }
    return {
      // True until the app refuses the wide range: store credit needs column K (Payments A:K).
      wide: () => wide,
      // Resolves only after every row reads back exactly.
      appendRows: rows => serial(async () => {
        const sheet = await read(); // a missing tab or signed-out stops here, before anything is kept
        const waiting = new Set(pending().map(idOf)); // the same row sent again (a retry after a crash) is never queued twice
        keep([...pending(), ...rows.filter(r => !waiting.has(idOf(r)))]);
        try { await flush(sheet); } catch (e) { if (e && typeof e === 'object') e.queued = true; throw e; } // the row is already kept here: callers say "saved on this computer"
      }),
      // Sheet rows plus anything still waiting on this computer (so the screen matches what will land).
      readAll: () => serial(async () => {
        let sheet = await read();
        try { sheet = await flush(sheet); } catch (_) { /* kept locally; next load tries again */ }
        const ids = new Set(sheet.map(idOf));
        return sheet.concat(pending().filter(r => !ids.has(idOf(r))));
      }),
      pending,
    };
  }

  const createPaymentsStore = deps => createRowStore(deps, PAY_TAB);

  // One-time setup, run by hand only after Trevor's go: adds the Payments tab and its header, then reads it back.
  async function setupPaymentsTab({ get, append, batchUpdate }) {
    const header = L.PAYMENT_COLUMNS.slice();
    let rows;
    try { rows = await get('Payments!A1:K1'); } catch (e) {
      if (!isMissingTab(e)) throw e;
      await batchUpdate([{ addSheet: { properties: { title: 'Payments' } } }]);
      rows = [];
    }
    if (rows.length && sameRow(rows[0], header)) return 'already set up';
    if (rows.length && rows[0].some(v => s(v))) throw new Error('The Payments tab has something else in row 1. Nothing was changed.');
    if (await append(PAY_APPEND, [asText(header)]) === false) throw notSignedIn();
    const back = await get('Payments!A1:K1');
    if (!back.length || !sameRow(back[0], header)) throw new Error('The Payments header could not be checked.');
    return 'created';
  }

  // ---- Ledger record -> the parsed shape History used (POS/index.html _parseTxnRows), for fillTxnIntoPOS ----
  function toHistory(r) {
    const d = s(r.sheetDate || r.date), customer = [r.name, r.company, r.street, r.city, r.region, r.zip].map(s);
    return {
      txnId: s(r.txnId), date: /^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}` : d,
      time: s(r.time), name: [s(r.name), s(r.company)].filter(Boolean).join(' / '), phone: s(r.phone), email: s(r.email),
      addr: s(r.addr), total: m2(r.total), docType: s(r.docType), docNumber: s(r.number), fromQuote: s(r.fromQuote), po: s(r.po),
      ...(r.receivedBy !== undefined ? { receivedBy: s(r.receivedBy) } : {}), // undefined = unknown (an older app could not read column Y): never turned into a blank
      customer: customer.some(Boolean) ? customer : null, presell: !!r.presell, contactConflict: !!r.contactConflict,
      ...(r.cardFee === true ? { cardFee: true } : {}), // the sale carried the 3% card fee: the register turns it on (it has no other copy on another computer)
      ...(Number(r.storeCredit) > 0 ? { storeCredit: Number(r.storeCredit) } : {}), // store credit this receipt used (dollars): the register shows it locked
      completedContact: Array.isArray(r.completedContact) ? r.completedContact.slice() : null,
      items: (r.items || []).map(i => ({ pn: s(i.pn), desc: s(i.desc), qty: s(i.qty), ea: i.pn === 'Note' ? '' : m2(i.ea),
        sub: i.pn === 'Note' ? '' : m2(i.sub), sn: (i.serialsSaved || i.serials || []).join(', '),
        ...(i.off > 0 && i.origEa > 0 ? { originalEa: m2(i.origEa), discountPerUnit: m2(i.off) } : {}),
        // saved cost, brand and flags (Transactions Q-S); a missing cost marks an old row, so the register falls back to Master
        ...(i.cost != null ? { cost: m2(i.cost) } : {}), ...(s(i.make) ? { make: s(i.make) } : {}), ...(s(i.flags) ? { flags: s(i.flags) } : {}) })),
    };
  }
  function saleRequest(kind, record) {
    const k = SALE_KINDS[kind];
    if (!k) throw new Error('unknown Ledger action ' + kind);
    return { kind: k, txn: toHistory(record) };
  }

  // ---- Edit session on the website: a hidden frame running the register page, answering once ----
  const EDIT_TIMEOUT_MS = 120000;
  function webEditSession(p, request) {
    return new Promise(resolve => {
      const doc = p.document, base = { v: 1, sessionId: request.sessionId, txnId: request.txn.txnId, ok: false };
      const frame = doc.createElement('iframe');
      frame.setAttribute('aria-hidden', 'true');
      frame.tabIndex = -1;
      frame.title = 'Saving an edit';
      frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:1024px;height:768px;border:0';
      let timer = null, done = false;
      const finish = result => {
        if (done) return;
        done = true; clearTimeout(timer);
        p.removeEventListener('message', onMessage);
        frame.remove();
        resolve(result);
      };
      const onMessage = event => {
        if (event.source !== frame.contentWindow || event.origin !== p.location.origin || !event.data) return;
        if (event.data.type === 'edit-ready') frame.contentWindow.postMessage({ type: 'edit-session', request }, p.location.origin);
        else if (event.data.type === 'edit-result' && event.data.result && event.data.result.sessionId === request.sessionId) finish(event.data.result);
      };
      p.addEventListener('message', onMessage);
      timer = setTimeout(() => finish({ ...base, code: 'timeout', message: 'The edit took too long. Check History before trying again.' }), EDIT_TIMEOUT_MS);
      frame.src = new URL('index.html?mpeEditSession=1', p.location.href).href;
      doc.body.append(frame);
    });
  }

  // ---- Item edit on the website: the register's real sale screen in a visible frame over History's middle column ----
  // p: the register window (parent), w: History's window. The frame lives in p's document (data-mpe-embed), position:fixed at
  // History's frame rect + the slot rect History sends (CSS px in History's viewport), above the History frame. Messages both ways
  // by postMessage, checked by source and origin. 60 s to the first ready state, then no timeout. Removed on the one result and
  // when History's page goes away (pagehide, A4). handlers: { onState(state) } (the website has no Cmd/Ctrl+W close).
  const EMBED_READY_MS = 60000;
  function webEmbedSession(p, w, request, handlers) {
    const doc = p.document, origin = p.location.origin, id = request.sessionId;
    const base = { v: 1, sessionId: id, txnId: request.txn.txnId, ok: false };
    const frame = doc.createElement('iframe');
    frame.setAttribute('data-mpe-embed', '1');
    frame.title = 'Editing ' + s(request.txn.docNumber);
    frame.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;border:0;background:#fff;z-index:20;visibility:hidden';
    let slot = null, rectSeq = -Infinity, ready = false, done = false, timer = null, finish;
    const place = () => {
      if (done) return;
      if (!slot || slot.hidden || !(slot.width > 0 && slot.height > 0)) { frame.style.visibility = 'hidden'; return; }
      const at = w.frameElement && w.frameElement.getBoundingClientRect ? w.frameElement.getBoundingClientRect() : { left: 0, top: 0 };
      Object.assign(frame.style, { left: Math.round(at.left + slot.x) + 'px', top: Math.round(at.top + slot.y) + 'px',
        width: Math.round(slot.width) + 'px', height: Math.round(slot.height) + 'px', visibility: 'visible' });
    };
    const onMessage = event => {
      if (event.source !== frame.contentWindow || event.origin !== origin || !event.data) return;
      const d = event.data;
      if (d.type === 'edit-ready') frame.contentWindow.postMessage({ type: 'edit-session', request }, origin);
      else if (d.type === 'edit-state' && d.state && d.state.sessionId === id) {
        if (!ready && d.state.ready) { ready = true; clearTimeout(timer); frame.focus(); }
        if (handlers && handlers.onState) handlers.onState(d.state);
      } else if (d.type === 'edit-result' && d.result && d.result.sessionId === id) finish(d.result);
    };
    const onHide = () => finish({ ...base, code: 'closed', message: 'History closed before the edit finished. Nothing was changed.' });
    const result = new Promise(resolve => {
      finish = out => {
        if (done) return;
        done = true; clearTimeout(timer);
        p.removeEventListener('message', onMessage); p.removeEventListener('resize', place); w.removeEventListener('pagehide', onHide);
        frame.remove();
        resolve(out);
      };
    });
    p.addEventListener('message', onMessage);
    p.addEventListener('resize', place);
    w.addEventListener('pagehide', onHide);
    timer = setTimeout(() => finish({ ...base, code: 'timeout', message: 'The sale screen did not open. Nothing was changed.' }), EMBED_READY_MS);
    frame.src = new URL('index.html?mpeEditSession=1&mpeEmbedded=1', p.location.href).href;
    doc.body.append(frame);
    return {
      result,
      rect(m) { if (!m || !(Number(m.seq) > rectSeq)) return; rectSeq = Number(m.seq); slot = m.hidden ? { hidden: true } : m.rect; place(); },
      command(c) { if (!done && frame.contentWindow) frame.contentWindow.postMessage({ type: 'edit-command', command: c }, origin); }, // the whole command, customer included
      saveCustomer: true,
      customerRef: true,   // the frame gets the whole command, so the save's customer may carry customerRef
      draftCustomer: true, // the frame's register shows the customer typed in History's panel (a draft is never saved)
      // A scan History caught in its own text box (a customer field): the frame's register adds it to the lines.
      scan(code) { if (!done && frame.contentWindow) frame.contentWindow.postMessage({ type: 'edit-scan', value: s(code).slice(0, 512) }, origin); },
    };
  }

  // ---- Environment ----
  function storageOf(w) { try { return w.localStorage; } catch (_) { return null; } }
  function environment(w) {
    const d = w.mpeDesktop;
    if (d && d.role === 'ledger' && d.google) {
      const store = storageOf(w);
      let digit = '';
      try { digit = s(store && store.getItem('mpeRegisterDigitV1')); } catch (_) { /* blocked storage */ }
      if (!/^[12345]$/.test(digit)) digit = /Macintosh/.test((w.navigator && w.navigator.userAgent) || '') ? '1' : '';
      return {
        kind: 'app', place: digit, storage: store,
        signedIn: async () => { const st = await d.google.getStatus(); return !!(st && st.connected); },
        get: range => d.google.sheetsGet(range),
        append: (range, rows) => d.google.sheetsAppend(range, rows),
        addSettingsTab: typeof d.google.addSettingsTab === 'function' ? () => d.google.addSettingsTab() : undefined, // app 0.3.71+
        // Gmail refused (sign-in older than the Gmail permission): History cannot sign in; the sale screen's Email can.
        identity: () => d.google.gmailIdentity().catch(e => { throw gmailRefused(w, e); }),
        sendMail: typeof d.google.sendGmail === 'function' ? raw => d.google.sendGmail(raw).catch(e => { throw gmailRefused(w, e); }) : undefined, // app 0.3.61+
        printDocument: request => d.printDocument(request),
        documentPayments: !!d.documentPayments,   // this app's own renderer prints `payments` and an after-tax order discount (older apps drop both)
        // Helcim pay links (app only; the Ledger tab's preload adds it once the app can talk to Helcim). Never on the website.
        helcim: d.helcim && typeof d.helcim.payLink === 'function' ? d.helcim : undefined,
        openSale: async request => { const r = await d.openSale(request); if (!r || !r.ok) throw new Error('The sale tab did not open'); },
        // App 0.3.64+: save customer fields through a hidden register page. Present only when the app says it can (never guessed from a method).
        editSession: d.editCapabilities && d.editCapabilities.silentEdit && typeof d.editSession === 'function' ? request => d.editSession(request) : undefined,
        // App 0.3.66+: the register's sale screen in History's middle column. Only when the app says it can and every method is there.
        embedEdit: d.editCapabilities && d.editCapabilities.embedEdit && ['editEmbed', 'editRect', 'editCommand', 'onEditState'].every(k => typeof d[k] === 'function') ? (request, handlers) => {
          const off = [d.onEditState(m => handlers.onState && handlers.onState(m)), typeof d.onEditClose === 'function' ? d.onEditClose(m => handlers.onClose && handlers.onClose(m)) : null];
          const result = Promise.resolve().then(() => d.editEmbed(request));
          result.then(() => off.forEach(u => typeof u === 'function' && u()), () => off.forEach(u => typeof u === 'function' && u()));
          // App 0.3.67+: the save command carries the customer typed in History's panel. 0.3.66 drops it, so History saves it after.
          return { result, rect: m => d.editRect(m), command: m => d.editCommand(m), saveCustomer: !!d.editCapabilities.saveCustomer, customerRef: !!d.editCapabilities.customerRef, draftCustomer: !!d.editCapabilities.draftCustomer };
        } : undefined,
        pdfRefresh: !!(d.editCapabilities && d.editCapabilities.pdfSave),
        scan: typeof d.scan === 'function' ? value => d.scan(value) : undefined, // app 0.3.49+
        setType: typeof d.setType === 'function' ? (id, num, from, to) => d.setType(id, num, from, to) : undefined, // app 0.3.57+
        openPdf: typeof d.openPdf === 'function' ? number => d.openPdf(number) : undefined, // app 0.3.52+
        saveDrivePdf: typeof d.saveDrivePdf === 'function' ? request => d.saveDrivePdf(request) : undefined, // app 0.3.80+: replaces an invoice's Drive PDF after a due date change
        // Mac app only: main exposes qboRefresh on darwin, so Windows has none and History says "Refresh on the Mac".
        refreshQboOne: typeof d.qboRefreshOne === 'function' ? (kind, id) => d.qboRefreshOne(kind, id) : undefined, // Mac app that has the one-record refresh; an older Mac app keeps the whole-file button
        refreshQbo: typeof d.qboRefresh === 'function' ? () => d.qboRefresh() : undefined,
        // Main downloads, gunzips and keeps the copy; { unchanged: true } or { text, modifiedTime }.
        qboHistory: typeof d.qboHistory === 'function' ? async known => {
          const r = await d.qboHistory(known);
          return r && r.text ? { data: JSON.parse(r.text), modifiedTime: r.modifiedTime } : r;
        } : undefined,
      };
    }
    const p = w.parent;
    if (p && p !== w && typeof p.sheetsGet === 'function') {
      const token = () => { try { return p.localStorage.getItem('gToken') || ''; } catch (_) { return ''; } };
      return {
        kind: 'web', place: '9', storage: storageOf(w),
        signedIn: async () => !!p.googleSessionAvailable(),
        get: range => p.sheetsGet(range, { retryThrottle: false }),
        append: (range, rows) => p.sheetsAppend(range, rows),
        batchUpdate: requests => p.sheetsBatchUpdate(requests),
        addSettingsTab: () => p.sheetsBatchUpdate([{ addSheet: { properties: { title: 'Settings' } } }]),
        // Change to (website): the same checked one-cell write the app's main process does (google-service setTransactionType).
        setType: typeof p.sheetsUpdate === 'function' ? async (id, num, from, to) => {
          const rows = await p.sheetsGet('Transactions!A:P', { retryThrottle: false });
          const at = rows.findIndex(r => s(r[0]).toUpperCase() === 'TXN' && s(r[1]) === id);
          if (at < 0) throw new Error('Sale not found on the sheet');
          if (s(rows[at][15]) !== s(num) || s(rows[at][14]).toLowerCase() !== from) throw new Error('The sale changed. Reload History and try again.');
          await p.sheetsUpdate(`Transactions!O${at + 1}`, [[to]]);
          const back = await p.sheetsGet(`Transactions!O${at + 1}`, { retryThrottle: false });
          if (s((back[0] || [])[0]) !== to) throw new Error('The new type could not be verified');
          return { ok: true };
        } : undefined,
        identity: () => p._emailIdentity(token()),
        async sendMail(raw) { // the email window's Send (a person presses it)
          const resp = await w.fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
            method: 'POST', headers: { Authorization: 'Bearer ' + token(), 'Content-Type': 'application/json' },
            body: JSON.stringify({ raw }),
          });
          if (resp.status === 401 || resp.status === 403) throw notSignedIn();
          const data = await resp.json();
          if (!resp.ok || !data.id) throw new Error((data.error && data.error.message) || 'HTTP ' + resp.status);
          return data;
        },
        openSale: async request => { p.postMessage(request, w.location.origin); },
        // The website saves an edit in a hidden copy of the register (same origin, same saved data), so the sale on screen is never touched.
        editSession: request => webEditSession(p, request),
        // The editor accepts messages only from its parent register. Start the
        // session there so the sender is the register, never a sibling iframe.
        embedEdit: (request, handlers) => (p.MPELedgerHostKit?.webEmbedSession || webEmbedSession)(p, w, request, handlers),
        pdfRefresh: false,
        // Ask Drive for the version first so open History pages see payment and void results.
        qboHistory: typeof w.DecompressionStream === 'function' ? async known => {
          const url = 'https://www.googleapis.com/drive/v3/files/' + QBO_FILE_ID;
          const read = async query => {
            const resp = await w.fetch(url + query, { headers: { Authorization: 'Bearer ' + token() }, cache: 'no-store' });
            if (resp.status === 401 || resp.status === 403) throw notSignedIn();
            if (!resp.ok || !resp.body) throw new Error('HTTP ' + resp.status);
            return resp;
          };
          const { modifiedTime } = await (await read('?fields=modifiedTime')).json();
          if (known && known === modifiedTime) return { unchanged: true, modifiedTime };
          const resp = await read('?alt=media');
          return { data: await new w.Response(resp.body.pipeThrough(new w.DecompressionStream('gzip'))).json(), modifiedTime };
        } : undefined,
      };
    }
    return null;
  }

  const newSessionId = () => 'e' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  // The shared print/PDF kit for the filled document template (History, and the register's website Print and Save PDF): the template is
  // fetched once (document-template.html beside the page) and kept; pages() fills it with document-renderer.js; printPages() prints
  // each page through a hidden frame and the browser's print dialog; pdfBlob() makes one page a PDF (needs html2canvas and html2pdf).
  // w: the window. getSettings: optional, the app's saved Document settings (default: the renderer's own wording).
  function documentTools(w, getSettings) {
    const doc = w.document;
    function pages(request) {
      return readTemplate().then(t => L.documentPages(request, w.MPEDocumentRenderer, t, getSettings && getSettings()));
    }
    let template = null;
    function readTemplate() {
      if (template) return template;
      template = new Promise((ok, fail) => {
        const x = new w.XMLHttpRequest();
        x.open('GET', 'document-template.html');
        x.onload = () => (x.status === 200 ? ok(x.responseText) : fail(new Error('template')));
        x.onerror = () => fail(new Error('template'));
        x.send();
      });
      template.catch(() => { template = null; });
      return template;
    }
    async function frameFor(html) {
      const frame = doc.createElement('iframe');
      frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:816px;height:1056px;border:0';
      frame.setAttribute('aria-hidden', 'true');
      doc.body.append(frame);
      await new Promise(ok => { frame.onload = ok; frame.srcdoc = html; });
      return frame;
    }
    // Browser print of the filled template (website, or the app's fallback when it has no cached template).
    async function printPages(list) {
      for (const html of list) {
        const frame = await frameFor(html);
        // In the app print() returns before the dialog reads the page, so keep the frame until afterprint (or a minute).
        try {
          const done = new Promise(ok => { frame.contentWindow.addEventListener('afterprint', ok, { once: true }); setTimeout(ok, 60000); });
          frame.contentWindow.focus(); frame.contentWindow.print();
          await done;
        } finally { frame.remove(); }
      }
    }
    // The customer copy as a PDF blob: the email attachment and Download.
    async function pdfBlob(html) {
      if (typeof w.html2canvas !== 'function' || typeof w.html2pdf !== 'function') throw new Error('The PDF maker did not load');
      const frame = await frameFor(html);
      try {
        const canvas = await w.html2canvas(frame.contentDocument.documentElement, { scale: 2, useCORS: true, backgroundColor: '#ffffff', windowWidth: 816 });
        return await w.html2pdf().set({ margin: 0, image: { type: 'jpeg', quality: 0.98 }, jsPDF: { unit: 'mm', format: 'letter', orientation: 'portrait' } })
          .from(canvas, 'canvas').outputPdf('blob');
      } finally { frame.remove(); }
    }
    return { pages, readTemplate, printPages, pdfBlob };
  }

  // Documents saved on THIS computer and not on the sheet yet (the register pushes in the background, about 2 s after Save), built with
  // the register's own row writer so History shows them at once. Read-only: only reads this computer's storage, writes nothing.
  // Skipped: a txnId already on the sheet (the sheet's copy wins), an entry that needs a look, one not waiting to sync, and one the
  // register already pushed (so a sale removed from the sheet is never brought back). parseTransactions keeps the first copy of an id.
  // pushedThen (local rebuilds only): the pushed ids when the sheet was last read. An entry pushed AFTER that read is not on those rows
  // yet, so it still shows (saved while History was hidden and pushed before it was shown); one pushed before it and absent stays out.
  function unsentRows(storage, sheetRows, pushedThen) {
    try {
      const list = JSON.parse((storage && storage.getItem('mpe_print_history')) || '[]');
      if (!Array.isArray(list)) return [];
      const onSheet = new Set(sheetRows.filter(r => r && String(r[0]).toUpperCase() === 'TXN').map(r => s(r[1])));
      const pushed = pushedIds(storage);
      const out = [];
      for (const o of list) {
        if (!o || o.needsLook || !o.txnId || onSheet.has(s(o.txnId)) || !Array.isArray(o.items)) continue;
        if (pushedThen ? !(o.historySyncPending || (pushed.has(o.txnId) && !pushedThen.has(o.txnId))) : !o.historySyncPending || pushed.has(o.txnId)) continue;
        const at = new Date(o.date);
        if (!Number.isFinite(+at)) continue;
        try { out.push(...L.transactionRowsForOrder(o, o.txnId, at)); } catch (_) { /* one bad entry never hides History */ }
      }
      return out;
    } catch (_) { return []; }
  }

  const pushedIds = storage => { try { return new Set(JSON.parse((storage && storage.getItem('mpe_pushed_txn')) || '[]')); } catch (_) { return new Set(); } };

  // ---- The host the page uses (contract: POS/ledger.js header) ----
  function createHost(env, w) {
    const doc = w && w.document;
    const store = createPaymentsStore({ get: env.get, append: env.append, storage: env.storage });
    const customers = createRowStore({ get: env.get, append: env.append, storage: env.storage }, CUST_TAB);
    let cycle = null, sheet = null, shown = [], yKnownNow = true, pushedThen = new Set(); // the last sheet read, and the unsent rows shown with it (readTransactionsLocal)
    function note(text) {
      const el = doc && doc.getElementById('hostNote');
      if (el) { el.textContent = text; el.hidden = !text; }
    }
    function payments() { // readPayments and readMarks share one read per load
      if (cycle) return cycle;
      const run = store.readAll().then(rows => { note(''); return rows; }, e => {
        if (e.code !== 'payments_missing') throw e;
        note(MISSING_TEXT);
        return [L.PAYMENT_COLUMNS.slice()];
      });
      cycle = run;
      run.then(() => { cycle = null; }, () => { cycle = null; });
      return run;
    }
    async function signedIn() { if (!(await guard(env.signedIn()))) throw notSignedIn(); }
    async function mark(kind, record) { // a mark that cannot be stored (no Payments tab) is skipped, never blocks
      try { await store.appendRows([L.buildMarkRow({ kind, txnId: record.txnId, invoice_number: record.number, place: env.place })]); }
      catch (e) { if (e.code !== 'payments_missing') throw e; }
    }
    // A timeline mark for an output (print, PDF): never blocks or fails the print itself.
    async function quietMark(kind, record, note) {
      try { await store.appendRows([L.buildMarkRow({ kind, txnId: record.txnId, invoice_number: record.number, place: env.place, note })]); }
      catch (e) { if (w && w.console) w.console.warn('[MPE] History mark skipped:', e && e.message); }
    }
    const { pages, printPages, pdfBlob } = documentTools(w, () => host.documentSettings);
    const pdfB64 = async html => w._blobToB64(await pdfBlob(html));

    const host = {
      environment: env.kind,
      place: env.place,
      honoluluToday: () => L.honoluluToday(),
      // An app older than the Received by column refuses A:Y, one older than the PO column refuses A:X too: fall back A:Y -> A:X -> A:W so
      // History still opens (saved name, then PO #, blank) until it updates. Only the app's "not allowed" answer falls back; any other
      // error (a network blip) stops the read, so a name is never silently dropped. yKnown() says whether the last read could see column Y.
      async readTransactions() {
        await signedIn();
        let rows, known = true;
        const before = pushedIds(env.storage); // before the read starts: a sale pushed while it runs still shows
        for (const range of [TXN_RANGE, ...TXN_RANGES_OLD]) {
          try { rows = await guard(env.get(range)); break; }
          catch (e) { if (e && e.code === 'not_signed_in') throw e; if (!/not allowed/i.test(s(e && e.message)) || range === TXN_RANGES_OLD[1]) throw e; known = false; }
        }
        if (!Array.isArray(rows)) return rows;
        yKnownNow = known;
        sheet = rows;
        pushedThen = before;
        shown = unsentRows(env.storage, rows);
        return rows.concat(shown);
      },
      yKnown: () => yKnownNow, // false when the last read came through A:X / A:W: a saved Received by cannot be seen
      // The same rows with no Sheets call: the sheet rows of the last readTransactions() plus this computer's documents as they are now
      // (History runs it when the register's storage changes). A document that was shown unsent and has since been pushed stays until
      // the next full read brings the sheet's copy, so it never blinks out. null before the first read.
      readTransactionsLocal() {
        if (!sheet) return null;
        const fresh = unsentRows(env.storage, sheet, pushedThen), have = new Set(fresh.map(r => s(r[1])));
        const onSheet = new Set(sheet.filter(r => r && String(r[0]).toUpperCase() === 'TXN').map(r => s(r[1])));
        shown = fresh.concat(shown.filter(r => !have.has(s(r[1])) && !onSheet.has(s(r[1]))));
        return sheet.concat(shown);
      },
      readPayments: () => payments(),
      pendingPayments: store.pending,
      // Store credit needs Payments column K; false on an app that refuses A:K (older than 0.3.67). Known after the first read.
      creditReady: () => store.wide(),
      async readMarks() { return L.parseMarks(await payments()); },
      appendPaymentRows: rows => store.appendRows(rows),
      // The Customers tab (A:K) plus any edit still waiting on this computer; a missing tab reads as no rows.
      async readCustomers() {
        try { return await customers.readAll(); } catch (e) { if (e.code === 'customers_missing') return []; throw e; }
      },
      appendCustomerRows: rows => customers.appendRows(rows),
      // The customer memo needs Customers column K; false on an app that refuses A:K. Known after the first read.
      memoReady: () => customers.wide(),
      async reprint(record, request) {
        // Every type, receipts too: the app prints the filled template to the counter printer (browser print is a no-op there).
        // An app without documentPayments would print an after-tax discount document with the wrong totals: the page prints it instead.
        if (env.printDocument && (env.documentPayments || !(request.totals && request.totals.discount_after_tax))) {
          const r = await env.printDocument(request);
          if (r && r.ok) { if (r.printed !== false) await quietMark('print', record, 'reprint'); return r; } // { printed: false }: closed without printing
          if (!(r && r.fallback)) throw new Error('The printer did not take it');
        }
        await printPages(await pages(request));
        await quietMark('print', record, 'reprint');
      },
      // The email window's starting fields and the document pages it shows (and attaches). Nothing is sent here.
      async emailPrepare(record, request, payLink) { // payLink (optional): the invoice's Helcim pay page, from its 'paylink' mark
        const title = TITLES[request.type] || 'Receipt', number = request.number;
        const [identity, list] = await Promise.all([guard(env.identity()), pages(request)]);
        const order = { payLink: s(payLink), payOptions: request.pay_options, customer: { name: record.name }, request };   // the mini invoice reads the same request the PDF is made from
        return { from: identity.email, accountEmail: identity.accountEmail || identity.email, signature: identity.signature || '', aliases: identity.aliases, to: s(record.email), pages: [list[0]], attachment: number + '.pdf',
          subject: `${title} ${number} - Maui Power Equipment`, message: w.buildEmailBody(order, title, number, '', '').text, canSend: !!env.sendMail };
      },
      // Send: only from the email window's Send button. Then one 'email_sent' mark (note = who it went to) for the timeline.
      async sendEmail(record, prep, f) {
        if (!env.sendMail) throw new Error('This app needs its update to send email.');
        const pdf = await pdfB64(prep.pages[0]);
        const raw = w._b64UrlUtf8(w._buildEmailMime(f.to, f.subject, f.text, prep.attachment, pdf, f.html, f.from || prep.from, f.cc, f.bcc));
        await guard(env.sendMail(raw));
        await quietMark('email_sent', record, [f.to, f.cc].filter(Boolean).join(', ').slice(0, 300));
      },
      openInNewSale: ({ kind, txn }) => env.openSale(saleRequest(kind, txn)),
      // Customer fields on one saved document, saved by the register in the background. Missing on an older app (fields stay read-only).
      // patch: only the fields that changed (a cleared field is ''), plus updateInfo. Resolves with the register's one result.
      editSession: env.editSession ? async (record, patch, extra) => {
        const fingerprint = s(record.fingerprint);
        const base = { v: 1, ok: false, txnId: s(record.txnId) };
        if (!fingerprint) return { ...base, code: 'open_sale_screen', message: 'This one has to be changed on the sale screen. Nothing was changed.' };
        const id = newSessionId();
        const out = await env.editSession({ v: 1, kind: 'edit', mode: 'silent', sessionId: id, txn: { ...toHistory({ ...record, storeCredit: extra && extra.storeCredit }), cardFee: !!(extra && extra.cardFee) }, loaded: { fingerprint }, patch });
        return out && typeof out === 'object' ? out : { ...base, sessionId: id, code: 'closed', message: 'The edit closed before it finished. Check History before trying again.' };
      } : undefined,
      // The one Edit: the register's sale lines in History's middle column. RAW record, never withDeposit (R11); History writes
      // nothing to Transactions, the register's one save path does. handlers: { onState(state), onClose(msg) }. Returns at once
      // { sessionId, result: Promise<the one result>, rect(msg), command(msg), saveCustomer, customerRef, scan (website) }.
      // customerRef: the save's customer may carry customerRef (the picked customer's 'q:<id>' or 'k:<key>').
      editEmbed: env.embedEdit ? (record, extra, handlers) => {
        const fingerprint = s(record.fingerprint), sessionId = newSessionId();
        const base = { v: 1, ok: false, txnId: s(record.txnId), sessionId };
        const closed = { ...base, code: 'closed', message: 'The edit closed before it finished. Check History before trying again.' };
        if (!fingerprint) return { sessionId, rect() {}, command() {}, result: Promise.resolve({ ...base, code: 'open_sale_screen', message: 'This one has to be changed on the sale screen. Nothing was changed.' }) };
        const request = { v: 1, kind: 'edit', mode: 'embedded', sessionId,
          txn: { ...toHistory({ ...record, storeCredit: extra && extra.storeCredit }), cardFee: !!(extra && extra.cardFee),
            ...(extra?.paperEdit ? { paperEdit: extra.paperEdit } : {}) }, loaded: { fingerprint } };
        const one = env.embedEdit(request, handlers || {});
        return { sessionId, rect: one.rect, command: one.command, saveCustomer: !!one.saveCustomer, customerRef: !!one.customerRef, draftCustomer: !!one.draftCustomer, scan: one.scan,
          result: Promise.resolve(one.result).then(out => (out && typeof out === 'object' ? out : closed), () => closed) };
      } : undefined,
      // Transactions saved on THIS computer and not yet on the sheet (History reads the sheet, so it must say so). A set of txnIds.
      pendingTxnIds() {
        try {
          const list = JSON.parse((env.storage && env.storage.getItem('mpe_print_history')) || '[]');
          return new Set((Array.isArray(list) ? list : []).filter(o => o && o.historySyncPending && !o.needsLook).map(o => s(o.txnId)));
        } catch (_) { return new Set(); }
      },
      parkedTxnIds() {
        try {
          const list = JSON.parse((env.storage && env.storage.getItem('mpe_print_history')) || '[]');
          return new Set((Array.isArray(list) ? list : []).filter(o => o && o.needsLook && o.historySyncPending).map(o => s(o.txnId)));
        } catch (_) { return new Set(); }
      },
      // A keyboard-style scan caught on this page goes to the last sale tab (app only; the website's register catches its own).
      scan: env.scan,
      // Download: the same document Print makes (customer copy), saved as <number>.pdf. Any type, app or website.
      async downloadPdf(record, request) {
        const blob = await pdfBlob((await pages(request))[0]);
        const a = w.document.createElement('a'), url = w.URL.createObjectURL(blob);
        a.href = url; a.download = (request.number || record.number || 'document') + '.pdf';
        w.document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => w.URL.revokeObjectURL(url), 60000);
        await quietMark('pdf', record);
      },
      // Change a sale's type in place (invoice, receipt, quote). Missing on app 0.3.56 and older.
      setType: env.setType ? (record, to) => guard(env.setType(record.txnId, record.number, record.kind, to)) : undefined,
      refreshQbo: env.refreshQbo,
      refreshQboOne: env.refreshQboOne,
      saveDrivePdf: env.saveDrivePdf ? request => guard(env.saveDrivePdf(request)) : undefined,
      helcim: env.helcim, // { ready, payLink, status } or undefined
      readQboHistory: env.qboHistory ? known => guard(env.qboHistory(known)) : undefined,
      // One-time, by hand, after Trevor's go (website only: the app's Ledger tab has no tab-adding permission).
      setupPaymentsTab: env.batchUpdate ? () => setupPaymentsTab(env) : undefined,
      // The shop-wide Review QR switch (POS/shop-settings.js): Settings!A:D read, Settings!A1 append, the tab added on its first write.
      shopSettings: root.MPEShopSettings ? root.MPEShopSettings.create({ get: env.get, append: env.append, addTab: env.addSettingsTab,
        storage: env.storage, place: root.MPEShopSettings.placeLabel(env.place, env.kind === 'app') }) : undefined,
    };
    return host;
  }

  // A11: before an email goes out, re-read the sheet and compare this document's rows with the ones the email window opened with. Throws a plain
  // sentence when they differ or the read fails: never send unchecked. QuickBooks records have no sheet rows and are not checked.
  async function documentUnchanged(h, r) {
    if (r.source === 'qbo') return;
    let rows;
    try { rows = await h.readTransactions(); } catch (_) { throw new Error('Could not check that this document is still current. Try again.'); }
    const at = (rows || []).findIndex(row => String(row[0]).toLowerCase() === 'txn' && String(row[1]) === r.txnId);
    if (at < 0 || !L.transactionRowsMatch(rows.slice(at, L.transactionBlockEnd(rows, at, r.txnId)), r.fingerprint)) throw new Error('This document changed. Close and open Email again.');
    return rows;
  }
  // Both invoice email windows check the saved document and its remaining balance at Add and again at Send.
  async function verifyPayLinkInvoice(h, r, url, settings) {
    const [txnRows, paymentRows] = await Promise.all([documentUnchanged(h, r), h.readPayments()]);
    // readAll also includes local rows still waiting to sync. Never share an unverified link.
    const pending = h.pendingPayments?.() || [];
    if (pending.some(row => row[2] === r.txnId || (!row[2] && row[1] === r.number)))
      throw new Error('Invoice payments are waiting to sync. Try again in a moment.');
    const model = await L.create({ txnRows, paymentRows, yKnown: h.yKnown?.() !== false });
    const live = model.records.find(x => x.txnId === r.txnId);
    if (!live || !L.canRequestPayLink(live) || live.number !== r.number || m2(live.total) !== m2(r.total)
        || m2(live.balance) !== m2(r.balance) || live.paymentsLive.some(p => pending.some(row => row[0] === p.payment_id)))
      throw new Error('Invoice balance changed. Close and open Email again.');
    if (model.records.some(x => x.txnId !== r.txnId && x.kind === 'invoice' && x.number === r.number))
      throw new Error('More than one invoice has this number. Check History before adding a link.');
    const marks = L.parseMarks(paymentRows);
    const mark = marks.paylinks[live.txnId] || marks.paylinks[live.number];
    const link = L.canReusePayLink(live, mark, settings) && !L.payLinkStale(live, marks) ? mark : null;
    if (url && link?.url !== url) throw new Error('Payment link changed. Close and open Email again.');
    return { live, link };
  }

  // Only the saved Bill To and merchandise lines belong on the provider's invoice.
  // Never forward the email recipient, private notes, serials, cost, or raw sheet rows.
  function requestDetails(live, useRequest, totals) {
    const field = v => s(v).replace(/[\s\x00-\x1f\x7f]+/g, ' ').slice(0, 120);
    const c = L.isPlaceholderBuyer(live) ? {} : live;
    const buyer = { name: field(c.name), company: field(c.company) };
    if (!useRequest) return buyer;
    const split = L.splitOrderDiscount(live.items.filter(i => !/^note$/i.test(i.pn)));
    const items = split.items.filter(i => Number(i.qty) > 0 && (i.pn || i.desc));
    // Use the customer PDF's totals. Never guess tax, treat a payment as a
    // discount, or price an incomplete set of rows as the entire invoice.
    const cents = v => Math.round(Number(v) * 100);
    let pricing;
    if (totals) {
      const subtotal = cents(totals.subtotal), tax = cents(totals.tax), fee = cents(totals.card_fee);
      const rounding = cents(totals.rounding), discount = cents(totals.discount_after_tax || 0);
      if (cents(totals.total) !== cents(live.total) || subtotal + tax + fee + rounding - discount !== cents(live.total) ||
          cents(split.discount) !== discount || cents(split.items.reduce((n, i) => n + i.sub, 0)) !== subtotal)
        throw new Error('Invoice totals changed. Reopen Email to check the sale.');
      pricing = { subtotal, tax, fee, rounding, discount, complete: items.length === split.items.length && items.length <= 20,
        lines: items.slice(0, 20).map(i => ({ unit: cents(i.ea), amount: cents(i.sub), off: cents(i.off || 0) })) };
    }
    return {
      ...buyer, paymentRequest: true,
      sale: {
        phone: field(c.phone), email: field(c.email), street: field(c.street),
        city: field(c.city), region: field(c.region), zip: field(c.zip),
        invoiceTotal: Number(live.total), date: field(live.date),
        items: items.slice(0, 20).map(i => ({ sku: field(i.pn), description: field(i.desc), qty: Number(i.qty) })),
        more: items.length > 20, ...(pricing && { pricing }),
      },
    };
  }

  // A request is a zero-dollar mark. Both screens wait for the same checked write before offering the link.
  async function addPayLink(h, r, paymentOptions, totals) {
    if (!L.canRequestPayLink(r)) return { ok: false, message: 'Check the remaining balance before adding a link.' };
    let out;
    const useRequest = h.helcim.canPaymentRequest === true;
    if (useRequest) {
      const fresh = await verifyPayLinkInvoice(h, r, '', { enabled: true, ...paymentOptions });
      if (fresh.link) return { ok: false, message: 'A link already exists. Reopen Email to change it.' };
      r = fresh.live;
    }
    const details = requestDetails(r, useRequest, totals);
    try { out = await h.helcim.payLink({ ...details, paymentOptions, txnId: r.txnId, number: r.number, total: Number(r.balance) }); }
    catch (_) { out = null; }
    if (!out || !out.ok || !s(out.url) || (useRequest && (!out.paymentRequest || !out.helcimInvoiceId))) return { ok: false, message: s(out && out.message) || 'Helcim did not answer. Try again.' };
    if (useRequest) {
      const fresh = await verifyPayLinkInvoice(h, r, '', { enabled: true, ...paymentOptions });
      if (fresh.link && fresh.link.url !== out.url) throw new Error('A link was added on another register. Reopen Email.');
      if (fresh.link) return { ok: true, url: out.url };
    }
    await h.appendPaymentRows([L.buildMarkRow({ kind: 'paylink', paymentRequest: useRequest, linkTotal: r.total, linkBalance: r.balance, paymentOptions, txnId: r.txnId, invoice_number: r.number, note: `${out.url}|${out.helcimInvoiceId}`, place: h.place || '' })]);
    return { ok: true, url: out.url };
  }

  // The previous request stays in the audit trail. Only a checked, different Helcim invoice may supersede it.
  async function replacePayLink(h, r, url, settings, paymentOptions, confirmId, cancelOld, totals) {
    const { live, link } = await verifyPayLinkInvoice(h, r, url, settings);
    if (!h.helcim?.canReplaceLink || !url || !link?.helcimInvoiceId) throw new Error('Reopen Email to check the old link.');
    const revision = link.revision || 1;
    const useRequest = h.helcim.canPaymentRequest === true;
    const out = await h.helcim.payLink({ ...requestDetails(live, useRequest, totals), number: live.number, txnId: live.txnId, total: live.balance, paymentOptions,
      linkAction: { kind: 'replace', id: link.helcimInvoiceId, revision, ...(link.paymentRequest ? { fromRequest: true } : {}), ...(confirmId ? { confirmId } : {}),
        ...(cancelOld === true && !confirmId && h.helcim.canCancelAndReplace === true ? { cancelOld: true, url } : {}) } });
    if (!useRequest && out?.confirmId) return { confirmId: out.confirmId, number: out.number };
    if (!out?.ok || (useRequest && !out.paymentRequest) || !out.url || out.url === url || !out.helcimInvoiceId || out.helcimInvoiceId === link.helcimInvoiceId)
      throw new Error(out?.message || 'Helcim did not return a new link.');
    const fresh = await verifyPayLinkInvoice(h, r, url, settings);
    if (fresh.link.helcimInvoiceId !== link.helcimInvoiceId) throw new Error('The link changed. Reopen Email.');
    await h.appendPaymentRows([L.buildMarkRow({ kind: 'paylink', paymentRequest: useRequest, linkRevision: revision + 1, linkTotal: live.total,
      linkBalance: live.balance, paymentOptions, txnId: live.txnId, invoice_number: live.number,
      note: out.url + '|' + out.helcimInvoiceId, place: h.place || '' })]);
    return { url: out.url, revision: revision + 1 };
  }

  async function checkHostedLink(h, checked) {
    if (!h.helcim?.canReplaceLink) return;
    const { link, live } = checked;
    if (!link?.paymentOptions) return;
    const out = await h.helcim.payLink({ number: live.number, txnId: live.txnId, total: live.balance, paymentOptions: link.paymentOptions,
      linkAction: { kind: 'check', id: link.helcimInvoiceId, revision: link.revision || 1, ...(link.paymentRequest ? { fromRequest: true } : {}) } });
    if (!out?.ok || out.url !== link.url || out.helcimInvoiceId !== link.helcimInvoiceId)
      throw new Error(out?.message || 'The payment link changed. Check it in Helcim.');
  }

  return { replacePayLink, checkHostedLink, documentUnchanged, verifyPayLinkInvoice, addPayLink, QBO_FILE_ID, SALE_KINDS, PENDING_KEY, MISSING_TEXT, CUST_PENDING_KEY, createPaymentsStore, createRowStore, CUST_TAB, setupPaymentsTab, toHistory, saleRequest, webEmbedSession, EMBED_READY_MS, environment, createHost, documentTools };
});
