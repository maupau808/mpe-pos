/* The email window, shared by History (ledger.html) and the register (index.html). Classic script: window.MPEEmailWindow.
 * open(opts) shows To / Cc / Bcc / Subject / Message on the left and, on the right, the email as the customer sees it with the
 * document below it. Send runs opts.send(fields) only when a person presses it (Trevor, 2026-11-04; Claude never sends).
 * Save draft keeps the version in progress on this computer (localStorage), not in Gmail; Send clears it.
 *   opts: { key, heading, from, accountEmail, to, subject, message, signature, pages: [html], attachment, send: async fields => void }
 *   payLink (optional): { url, canAdd, add: async () => ({ url } | { error }), startMessage: url => message }. url set: shows the
 *     link + Copy. No url and canAdd: an "Add pay link" button above the attachment line; add() creates the link, then the message gets it
 *     (untouched message = startMessage(url); edited = the pay lines after the greeting, worded by startMessage so email-draft.js stays the one source).
 *   With payLink.options, add(options) creates the link and setIncluded(on, options) rebuilds the draft and attachment.
 *   Both return { message, pages } with add also returning url. hostedOptions is the configured Helcim checkout.
 *   people (optional): [{ name, email }], the customer's people (report dde9e85d); two or more show as picks under To that add or take out that address.
 *   aliases (optional): [{ email, name, signature }], the account's send-as addresses from Gmail; more than one shows a From picker (last pick kept per computer).
 *   fields: { from (the From header), to, cc, bcc, subject, message, text, html }   resolves { sent: true, to } or null when closed.
 * Needs email-draft.js (buildTypedEmail, parseEmailList). Test: node POS/test_email_window.cjs */
(function (root) {
  'use strict';
  const PREFIX = 'mpeEmailDraftV1:';
  const FROM_KEY = 'mpeEmailFromV1';   // the last From picked on this computer
  // Failsafe (Trevor, 2026-11-04): Send works only when the signed-in Google account AND the From address are the shop's.
  const SHOP = 'info@mauipowerequipment.com';
  // Widened (Trevor, 2026-12-04): the From may also be one of that account's own send-as addresses (o.aliases, from Gmail).
  const wrongAccount = o => {
    const own = new Set([SHOP, ...(o.aliases || []).map(a => String(a.email || '').trim().toLowerCase())]);
    const bad = [[o.accountEmail, new Set([SHOP])], [o.from, own]].map(([v, ok]) => [String(v || '').trim().toLowerCase(), ok]).find(([v, ok]) => !ok.has(v));
    return bad === undefined ? '' : `Send only works from ${SHOP}. This computer is signed in as ${bad[0] || 'an unknown account'}. Sign in to Google with ${SHOP}, then press Email again.`;
  };
  const CSS = `
.mew,dialog.mew{width:min(1180px,calc(100% - 24px));max-width:none;height:calc(100% - 24px);max-height:none;margin:auto;padding:0;border:1px solid #c9d2c7;border-radius:8px;
  background:#fffdfa;color:#202c24;font:14px/1.4 -apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;box-shadow:0 12px 40px rgba(0,0,0,.25)}
.mew::backdrop{background:rgba(20,28,22,.45)}
.mew[open]{display:grid;grid-template-columns:minmax(300px,380px) 1fr}
.mew *{box-sizing:border-box}
.mew [hidden]{display:none!important}
.mew .l{display:flex;flex-direction:column;gap:10px;padding:18px;border-right:1px solid #e6ebe4;overflow:auto}
.mew h2{font-size:17px;margin:0}
.mew .from{font-size:12.5px;color:#5f6b61}
.mew .from select{font:inherit;color:#202c24;border:1px solid #d5ddd3;border-radius:5px;background:#fff;padding:2px 4px;max-width:100%}
.mew label{display:block;font-size:13px;font-weight:600;color:#4f5d52}
.mew input,.mew textarea{display:block;width:100%;margin-top:3px;padding:7px 9px;border:1px solid #d5ddd3;border-radius:5px;background:#fff;font:inherit;color:inherit}
.mew textarea{flex:1;min-height:180px;resize:none}
.mew .msg{flex:1;display:flex;flex-direction:column;margin-top:3px;border:1px solid #d5ddd3;border-radius:5px;background:#fff;overflow:auto}
.mew .msg:focus-within{border-color:#9cc3a8}
.mew .msg textarea{flex:0 0 auto;field-sizing:content;min-height:120px;margin:0;border:0;outline:none;overflow:hidden}
.mew .msg .sig{margin-top:-2px}
.mew .sig a{color:#1a5fb4}
.mew .msg .fill{flex:1;min-height:20px;cursor:text}
.mew .sig{padding:0 9px 9px;font:14px/1.4 Arial,Helvetica,sans-serif;color:#111;outline:none;min-height:1.4em;font-weight:400}
.mew .lbl{font-size:13px;font-weight:600;color:#4f5d52}
.mew .grow{flex:1;display:flex;flex-direction:column}
.mew .link{background:none;border:0;padding:0;color:#24683a;text-decoration:underline;font:inherit;font-size:13px;cursor:pointer;align-self:flex-start}
.mew .picks{display:flex;flex-wrap:wrap;gap:5px;margin-top:-4px}
.mew .pick{border:1px solid #d5ddd3;border-radius:12px;background:#fff;padding:2px 10px;font:inherit;font-size:12.5px;color:#202c24;cursor:pointer}
.mew .pick.on{background:#e8f2eb;border-color:#9cc3a8}
.mew .pick.on::before{content:'✓ ';color:#24683a}
.mew .hint{font-size:12.5px;color:#5f6b61}
.mew .err{min-height:18px;font-size:13px;color:#b3261e}
.mew .ok{font-size:13px;color:#2f4339}
.mew .btns{display:flex;gap:8px;align-items:center}
.mew .btn{height:38px;padding:0 16px;border:1px solid #d5ddd3;border-radius:6px;background:#fff;color:#202c24;font:inherit;font-weight:600;cursor:pointer}
.mew .btn.primary{background:#24683a;border-color:#24683a;color:#fff}
.mew .btn.addlink{border-color:#24683a;color:#24683a;background:#fff}
.mew .btn:disabled{opacity:.55;cursor:default}
.mew .btns .sp{flex:1}
.mew .r{overflow:auto;background:#f2f5f0;padding:18px;display:flex;flex-direction:column;gap:14px}
.mew .r>*{flex-shrink:0}
.mew .card{background:#fff;border:1px solid #d5ddd3;border-radius:6px}
.mew .hdr{padding:10px 14px;border-bottom:1px solid #e6ebe4;font-size:13px;color:#4f5d52;display:grid;grid-template-columns:auto 1fr;gap:2px 10px}
.mew .hdr b{color:#202c24;font-weight:600}
.mew .body{display:block;width:100%;height:260px;border:0}
.mew .pay{background:#e8f2eb;border:1px solid #cfe3d5;border-radius:6px;padding:8px 10px;display:flex;align-items:center;gap:10px;font-size:13px;color:#4f5d52}
.mew .pay{flex-wrap:wrap}
.mew .pay .methods{display:flex;flex-wrap:wrap;gap:8px 16px;width:100%}
.mew .pay label{display:flex;gap:6px;align-items:center;color:#202c24}
.mew .pay input[type=checkbox]{width:16px;height:16px;margin:0;accent-color:#24683a}
.mew .pay .hint{flex:1;min-width:180px}
.mew .pay .state{width:100%;font-weight:600;color:#24683a}
.mew .pay .state.failed{color:#a02b22}
.mew .pay .working{height:4px;width:100%;accent-color:#24683a}
.mew .pay .btn[data-a=newlink]:enabled{background:#24683a;border-color:#24683a;color:#fff}
.mew .pay .u{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#202c24}
.mew .pay .btn{height:32px;padding:0 12px}
.mew .att{font-size:13px;font-weight:600;color:#4f5d52}
.mew .page{display:block;width:816px;height:1056px;border:0;background:#fff;transform-origin:0 0}
.mew .pagebox{overflow:hidden;border:1px solid #d5ddd3;background:#fff}
@media (max-width:760px){.mew[open]{grid-template-columns:1fr;overflow:auto}.mew .l{border-right:0}.mew .r{overflow:visible}}`;
  const esc = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const time = ms => new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const store = () => { try { return root.localStorage; } catch (_) { return null; } };
  function readSaved(key) { try { const v = JSON.parse(store().getItem(PREFIX + key) || 'null'); return v && typeof v === 'object' ? v : null; } catch (_) { return null; } }
  function writeSaved(key, v) { try { store().setItem(PREFIX + key, JSON.stringify(v)); return true; } catch (_) { return false; } }
  function dropSaved(key) { try { store().removeItem(PREFIX + key); } catch (_) { /* blocked storage */ } }

  // Checks the fields; returns the error text, or '' when they can be sent.
  function check(f) {
    const to = root.parseEmailList(f.to), cc = root.parseEmailList(f.cc), bcc = root.parseEmailList(f.bcc);
    if (!to.list.length) return 'Type the customer’s email address in To.';
    const bad = to.bad || cc.bad || bcc.bad;
    if (bad) return `“${bad}” is not an email address.`;
    if (to.list.length + cc.list.length + bcc.list.length > 20) return 'Too many addresses. Use 20 or fewer.';
    if (!String(f.subject || '').trim()) return 'Type a subject.';
    return '';
  }

  // A note can precede the generated greeting. Keep it there. If the greeting
  // itself was rewritten, put the payment paragraph after the first written line.
  function withPayLines(text, block, template) {
    const greeting = template.split('\n', 1)[0].trim();
    const lines = text.split('\n');
    let at = greeting ? lines.findIndex(line => line.trimEnd().endsWith(greeting)) : -1;
    if (at < 0) at = lines.findIndex(line => line.trim());
    if (at < 0) return block;
    lines.splice(at + 1, 0, '', block, ...(lines[at + 1]?.trim() ? [''] : []));
    return lines.join('\n');
  }
  function withoutPayLines(text, block, url) {
    const full = '\n\n' + block;
    return text.replace(text.includes(full) ? full : block, '').replaceAll(url, '').trimEnd();
  }
  function open(opts) {
    const aliases = opts.aliases || [], pick = aliases.length > 1, people = opts.people || [];
    const aliasOf = email => aliases.find(a => String(a.email).toLowerCase() === String(email || '').toLowerCase());
    let remembered = ''; try { remembered = store().getItem(FROM_KEY) || ''; } catch (_) { /* blocked storage */ }
    let cur = (pick && aliasOf(remembered) || aliasOf(opts.from) || { email: opts.from }).email;   // the From in use; first time = Gmail's default
    opts = { ...opts, cannotSend: wrongAccount(opts) || opts.cannotSend || '' };
    const sigOf = email => aliasOf(email) ? aliasOf(email).signature : opts.signature;
    const doc = root.document;
    if (!doc.getElementById('mewStyle')) { const st = doc.createElement('style'); st.id = 'mewStyle'; st.textContent = CSS; doc.head.append(st); }
    const d = doc.createElement('dialog');
    d.className = 'mew';
    d.setAttribute('aria-label', opts.heading || 'Email');
    d.innerHTML = `
      <div class="l">
        <div><h2>${esc(opts.heading || 'Email')}</h2>${pick ? `<div class="from"><label>From <select name="from">${aliases.map(a => `<option value="${esc(a.email)}">${esc(a.name ? a.name + ' · ' + a.email : a.email)}</option>`).join('')}</select></label></div>` : opts.from ? `<div class="from">From ${esc(opts.from)}</div>` : ''}</div>
        <div class="saved hint" hidden></div>
        <label>To<input name="to" autocomplete="off" spellcheck="false"></label>
        ${people.length > 1 ? `<div class="picks">${people.map((p, i) => `<button type="button" class="pick" data-pick="${i}" title="${esc(p.email)}">${esc(p.name || p.email)}</button>`).join('')}</div>` : ''}
        <button type="button" class="link" data-a="ccbcc">Add Cc or Bcc</button>
        <label data-cc hidden>Cc<input name="cc" autocomplete="off" spellcheck="false"></label>
        <label data-cc hidden>Bcc<input name="bcc" autocomplete="off" spellcheck="false"></label>
        <label>Subject<input name="subject" autocomplete="off"></label>
        <div class="grow"><span class="lbl">Message</span><div class="msg"><textarea name="message" aria-label="Message"></textarea>${opts.signature || pick ? '<div class="sig" contenteditable="true" data-sig aria-label="Signature" spellcheck="true"></div>' : ''}<div class="fill" data-fill></div></div></div>
        ${opts.cannotSend ? `<div class="err">${esc(opts.cannotSend)}</div>` : ''}
        <div class="err" role="alert"></div>
        <div class="btns"><button type="button" class="btn primary" data-a="send"${opts.cannotSend ? ' disabled' : ''}>Send</button><button type="button" class="btn" data-a="save">Save draft</button><span class="sp"></span><button type="button" class="btn" data-a="close">Close</button></div>
      </div>
      <div class="r">
        <div class="card"><div class="hdr"><span>To</span><b data-p="to"></b><span data-p="cclabel" hidden>Cc</span><b data-p="cc" hidden></b><span>Subject</span><b data-p="subject"></b></div>
          <iframe class="body" sandbox="allow-same-origin" title="Email preview"></iframe></div>
        ${opts.payLink && (opts.payLink.url || opts.payLink.canAdd) ? '<div class="pay" data-pay></div>' : ''}
        <div class="att">Attached: ${esc(opts.attachment || 'document.pdf')}</div>
        ${(opts.pages || []).map(() => '<div class="pagebox"><iframe class="page" sandbox="allow-same-origin" tabindex="-1" title="Attached document"></iframe></div>').join('')}
      </div>`;
    doc.body.append(d);
    const $ = sel => d.querySelector(sel), field = n => $(`[name="${n}"]`);
    const names = ['to', 'cc', 'bcc', 'subject', 'message'];
    // The Gmail signature sits in the same box under the message, formatting kept, and can be edited there (Trevor, 2026-11-07).
    const sigEl = $('[data-sig]');
    const fromSel = $('select[name="from"]');
    const values = () => ({ ...Object.fromEntries(names.map(n => [n, field(n).value])), ...(sigEl ? { signature: sigEl.innerHTML } : {}), ...(pick ? { from: cur } : {}) });
    const start = { to: opts.to || '', cc: '', bcc: '', subject: opts.subject || '', message: opts.message || '',
      ...(sigEl ? { signature: root.signatureBlockStart(sigOf(cur)) } : {}), ...(pick ? { from: cur } : {}) };
    const saved = opts.key ? readSaved(opts.key) : null;
    // A saved draft keeps its From (an older one has none: Gmail's default, whose signature it holds).
    const setFrom = email => { cur = email; if (fromSel) fromSel.value = email; };
    const fill = v => { names.forEach(n => { field(n).value = v[n] || ''; }); if (pick) { const a = aliasOf(v.from || opts.from); if (a) setFrom(a.email); } if (sigEl) sigEl.innerHTML = typeof v.signature === 'string' ? v.signature : start.signature; };
    const pl = opts.payLink, payEl = $('[data-pay]');
    let activeUrl = pl?.url || '';
    const mailOf = v => root.buildTypedEmail(v.message, sigEl ? v.signature : '', { block: true, payLink: activeUrl });
    $('[data-fill]').addEventListener('mousedown', e => { e.preventDefault(); (sigEl || field('message')).focus(); });   // the empty space under it types at the end
    if (sigEl) {   // paste and drop come in as plain text, so only the signature's own formatting is ever in it
      sigEl.addEventListener('paste', e => { e.preventDefault(); doc.execCommand('insertText', false, (e.clipboardData && e.clipboardData.getData('text/plain')) || ''); });
      sigEl.addEventListener('drop', e => e.preventDefault());
    }
    // Strip only the old automatic paragraph. Keep the cashier's own instructions.
    if (typeof saved?.message === 'string') {
      const retired = "PAYING WITH DEBIT? Please reply to this email first. I'll turn off Fee Saver and let you know when to pay.";
      saved.message = saved.message.split('\n\n').filter(p => p !== retired).join('\n\n');
    }
    fill(saved || start);
    // Move only a complete POS payment paragraph from an older saved draft.
    // Leave custom instructions, excluded links and stale-link warnings intact.
    if (saved && activeUrl && saved.paymentIncluded !== false && (!saved.paymentUrl || saved.paymentUrl === activeUrl)) {
      const message = field('message'), block = root.helcimPayLines(activeUrl, pl.options);
      if (message.value.includes(block) && message.value.split(activeUrl).length === 2) {
        message.value = withPayLines(withoutPayLines(message.value, block, activeUrl), block, start.message);
      }
    }
    if (fromSel) fromSel.addEventListener('change', () => {
      setFrom(fromSel.value);
      try { store().setItem(FROM_KEY, cur); } catch (_) { /* blocked storage */ }
      if (sigEl) sigEl.innerHTML = root.signatureBlockStart(sigOf(cur));
      err(''); preview();
    });
    let clean = JSON.stringify(values()), busy = false;
    const showCc = on => { d.querySelectorAll('[data-cc]').forEach(el => { el.hidden = !on; }); $('[data-a="ccbcc"]').hidden = on; };
    showCc(!!(field('cc').value || field('bcc').value));
    function savedNote(at) {
      const el = $('.saved');
      el.hidden = !at;
      el.innerHTML = at ? `Your saved draft from ${esc(time(at))}. <button type="button" class="link" data-a="restart">Start over</button>` : '';
    }
    savedNote(saved && saved.savedAt);
    // Preview: the email as sent (message + signature) and each document page, scaled to the column.
    let timer = 0;
    function preview() {
      const v = values(), mail = mailOf(v);
      $('[data-p="to"]').textContent = v.to; $('[data-p="subject"]').textContent = v.subject;
      $('[data-p="cc"]').textContent = v.cc; $('[data-p="cc"]').hidden = $('[data-p="cclabel"]').hidden = !v.cc.trim();
      $('.body').srcdoc = '<!doctype html><meta charset="utf-8"><body style="margin:12px 14px">' + mail.html;
    }
    // Frame keys never bubble to the dialog. Forward Esc through the page so the Mac preload sees it used, just like a key in To.
    const plainEscape = e => e.key === 'Escape' && !e.isComposing && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
    const frameKeys = f => f.addEventListener('load', () => { try { f.contentDocument.addEventListener('keydown', e => {
      if (!plainEscape(e) && !(e.key === '.' && e.ctrlKey && !e.metaKey && !e.altKey)) return;
      e.preventDefault();
      d.dispatchEvent(new root.KeyboardEvent('keydown', { key: e.key, code: e.code, ctrlKey: e.ctrlKey, bubbles: true, cancelable: true }));
    }); } catch (_) { /* a frame we cannot reach keeps its keys */ } });
    frameKeys($('.body'));
    const pages = [...d.querySelectorAll('.page')];
    pages.forEach(frameKeys);
    // No scripts run in the page frames; same-origin only so the frame can be sized to the whole document.
    pages.forEach((f, i) => { f.onload = () => { try { f.style.height = Math.max(1056, f.contentDocument.documentElement.scrollHeight) + 'px'; } catch (_) { /* keep 1056 */ } scale(); }; f.srcdoc = opts.pages[i]; });
    function scale() {
      const w = $('.r').clientWidth - 38;
      pages.forEach(f => { const z = Math.min(1, w / 816), h = parseFloat(f.style.height) || 1056; f.style.transform = `scale(${z})`; f.parentNode.style.height = Math.ceil(h * z) + 'px'; f.parentNode.style.width = Math.ceil(816 * z) + 'px'; });
    }
    preview();
    // Both screens use the same payment controls. Older History hosts offer just the plain link row.
    function payRow(url) {
      payEl.innerHTML = url ? `<span>Pay link</span><span class="u" title="${esc(url)}">${esc(url)}</span><button type="button" class="btn" data-a="copylink">Copy</button>`
        : '<span class="u">Lets the customer pay online. Adds the link and the card fee note to the message.</span><button type="button" class="btn addlink" data-a="addlink">Add pay link</button>';
    }
    // The app supplies the confirmed hosted methods. Never offer a link with a different checkout.
    const methods = pl?.options && { ...pl.options };
    // Earlier shells can change the provider's methods per request. API invoices
    // inherit Helcim's defaults, so their checkboxes are read-only.
    const fixedMethods = typeof pl?.invoiceMethodsConfirmed === 'boolean';
    function hostedProblem() {
      if (!fixedMethods) return '';
      if (!pl.invoiceMethodsConfirmed || !pl.hostedOptions)
        return 'Confirm the invoice methods in Desktop Settings → Helcim.';
      if (methods.feeSaver || methods.ach !== pl.hostedOptions.ach || methods.card !== pl.hostedOptions.card)
        return 'This link has different payment terms. Choose New link to replace it.';
      return '';
    }
    let included = !!activeUrl || (saved?.paymentIncluded ?? !!pl?.autoInclude);
    // Never carry an old invoice link across an edit, a disabled integration or a new payment request.
    const savedUrl = saved?.paymentUrl;
    let revision = pl?.revision || 1, replacing = null, pending = null;
    const paymentNumber = n => pl.number + (n > 1 ? '-R' + n : '');
    const methodName = () => methods.ach && methods.card ? 'bank transfer and card' : methods.ach ? 'ACH only' : 'card only';
    const canChoose = () => methods.ach && methods.card;
    const paymentNote = () => root.helcimPayLines('link', methods).split('\n')[1];
    let progress = '', failure = '', ready = '', priorText = null;
    // The old terms and URL stay out of both previews until Back or a verified replacement.
    function holdLink() {
      if (!pl.canPaymentRequest || !activeUrl || priorText !== null) return;
      const message = field('message');
      priorText = message.value;
      message.readOnly = true;
      const old = root.helcimPayLines(activeUrl, replacing);
      message.value = withoutPayLines(priorText, old, activeUrl);
      preview();
    }
    function restoreLink() {
      if (priorText === null) return;
      const message = field('message');
      message.value = priorText;
      message.readOnly = false;
      priorText = null;
      preview();
    }
    function linkStarted() {
      failure = ready = '';
      if (!pl.canPaymentRequest) return () => {};
      progress = 'Checking the invoice balance…';
      const off = pl.onLinkProgress?.(text => {
        if (busy && typeof text === 'string') { progress = text; paymentControls(); }
      });
      return () => { off?.(); progress = ''; };
    }
    function paymentControls() {
      const box = (key, title, checked, locked) =>
        `<label><input type="checkbox" data-method="${key}"${checked ? ' checked' : ''}${locked ? ' disabled' : ''}>${title}</label>`;
      const locked = !!activeUrl && (!replacing || !!pending), hosted = pl.hostedOptions;
      const lockMethods = fixedMethods || busy || (locked && !pl.canPaymentRequest);
      const problem = hostedProblem();
      $('[data-a=send]').disabled = !!opts.cannotSend || !!replacing || busy || (included && !!problem);
      $('[data-a=save]').disabled = !!replacing || busy;
      const matches = hosted && !!hosted.ach === !!methods.ach && !!hosted.card === !!methods.card;
      const explanation = problem || (!methods.ach && !methods.card ? 'Choose a payment method.'
        : pl.canPaymentRequest ? ''
        : !hosted ? 'Confirm the Helcim invoice methods in POS Settings.'
        : !matches ? 'Match the payment methods in Helcim and POS Settings before adding a link.' : '');
      const amount = pl.balance > 0 ? ' for ' + Number(pl.balance).toLocaleString('en-US', { style: 'currency', currency: 'USD' }) : '';
      const action = (key, text, disabled = false) => '<button type="button" class="btn" data-a="' + key + '"' +
        (busy || disabled ? ' disabled' : '') + '>' + esc(text) + '</button>';
      const step = !replacing || progress || failure ? '' : pl.canPaymentRequest
        ? (!methods.ach && !methods.card ? explanation : 'Cancel the old link and create a new one for ' + methodName() + '.')
        : pending
        ? 'Helcim → Invoicing → ' + pending.number + ' → Invoice details ✎ → Payment method → ' + methodName() + ' → Save.'
        : (pl.canCancelAndReplace
          ? 'Cancels only the old Helcim link for ' + paymentNumber(revision) + '. Your POS sale stays open.'
          : 'Cancel the unpaid ' + paymentNumber(revision) + ' in Helcim first. POS will check it before creating ' + paymentNumber(revision + 1) + '.')
          + (matches || (!methods.ach && !methods.card) ? '' : ' Then set ' + methodName() + ' on ' + paymentNumber(revision + 1) + ' in Helcim.');
      const status = progress || failure || (included && !replacing ? (locked && problem || ready) : '');
      payEl.innerHTML = box('include', 'Include payment link' + amount, included, busy || !!replacing)
        + (included ? `<div class="methods">
          ${box('ach', 'Bank transfer (ACH)', methods.ach, lockMethods)}
          ${box('card', 'Credit card', methods.card, lockMethods)}
          ${fixedMethods && !methods.feeSaver ? '' : box('feeSaver', 'Customer pays card fee', methods.feeSaver, lockMethods || !canChoose())}
          </div>` + (status ? '<div class="state' + (failure ? ' failed' : '') + '" role="status">' + esc(status) + '</div>' : '')
          + (progress ? '<progress class="working" aria-label="Creating payment link"></progress>' : '')
          + (replacing ? '<span class="hint" role="status">' + esc(step) + '</span>' +
            (pending ? '' : action('backlink', 'Back')) + action('newlink', busy ? (pl.canPaymentRequest ? 'Replacing…' : 'Checking…') : pending ? 'I set ' + methodName() :
              pl.canPaymentRequest ? 'Replace link' : pl.canCancelAndReplace ? 'Cancel & replace' : 'Create new link', !methods.ach && !methods.card)
          : locked ? `<span class="u" title="${esc(activeUrl)}">${esc(activeUrl)}</span>` + action('copylink', 'Copy', !!problem) + (pl.replace ? action('replace', pl.canPaymentRequest ? 'New link' : 'Replace link', pl.invoiceMethodsConfirmed === false) : '')
          : `<span class="hint">${esc(progress || failure ? '' : explanation || paymentNote())}</span><button type="button" class="btn addlink" data-a="addlink"${busy || explanation ? ' disabled' : ''}>${busy ? 'Adding link…' : pl.canPaymentRequest ? 'Create link' : 'Add pay link'}</button>`) : '');
    }
    function updatePayment(out, show) {
      const here = field('message').value;
      const block = root.helcimPayLines(activeUrl, methods);
      const next = out.message || (show ? withPayLines(start.message, block, start.message) : withoutPayLines(start.message, block, activeUrl));
      if (here === start.message) field('message').value = next;
      else if (!show) field('message').value = withoutPayLines(here, block, activeUrl);
      else if (!here.includes(activeUrl)) field('message').value = withPayLines(here, block, start.message);
      start.message = next;
      if (out.pages) pages.forEach((f, i) => { if (out.pages[i]) f.srcdoc = out.pages[i]; });
      included = show;
      preview();
    }
    async function newLink() {
      if (!replacing || !pl.replace || hostedProblem() || (!methods.ach && !methods.card)) return;
      busy = true; err(''); holdLink();
      const stop = linkStarted(); paymentControls();
      try {
        const chosen = { ...methods };
        const out = await pl.replace(chosen, pending?.confirmId, pl.canCancelAndReplace === true && !pending);
        if (out?.confirmId) { pending = out; return; }
        if (!out?.url || out.url === activeUrl || !out.message?.includes(out.url) || !out.pages?.[0])
          throw new Error('Reopen Email and check the new link.');
        restoreLink();
        const oldBlock = root.helcimPayLines(activeUrl, replacing);
        const message = field('message'), here = message.value;
        if (here !== start.message && here.includes(activeUrl)) {
          const freshBlock = root.helcimPayLines(out.url, chosen);
          if (here.includes(oldBlock)) message.value = here.replace(oldBlock, () => freshBlock).replaceAll(activeUrl, out.url);
          else {
            // Keep unrelated edits. Never guess which manually edited payment terms are still correct.
            message.value = withPayLines(here.replaceAll(activeUrl, '').trimEnd(), freshBlock, start.message);
            err('Review your edited payment instructions before sending.');
          }
        }
        activeUrl = out.url; revision = out.revision;
        replacing = null; pending = null;
        updatePayment(out, true);
        if (pl.canPaymentRequest) ready = 'New link ready for ' + methodName() + '.';
      } catch (ex) {
        const reason = ex.message || 'Could not replace this link.';
        if (pl.canPaymentRequest) failure = 'No new link attached. ' + reason;
        else err(reason);
      } finally { stop(); busy = false; paymentControls(); }
    }
    async function changeInclusion(show) {
      if (!activeUrl) { included = show; paymentControls(); return; }
      busy = true; paymentControls();
      try {
        const out = await pl.setIncluded(show, methods);
        if (!out || out.error) throw new Error(out?.error || 'Could not update the invoice.');
        updatePayment(out, show);
      } catch (e) { err(e.message); }
      finally { busy = false; paymentControls(); }
    }
    if (payEl && methods) {
      paymentControls();
      // POS can finish attaching a link after this draft was saved. Restore the
      // cashier's note and explicit choice without inserting a second pay URL.
      if (activeUrl && saved?.paymentIncluded === false && (!savedUrl || savedUrl === activeUrl)) changeInclusion(false);
      if (activeUrl && saved?.paymentIncluded === true && !savedUrl &&
          !field('message').value.includes(activeUrl) && !/\.myhelcim\.com\/order\//i.test(field('message').value)) {
        updatePayment({ message: start.message }, true);
      }
      payEl.addEventListener('change', e => {
        const key = e.target.dataset.method;
        if (busy || !key) return;
        failure = ready = '';
        if (key === 'include') return changeInclusion(e.target.checked);
        if (fixedMethods) return;
        if (pl.canPaymentRequest && activeUrl && !replacing) replacing = { ...methods };
        if (replacing) holdLink();
        methods[key] = e.target.checked;
        if (!canChoose()) methods.feeSaver = false;
        paymentControls();
        payEl.querySelector(`[data-method="${key}"]`).focus();
      });
    } else if (payEl) payRow(pl.url);
    // The lines startMessage adds for a link (found by comparing with and without), so the wording stays in email-draft.js.
    function payLines(url) {
      const a = String(pl.startMessage(url)), b = String(pl.startMessage(''));
      let i = 0; while (i < b.length && a[i] === b[i]) i++;
      let j = 0; while (j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
      return a.slice(i, a.length - j).trim();
    }
    async function addLink(btn) {
      busy = true; err(''); btn.disabled = true; btn.textContent = 'Adding link…';
      let out;
      const stop = methods && linkStarted();
      if (methods) paymentControls();
      try { out = await pl.add(methods); } catch (x) { out = { error: (x && x.message) || 'That did not go through.' }; }
      if (stop) stop();
      busy = false;
      if (methods) {
        if (out?.url) {
          const chosen = { ...methods };
          activeUrl = out.url; revision = out.revision || 1;
          if (out.options) Object.assign(methods, out.options);
          updatePayment(out, true);
          if (pl.canPaymentRequest && pl.replace && ['ach','card','feeSaver'].some(k => methods[k] !== chosen[k])) {
            replacing = { ...methods };
            Object.assign(methods, chosen);
            holdLink();
          } else if (pl.canPaymentRequest) ready = 'Link ready for ' + methodName() + '.';
        }
        else if (pl.canPaymentRequest) failure = 'No link attached. ' + (out?.error || 'Try again.');
        else err(out?.error || 'Could not add the pay link.');
        paymentControls();
        return;
      }
      if (!out || !out.url) { btn.disabled = false; btn.textContent = 'Add pay link'; return err(`The pay link was not added. ${(out && out.error) || ''} Nothing changed.`.replace(/\s+/g, ' ')); }
      activeUrl = out.url;
      const untouched = field('message').value === start.message;
      if (pl.startMessage) {
        const next = String(pl.startMessage(out.url)), here = field('message').value;
        start.message = next;
        field('message').value = untouched ? next : withPayLines(here, payLines(out.url), next);
        if (untouched) clean = JSON.stringify(values());
      }
      if (out.pages) pages.forEach((f, i) => { if (out.pages[i]) f.srcdoc = out.pages[i]; }); // the attachment now offers the link
      payRow(out.url); preview();
    }
    const err = t => { $('.err').textContent = t || ''; };
    // To picks: a pick is ticked while its address is in To; clicking adds it at the end or takes it out, leaving the rest as typed.
    const toList = () => field('to').value.split(/[,;]/).map(x => x.trim()).filter(Boolean);
    const picksOn = () => d.querySelectorAll('[data-pick]').forEach(b => { const e = people[+b.dataset.pick].email.toLowerCase(); b.classList.toggle('on', toList().some(x => x.toLowerCase().includes(e))); });
    function togglePick(i) {
      const e = people[i].email, list = toList(), has = list.filter(x => x.toLowerCase().includes(e.toLowerCase()));
      field('to').value = (has.length ? list.filter(x => !has.includes(x)) : [...list, e]).join(', ');
      picksOn(); err(''); preview();
    }
    picksOn();
    return new Promise(resolve => {
      function finish(result) { root.removeEventListener('resize', scale); d.close(); d.remove(); resolve(result); }
      function tryClose() {
        if (busy) return;
        if (JSON.stringify({ ...values(), message: priorText ?? field('message').value }) !== clean && !root.confirm('Close without saving your changes? Press Save draft first to keep them.')) return;
        finish(null);
      }
      d.addEventListener('keydown', e => {
        if (e.defaultPrevented || !plainEscape(e)) return;
        e.preventDefault(); e.stopPropagation(); tryClose();
      });
      d.addEventListener('cancel', e => { e.preventDefault(); tryClose(); });
      d.addEventListener('input', () => { picksOn(); err(''); clearTimeout(timer); timer = setTimeout(preview, 150); });
      d.addEventListener('click', async e => {
        const pk = e.target.closest('[data-pick]');
        if (pk && !busy) return togglePick(+pk.dataset.pick);
        const a = e.target.closest('[data-a]') && e.target.closest('[data-a]').dataset.a;
        if (!a || busy) return;
        if (a === 'ccbcc') { showCc(true); field('cc').focus(); }
        if (a === 'close') tryClose();
        if (a === 'replace' && pl?.replace && activeUrl && included) {
          replacing = { ...methods };
          if (fixedMethods) Object.assign(methods, pl.hostedOptions);
          failure = ready = '';
          holdLink();
          err(''); paymentControls();
          return;
        }
        if (a === 'backlink' && replacing && !pending) {
          restoreLink(); failure = ready = '';
          Object.assign(methods, replacing); replacing = null; pending = null;
          err(''); paymentControls();
          return;
        }
        if (a === 'newlink') return newLink();
        if (replacing) return;
        if (a === 'addlink') await addLink(e.target.closest('[data-a]'));
        if (a === 'copylink') { const b = e.target.closest('[data-a]'); try { await root.navigator.clipboard.writeText(payEl.querySelector('.u').title); b.textContent = 'Copied'; } catch (_) { b.textContent = 'Select and copy'; } }
        if (a === 'restart') { fill(start); picksOn(); showCc(false); if (opts.key) dropSaved(opts.key); savedNote(0); clean = JSON.stringify(values()); preview(); }
        if (a === 'save') {
          const at = Date.now();
          if (savedUrl && savedUrl !== activeUrl && field('message').value.includes(savedUrl)) return err('This draft has an old payment link. Remove it before saving.');
          if (!opts.key || !writeSaved(opts.key, { ...values(), ...(methods ? { paymentIncluded: included, paymentUrl: activeUrl } : {}), savedAt: at })) return err('The draft could not be saved on this computer.');
          clean = JSON.stringify(values()); savedNote(at); err('');
        }
        if (a === 'send') {
          const v = values(), why = wrongAccount(opts) || check(v);
          if (why) return err(why);
          if (savedUrl && savedUrl !== activeUrl && v.message.includes(savedUrl)) return err('This draft has an old payment link. Remove it before sending.');
          if (methods && included && hostedProblem()) return err(hostedProblem());
          if (methods && included && !activeUrl) return err('Add the pay link or turn off Include payment link.');
          if (methods && activeUrl && included !== v.message.includes(activeUrl)) return err('Check the payment link in the message before sending.');
          const mail = mailOf(v);
          const list = k => root.parseEmailList(v[k]).list.join(', ');
          busy = true; err(''); if (methods) paymentControls();
          const btn = $('[data-a="send"]'); btn.disabled = true; btn.textContent = 'Sending…';
          d.querySelectorAll('.btn').forEach(b => { b.disabled = true; });
          try {
            const a = aliasOf(cur);
            await opts.send({ from: a ? root._fromHeader(a.email, a.name) : cur, to: list('to'), cc: list('cc'), bcc: list('bcc'), subject: v.subject.trim(), message: v.message, text: mail.text, html: mail.html });
            if (opts.key) dropSaved(opts.key);
            busy = false; finish({ sent: true, to: list('to') });
          } catch (x) {
            busy = false;
            d.querySelectorAll('.btn').forEach(b => { b.disabled = false; });
            if (methods) paymentControls();
            btn.textContent = 'Send';
            err(`It did not send. ${(x && x.message) || ''} Nothing was lost; try again.`.replace(/\s+/g, ' '));
          }
        }
      });
      root.addEventListener('resize', scale);
      d.showModal();
      requestAnimationFrame(scale);
      field(field('to').value ? 'message' : 'to').focus();
    });
  }
  root.MPEEmailWindow = { open, check, wrongAccount, PREFIX, SHOP };
})(typeof window === 'object' ? window : globalThis);
