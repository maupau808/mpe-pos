// The sale owns the questions and answers. Only the visible question has live QR codes.
(() => {
  'use strict';
  const prefix = '~MPESET:';
  let sale, panel, current, changing, token, changeKey;
  const find = selector => panel.querySelector(selector);
  const label = item => item.name + (item.serial ? ' · SN …' + String(item.serial).slice(-5) : '');
  const answer = item => item.status === 'set' ? 'Set' : 'Tool only';
  function confirmation(item) {
    if (item.confirmation) return item.confirmation;
    if (item.status !== 'set' || _docType === 'quote') return answer(item);
    return 'Set';
  }

  // Keep the scanner's focused input live. A native modal would make the
  // register inert, including the editor receiving the next barcode.
  function place() {
    if (!panel || panel.hidden) return;
    if (panel.classList.contains('sp-asking')) {
      if (panel.parentElement !== document.body) document.body.append(panel);
      return;
    }
    const before = document.body.classList.contains('counter-view')
      ? document.querySelector('#counterView .cv-work')
      : document.body.classList.contains('scanner-mode-active')
        ? document.querySelector('.scanner-mode-column-head')
        : document.getElementById('searchRows')?.closest('table');
    if (before && panel.nextElementSibling !== before) before.before(panel);
  }

  function mount() {
    const style = document.createElement('style');
    style.textContent = `
    @media (min-width:900px) {
      body:not(.embedded-edit) #counterView .cv-body:has(>#setPicker:not([hidden])) {grid-template-rows:auto minmax(0,1fr)}
      body:not(.embedded-edit) #counterView #setPicker:not([hidden])~.cv-checkout {grid-area:1/2/3/3}
    }
    @media (max-width:899px) {
      #counterView:has(#setPicker:not([hidden])) .cv-top {height:auto;padding-block:6px}
    }
    #setPicker {--ink:#202c24;--muted:#526258;--action:#24683a;--edge:#9cc3a8;--hover:#eef6f0;
      --paper:#fff;--ground:#f3f6f4;--line:#d5ddd3;--warning:#854300;
      min-width:0;flex:none;container-type:inline-size;padding:8px 16px;
      background:var(--ground);color:var(--ink);border-bottom:1px solid var(--line);
      font:14px/1.3 -apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-variant-numeric:tabular-nums}
    #setPicker [hidden],#setPicker[hidden] {display:none!important}
    body.dark:is(.counter-view,.scanner-mode-active) #setPicker {
      --ink:#eff3ed;--muted:#b9c9be;--action:#a2dbb2;--edge:#639073;--hover:#2c4433;
      --paper:#1d241f;--ground:#252f27;--line:#48544a;--warning:#ffce8f}
    .wrap>#setPicker,.scanner-mode-list>#setPicker {position:sticky;top:0;z-index:2}
    #setPicker .sp-info {text-align:right}
    #setPicker .sp-line {display:flex;align-items:center;gap:4px 12px;flex-wrap:wrap}
    #setPicker .sp-serial {display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-right:auto}
    #setPicker .sp-serial button:last-child {color:var(--muted);border-color:var(--line)}
    #setPicker :is(button,select) {font:inherit;font-weight:600;cursor:pointer;color:var(--action);
      background:var(--paper);border:1px solid var(--edge);border-radius:7px;min-height:30px;padding:3px 10px}
    #setPicker :is(button,select):hover {background:var(--hover);border-color:var(--action)}
    #setPicker button:active {background:var(--ground)}
    #setPicker :is(button,select):focus-visible {outline:2px solid var(--ink);outline-offset:2px}
    #setPicker .sp-info {flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:var(--muted)}
    #setPicker .sp-info strong {color:var(--ink)}
    #setPicker .sp-review {display:flex;gap:8px;align-items:center;max-width:100%;min-width:0}
    #setPicker select {width:116px;max-width:100%}
    #setPicker .sp-result {font-size:15px;overflow-wrap:anywhere}
    #setPicker .sp-result strong {color:var(--action)}
    #setPicker .sp-result.needs strong {color:var(--warning)}
    @container (max-width:490px) { #setPicker .sp-result {flex-basis:100%} }

    /* The two targets stay still while more products join the sale. */
    #setPicker.sp-asking {
      position:fixed;inset:0;z-index:950;display:grid;place-items:center;overflow:auto;
      padding:16px;border:0;background:rgba(9,23,17,.68);backdrop-filter:blur(7px);
      overscroll-behavior:contain;color:white}
    body.counter-view:has(.cv-tabbar:not([hidden])) #setPicker.sp-asking {top:36px}
    body.counter-view:has(.cv-ledger-frame:not([hidden])) #setPicker.sp-asking {display:none}
    body:not(.counter-view,.scanner-mode-active) #setPicker.sp-asking {zoom:.8}
    #setPicker.sp-asking > .sp-line {display:none}
    #setPicker .sp-question {width:min(100%,1100px);text-align:center;padding-block:52px;position:relative}
    #setPicker .sp-title {display:block;color:#fff;font-size:clamp(25px,4cqi,48px);line-height:1.15;
      font-weight:700;letter-spacing:-.025em;text-wrap:balance;overflow-wrap:anywhere}
    #setPicker .sp-position {position:absolute;inset:10px 0 auto;color:#fff;font-size:18px;font-weight:600}
    #setPicker .sp-choices {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));
      gap:clamp(16px,3cqi,48px);margin-top:clamp(20px,3cqi,36px)}
    #setPicker .sp-choices button {display:flex;align-items:center;min-width:0;padding:clamp(8px,1.4cqi,20px);
      gap:10px;background:var(--paper);color:var(--ink);border:3px solid transparent;border-radius:16px;
      box-shadow:0 8px 24px #0002}
    #setPicker .sp-choices [data-set=no] {flex-direction:row-reverse}
    #setPicker .sp-choices button:is(:hover,:focus-visible) {background:var(--hover);border-color:var(--edge)}
    #setPicker .sp-choices button:focus-visible {outline:3px solid white;outline-offset:5px}
    #setPicker .sp-choices button:active {background:var(--ground)}
    #setPicker svg {display:block;flex:none;width:165px;height:165px;shape-rendering:crispEdges;border-radius:6px}
    #setPicker .sp-choice {display:grid;flex:1;gap:4px;text-align:center;line-height:1.1;font-size:clamp(28px,3.8cqi,46px)}
    #setPicker .sp-choice b {font-weight:700}
    #setPicker .sp-choice strong {color:var(--action);font-size:.8em;font-weight:600}
    #setPicker .sp-actions {display:flex;align-items:center;justify-content:center;gap:12px}
    #setPicker.sp-asking .sp-actions {position:absolute;inset:auto 0 0}
    #setPicker.sp-asking .sp-actions :is(select,button) {background:transparent;color:#fff;border-color:#ffffff80}
    #setPicker.sp-asking .sp-actions option {color:#202c24;background:white}
    @container (max-width:970px) {
      #setPicker svg {width:132px;height:132px}
    }
    @container (max-width:740px) {
      #setPicker svg {width:99px;height:99px}
      #setPicker .sp-choice {font-size:clamp(21px,4cqi,28px)}
    }
    @container (max-width:530px) {
      #setPicker .sp-choices {grid-template-columns:minmax(0,1fr);gap:12px}
      #setPicker .sp-choice {font-size:26px}
      #setPicker .sp-position {font-size:16px}
    }
    @media print {#setPicker {display:none!important}}
    `;
    document.head.append(style);
    panel = document.createElement('section');
    panel.id = 'setPicker';
    panel.className = 'no-print';
    panel.setAttribute('aria-label', 'Battery sets');
    panel.innerHTML = `
      <div class="sp-question">
        <span class="sp-position"></span>
        <strong id="setQuestion" class="sp-title" role="status"></strong>
        <div class="sp-choices">
          <button type="button" data-set="yes"><svg aria-hidden="true"></svg>
            <span class="sp-choice"><b>Set</b><strong></strong></span>
          </button>
          <button type="button" data-set="no"><svg aria-hidden="true"></svg>
            <span class="sp-choice"><b>Tool only</b><strong></strong></span>
          </button>
        </div>
      </div>
      <div class="sp-line">
        <div class="sp-serial" role="group" aria-label="Match scanned serial" hidden></div>
        <div class="sp-result" role="status"><strong></strong><span></span></div>
        <span class="sp-info"><strong></strong><span></span></span>
        <div class="sp-actions"><span class="sp-review"></span>
          <button type="button" class="sp-cancel" hidden>Cancel</button>
        </div>
      </div>`;
    find('.sp-cancel').onclick = () => { changing = null; render(sale); };
    // The Classic scanner's whole-screen click-to-exit action must leave these buttons alone.
    panel.addEventListener('pointerdown', event => event.stopPropagation());
    // The scanner handles its own suffix first on window. A cashier pressing
    // Tab should move between visible choices, never edit a blurred line.
    document.addEventListener('keydown', event => {
      if (!current || (event.key !== 'Tab' && event.key !== 'Escape') ||
          event.ctrlKey || event.metaKey || event.altKey || !panel.getClientRects().length) return;
      if (event.key === 'Escape') {
        if (!changing) return;
        find('.sp-cancel').click();
      } else {
        const controls = [...panel.querySelectorAll('button,select')].filter(el => el.getClientRects().length);
        if (!controls.length) return;
        const i = controls.indexOf(document.activeElement);
        const next = i < 0 ? (event.shiftKey ? controls.length - 1 : 0) : (i + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
        controls[next].focus();
      }
      event.preventDefault();
      event.stopPropagation();
    }, true);
    new MutationObserver(place).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  }

  function review(resolved) {
    const key = JSON.stringify([!!current, resolved.map(item => [item.id, label(item), item.status])]);
    if (key === changeKey) return;
    changeKey = key;
    const controls = find('.sp-review');
    controls.replaceChildren();
    if (!resolved.length) return;
    const change = id => { changing = id; render(sale); };
    if (resolved.length === 1) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'Change';
      button.title = 'Change ' + label(resolved[0]);
      button.onclick = () => change(resolved[0].id);
      controls.append(button);
    } else {
      const select = document.createElement('select');
      select.setAttribute('aria-label', 'Change a set choice');
      select.add(new Option('Change (' + resolved.length + ')', ''));
      select.options[0].disabled = true;
      for (const item of resolved) select.add(new Option(label(item) + ' — ' + answer(item), item.id));
      select.onchange = () => { const id = select.value; select.selectedIndex = 0; change(id); };
      controls.append(select);
    }
  }

  function choose(activeToken, yes) {
    if (!activeToken || activeToken !== token) return;
    token = changing = null;
    sale.onChoice(current.id, yes);
    if (!token && current) render(sale); // The sale may have been busy and declined the choice.
  }

  function question(item, items) {
    const newQuestion = !token || current?.id !== item.id || current.status !== item.status;
    current = item;
    find('.sp-title').textContent = item.name + ' — Set or tool only?';
    const duplicate = items.some(other => other.id !== item.id && other.name === item.name);
    const position = items.length > 1 ? (items.indexOf(item) + 1) + ' of ' + items.length : '';
    find('.sp-position').textContent = position + (duplicate && item.serial ? ' · SN …' + String(item.serial).slice(-5) : '');
    find('[data-set=yes] strong').textContent = '$' + fmt(item.setPrice);
    find('[data-set=no] strong').textContent = '$' + fmt(item.unitPrice);
    if (!newQuestion) return;

    // Version 2-M, 26 ASCII bytes. A fresh pair on every advance, Change, restore or tab switch.
    const activeToken = token = Array.from(crypto.getRandomValues(new Uint8Array(8)),
      n => n.toString(16).padStart(2, '0')).join('').toUpperCase();
    for (const yes of [true, false]) {
      // Replacing the hit target cancels a press held across an automatic advance.
      const old = find(yes ? '[data-set=yes]' : '[data-set=no]');
      const button = old.cloneNode(true);
      old.replaceWith(button);
      const rows = window.MPEDocumentRenderer.qrRows(prefix + activeToken + ':' + (yes ? 'Y' : 'N'), 2, 0);
      window.mpeDrawQR(button.querySelector('svg'), rows.join('/'));
      button.onclick = event => { if (event.detail < 2) choose(activeToken, yes); };
    }
  }

  function showSerial(review) {
    const box = find('.sp-serial');
    box.hidden = !review;
    if (!review) { box.replaceChildren(); return; }
    const title = document.createElement('strong');
    title.setAttribute('role','status');
    title.textContent = review.batteryOnly ? 'Which battery has SN ' + review.serial + '?' : review.choices.length ? 'Which item has SN ' + review.serial + '?' : 'No open serial box for ' + review.serial;
    box.replaceChildren(title);
    for (const choice of [...review.choices, null]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = choice ? choice.name : 'Skip';
      button.onclick = event => { if (event.detail < 2) review.choose(choice); };
      box.append(button);
    }
  }

  function render(data) {
    sale = data;
    const { items, scanCount, lastScan } = data;
    if (!items.length && !data.review) {
      if (panel) panel.hidden = true;
      current = token = changing = null;
      return;
    }
    if (!panel) mount();
    panel.hidden = false;
    const resolved = items.filter(item => item.status !== 'pending');
    if (!resolved.some(item => item.id === changing)) changing = null;
    const item = data.review ? null : items.find(item => item.id === changing) || items.find(item => item.status === 'pending');
    panel.classList.toggle('sp-asking', !!item);
    panel.setAttribute('role', item ? 'dialog' : 'region');
    if (item) panel.setAttribute('aria-labelledby','setQuestion');
    else panel.removeAttribute('aria-labelledby');
    const actions = find('.sp-actions');
    const host = item ? find('.sp-question') : find('.sp-line');
    if (actions.parentElement !== host) host.append(actions);
    find('.sp-cancel').hidden = !changing;
    place();
    find('.sp-question').hidden = !item;
    showSerial(item ? null : data.review);
    find('.sp-result').hidden = !!item || !!data.review;
    find('.sp-info').hidden = !!data.review;
    if (data.review) {
      current = token = changing = null;
      review([]);
      return;
    }
    if (item) {
      question(item, items);
    } else {
      current = token = null;
      const missing = items.find(row => row.missing);
      const sets = items.filter(row => row.status === 'set').length;
      find('.sp-result').classList.toggle('needs', !!missing);
      find('.sp-result strong').textContent = missing ? missing.missing
        : items.length === 1 ? confirmation(items[0])
        : [sets && sets + (sets === 1 ? ' set' : ' sets'),
          items.length > sets && (items.length - sets) + (items.length - sets === 1 ? ' tool only' : ' tools only')].filter(Boolean).join(' · ');
      find('.sp-result span').textContent = missing || items.length === 1 ? ' — ' + label(missing || items[0]) : '';
    }
    find('.sp-info strong').textContent = scanCount + (scanCount === 1 ? ' scan' : ' scans');
    find('.sp-info span').textContent = lastScan ? ' · Last scanned ' + lastScan : '';
    find('.sp-info').title = lastScan || '';
    review(changing ? [] : resolved);
  }

  function scan(raw, hardware) {
    if (typeof raw !== 'string' || !raw.startsWith(prefix)) return false;
    if (hardware && token && !document.hidden) {
      const yes = raw === prefix + token + ':Y';
      if (yes || raw === prefix + token + ':N') {
        const button = find(yes ? '[data-set=yes]' : '[data-set=no]');
        const box = button.querySelector('svg').getBoundingClientRect();
        if (box.width && button.contains(document.elementFromPoint(box.x + box.width/2, box.y + box.height/2))) {
          choose(token, yes);
        }
      }
    }
    return true;
  }

  function showPending() {
    if (!sale?.items.length && !sale?.review) return;
    changing = null;
    render(sale);
    if (current) panel.scrollTop = 0;
  }

  window.MPESetPicker = { render, scan, showPending };
})();
