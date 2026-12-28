// The email window's checks, typed message and Cc/Bcc headers. Run: node POS/test_email_window.cjs
const assert = require('node:assert');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const ctx = { TextEncoder, btoa, window: {} };
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, 'email-draft.js'), 'utf8'), ctx);
Object.assign(ctx.window, { parseEmailList: ctx.parseEmailList, buildTypedEmail: ctx.buildTypedEmail, _fromHeader: ctx._fromHeader });
vm.runInContext(fs.readFileSync(path.join(__dirname, 'email-window.js'), 'utf8'), ctx);
const W = ctx.window.MPEEmailWindow;
const ok = { to: 'kai@example.test', cc: '', bcc: '', subject: 'Invoice L21001', message: 'Aloha' };
assert.equal(W.check(ok), '');
assert.match(W.check({ ...ok, to: '' }), /To/);
assert.match(W.check({ ...ok, cc: 'kai@example.test, nope' }), /nope/);
assert.match(W.check({ ...ok, subject: ' ' }), /subject/);
assert.deepEqual([...ctx.parseEmailList('a@x.co; b@y.com ,c@z.org').list], ['a@x.co', 'b@y.com', 'c@z.org']);
const mail = ctx.buildTypedEmail('Aloha Kai,\n\nLine one\nline <two>', '');
assert.equal(mail.text, 'Aloha Kai,\n\nLine one\nline <two>');
assert.match(mail.html, /<p>Aloha Kai,<\/p><p>Line one<br>line &lt;two&gt;<\/p>/);
const mime = ctx._buildEmailMime('kai@example.test', 'S', 't', 'a.pdf', 'QUJD', '', 'shop@example.test', 'b@y.com', 'c@z.org');
assert.match(mime, /\r\nCc: b@y\.com\r\n/);
assert.match(mime, /\r\nBcc: c@z\.org\r\n/);
assert.match(ctx._buildEmailMime('k@x.co', 'S', 't', 'a.pdf', 'QUJD', '', 'info@mauipowerequipment.com'), /\r\nFrom: "Maui Power Equipment" <info@mauipowerequipment\.com>\r\n/);
assert.doesNotMatch(ctx._buildEmailMime('k@x.co', 'S', 't', 'a.pdf', 'QUJD'), /Cc:|Bcc:/);
const shop = 'info@mauipowerequipment.com';
assert.equal(W.wrongAccount({ from: shop, accountEmail: 'INFO@mauipowerequipment.com' }), '');
assert.match(W.wrongAccount({ from: shop, accountEmail: 'trevor.kudo@example.test' }), /signed in as trevor\.kudo@example\.test/);
assert.match(W.wrongAccount({ from: 'sales@mauipowerequipment.com', accountEmail: shop }), /sales@/);
assert.match(W.wrongAccount({ from: shop }), /unknown account/);
// From picker (Trevor, 2026-12-04): a send-as address Gmail returned is allowed; anything else, or a wrong account, stays blocked.
const own = [{ email: shop }, { email: 'Trevor@mauipowerequipment.com' }];
assert.equal(W.wrongAccount({ from: 'trevor@mauipowerequipment.com', accountEmail: shop, aliases: own }), '');
assert.match(W.wrongAccount({ from: 'ryan@mauipowerequipment.com', accountEmail: shop, aliases: own }), /ryan@/);
assert.match(W.wrongAccount({ from: 'trevor@mauipowerequipment.com', accountEmail: 'trevor@mauipowerequipment.com', aliases: own }), /signed in as trevor@/);
assert.match(W.wrongAccount({ from: 'trevor@mauipowerequipment.com', accountEmail: shop }), /trevor@/);   // no list (older app): info@ only
assert.equal(ctx._fromHeader(shop, 'x'), '"Maui Power Equipment" <info@mauipowerequipment.com>');
assert.equal(ctx._fromHeader('trevor@mauipowerequipment.com', 'Trevor Kudo'), '"Trevor Kudo" <trevor@mauipowerequipment.com>');
assert.equal(ctx._fromHeader('a@x.co', 'Kū\r\nBcc: z@y.co'), ctx._fromHeader('a@x.co', 'Kū  Bcc: z@y.co'));
assert.match(ctx._fromHeader('a@x.co', 'Kū'), /^=\?UTF-8\?B\?[A-Za-z0-9+\/=]+\?= <a@x\.co>$/);
assert.match(ctx._buildEmailMime('k@x.co', 'S', 't', 'a.pdf', 'QUJD', '', ctx._fromHeader('ryan@mauipowerequipment.com', 'Ryan Shibano')), /\r\nFrom: "Ryan Shibano" <ryan@mauipowerequipment\.com>\r\n/);
assert.deepEqual(JSON.parse(JSON.stringify(ctx._sendAsList([{ sendAsEmail: 'a@x', isPrimary: true, displayName: 'A', signature: 's' }, { sendAsEmail: 'b@x', verificationStatus: 'accepted' }, { sendAsEmail: 'c@x', verificationStatus: 'pending' }]))),
  [{ email: 'a@x', name: 'A', signature: 's' }, { email: 'b@x', name: '', signature: '' }]);
console.log('PASS: shop-account failsafe; email window checks, typed message, Cc/Bcc headers');

// Pay link button: needs a real DOM, so the cases run in a hidden Electron page (no window shown, no dock icon).
// Shots: SHOT_DIR=/some/dir node POS/test_email_window.cjs writes t9_*.png there.
if (process.versions.electron) {
  const { app, BrowserWindow } = require('electron');
  if (app.dock) app.dock.hide();
  const SRC = ['email-draft.js', 'email-window.js'].map(f => fs.readFileSync(path.join(__dirname, f), 'utf8')).join('\n');
  const CASES = `(async () => {
    window.confirm = () => true; const out = [], ok = (n, c) => out.push([n, !!c]), sleep = ms => new Promise(r => setTimeout(r, ms));
    const base = { key: 'k1', heading: 'Email invoice L21001', from: 'info@mauipowerequipment.com', accountEmail: 'info@mauipowerequipment.com', to: 'kai@example.test', subject: 'Invoice L21001',
      signature: '', pages: [], attachment: 'Invoice-L21001.pdf', send: async () => {} };
    const START = 'Aloha Kai,\\n\\nYour invoice L21001 is attached.\\n\\nTotal: $100.00';
    const withPay = block => START.replace('Aloha Kai,', 'Aloha Kai,\\n\\n' + block);
    const startMessage = url => url ? withPay(helcimPayLines(url)) : START;
    const URL1 = 'https://pay.example.test/abc';
    const shot = async name => { if (window.__shot) await window.__shot(name); };
    const run = async (extra, drive) => {
      localStorage.clear();
      const p = MPEEmailWindow.open({ ...base, message: START, ...extra });
      await sleep(50);
      const d = document.querySelector('dialog.mew'), q = s => d.querySelector(s);
      const btn = () => q('[data-a="addlink"]');
      await drive({ d, q, btn, msg: () => q('[name="message"]').value });
      d.querySelector('[data-a="close"]').click(); await p; 
    };
    // register path: no option, no pay row at all
    await run({}, async ({ d, q }) => { ok('register: no pay row', !q('[data-pay]') && !d.innerHTML.includes('Add pay link')); ok('register: attachment line still there', q('.att')); });
    // button hidden when canAdd is false and no url; link + Copy and no button when a url exists
    await run({ payLink: { url: '', canAdd: false, add: async () => ({}), startMessage } }, async ({ q }) => ok('cannot add: no pay row', !q('[data-pay]')));
    await run({ payLink: { url: URL1, canAdd: false, add: async () => ({}), startMessage } }, async ({ q, btn }) => { ok('has url: link shown', q('[data-pay] .u').textContent === URL1); ok('has url: Copy, no button', q('[data-a="copylink"]') && !btn()); });
    // button shown above the attachment line
    let calls = 0;
    await run({ payLink: { url: '', canAdd: true, add: async () => { calls++; await sleep(80); return { url: URL1 }; }, startMessage } }, async ({ q, btn, msg }) => {
      ok('button shown', btn()); ok('button sits above attachment line', q('[data-pay]').nextElementSibling === q('.att'));
      await shot('button'); btn().click(); await sleep(20);
      ok('busy text while adding', btn() && btn().textContent.includes('Adding') && btn().disabled);
      await sleep(150);
      ok('add called once', calls === 1); ok('untouched message rebuilt with link', msg() === startMessage(URL1)); ok('link + Copy shown, button gone', q('[data-pay] .u').textContent === URL1 && q('[data-a="copylink"]') && !btn());
      ok('preview has an active payment hyperlink', q('.body').contentDocument.querySelector('a')?.href === URL1);
      await shot('added');
    });
    // edited message keeps their text and gets the lines
    await run({ payLink: { url: '', canAdd: true, add: async () => ({ url: URL1 }), startMessage } }, async ({ q, btn, msg }) => {
      const t = q('[name="message"]'); t.value = START + '\\n\\nMy own note.'; t.dispatchEvent(new Event('input', { bubbles: true }));
      btn().click(); await sleep(50);
      ok('edited: their text kept', msg().endsWith('\\n\\nMy own note.'));
      ok('edited: link follows greeting before summary', msg() === startMessage(URL1) + '\\n\\nMy own note.');
    });
    // error: plain text, nothing changes, button back
    await run({ payLink: { url: '', canAdd: true, add: async () => ({ error: 'Helcim said no.' }), startMessage } }, async ({ q, btn, msg }) => {
      btn().click(); await sleep(50);
      ok('error shown plainly', q('.err[role="alert"]').textContent.includes('Helcim said no.') && q('.err[role="alert"]').textContent.includes('Nothing changed'));
      ok('error: message unchanged', msg() === START); ok('error: button back and usable', btn() && !btn().disabled && btn().textContent === 'Add pay link');
      await shot('error');
    });
    await run({ payLink: { url: '', canAdd: true, add: async () => { throw new Error('boom'); }, startMessage } }, async ({ q, btn, msg }) => { btn().click(); await sleep(50); ok('throw: shown, message unchanged', q('.err[role="alert"]').textContent.includes('boom') && msg() === START); });
    const both = { ach: true, card: true, feeSaver: false };
    const linked = options => withPay(helcimPayLines(URL1, options));
    const paySettings = { options: both, hostedOptions: both, canAdd: true, autoInclude: true,
      add: async options => ({ url: URL1, message: linked(options), pages: ['fee page'] }),
      setIncluded: async (on, options) => ({ message: on ? linked(options) : START, pages: [on ? 'fee page' : 'plain page'] }) };
    // New Desktop uses the merchant's confirmed invoice methods, with fees off.
    const hosted = { ...paySettings, canPaymentRequest:true, invoiceMethodsConfirmed:true };
    await run({ payLink:hosted }, async ({ q, btn, msg }) => {
      const pick = key => q('[data-method="' + key + '"]');
      ok('confirmed methods locked and no fee choice', pick('ach').disabled && pick('card').disabled && (!pick('feeSaver') || pick('feeSaver').disabled));
      ok('confirmed link enabled', !btn().disabled);
      await shot('hosted');
      btn().click(); await sleep(30);
      ok('confirmed fee-free terms applied', msg() === linked(both));
    });
    await run({ payLink:{...hosted, invoiceMethodsConfirmed:false} }, async ({ q, btn }) => {
      ok('unconfirmed methods block creation', btn().disabled && q('[data-a=send]').disabled && /Settings/.test(q('[data-pay]').textContent));
      q('[data-method=include]').click();
      ok('plain invoice still available', !q('[data-a=send]').disabled);
    });
    const oldMethods = {ach:true, card:false, feeSaver:false};
    let replacement;
    await run({message:linked(oldMethods), payLink:{...hosted, url:URL1, options:oldMethods, replace:async m => {
      replacement=m; return {url:URL1+'2', revision:2, message:withPay(helcimPayLines(URL1+'2',m)), pages:['updated']};
    }}}, async ({ q, msg }) => {
      ok('old terms block sending and copying', q('[data-a=send]').disabled && q('[data-a=copylink]').disabled);
      q('[data-a=replace]').click();
      ok('replacement uses current defaults', q('[data-method=card]').checked && q('[data-method=card]').disabled);
      q('[data-a=backlink]').click();
      ok('Back preserves old terms and block', !q('[data-method=card]').checked && q('[data-a=send]').disabled);
      q('[data-a=replace]').click(); q('[data-a=newlink]').click(); await sleep(30);
      ok('replacement receives exact methods', replacement?.ach && replacement?.card && !replacement.feeSaver && !q('[data-a=send]').disabled && msg().includes(URL1+'2'));
    });
    // Simulate delivery only to a local callback, then decode the actual MIME parts.
    {
      localStorage.clear();
      const url = 'https://test.myhelcim.com/order/?token=sample&x=1';
      const note = 'I can deliver tomorrow.\\n\\n';
      const old = note + START + '\\n\\n' + helcimPayLines(url,both);
      localStorage.setItem(MPEEmailWindow.PREFIX + base.key, JSON.stringify({
        ...base, message: old, paymentIncluded:true, paymentUrl:url, savedAt:Date.now()
      }));
      let captured;
      const pending = MPEEmailWindow.open({ ...base, message: withPay(helcimPayLines(url,both)),
        payLink: { ...paySettings, url }, send: async v => { captured = v; } });
      await sleep(60);
      const d = document.querySelector('dialog.mew');
      const preview = d.querySelector('.body').contentDocument;
      const a = preview.querySelector('a');
      ok('saved draft: clickable payment link directly below greeting', a?.getAttribute('href') === url &&
        a.textContent === 'Pay online' && a.parentNode.previousElementSibling.textContent === 'Aloha Kai,' &&
        a.parentNode.nextElementSibling.textContent.startsWith('Your invoice'));
      d.querySelector('[data-a=send]').click();
      await pending;
      const raw = _buildEmailMime(captured.to,captured.subject,captured.text,'test.pdf','QUJD',captured.html);
      const parts = raw.split('Content-Transfer-Encoding: base64\\r\\n\\r\\n').slice(1,3).map(x=>atob(x.split('\\r\\n--')[0]));
      ok('plain MIME keeps note and full URL in position', parts[0] === note + withPay(helcimPayLines(url,both)));
      const delivered = new DOMParser().parseFromString(parts[1],'text/html');
      ok('HTML MIME has one exact link before summary', delivered.querySelectorAll('a').length === 1 &&
        delivered.querySelector('a').href === url && delivered.querySelector('p:nth-child(3) a')?.textContent === 'Pay online');
      const typed = buildTypedEmail('My link ' + url + '\\n<em>unsafe</em>', '', {payLink:url});
      ok('custom payment wording keeps link, unrelated markup stays escaped', typed.html.includes('<a href=') && typed.html.includes('&lt;em&gt;'));
      ok('only exact active HTTPS link is clickable', !buildTypedEmail('Pay online: '+url+'xyz','',{payLink:url}).html.includes('<a ') &&
        !buildTypedEmail('Pay online: javascript:alert(1)','',{payLink:'javascript:alert(1)'}).html.includes('<a '));
    }
    // Reopen a draft that still contains the old automatic debit paragraph.
    {
      localStorage.clear();
      const fees = { ...both, feeSaver:true };
      const oldBlock = 'Pay online: '+URL1+'\\nBank transfers are free. Credit card payments incur a surcharge shown before you confirm payment.';
      const retired = "PAYING WITH DEBIT? Please reply to this email first. I'll turn off Fee Saver and let you know when to pay.";
      const edited = 'My delivery note.\\n\\n' + withPay(oldBlock + '\\n\\n' + retired);
      localStorage.setItem(MPEEmailWindow.PREFIX + base.key, JSON.stringify({
        ...base, message:edited, paymentIncluded:true, paymentUrl:URL1, savedAt:Date.now()
      }));
      let captured;
      const pending = MPEEmailWindow.open({ ...base, message:linked(fees), payLink:{ ...paySettings, url:URL1, options:fees },
        send:async v=>{captured=v;} });
      await sleep(70);
      const d = document.querySelector('dialog.mew'), preview = d.querySelector('.body').contentDocument;
      ok('older Fee Saver draft keeps custom note and removes debit notice',d.querySelector('[name=message]').value === 'My delivery note.\\n\\n'+linked(fees) &&
         !preview.body.textContent.includes('PAYING WITH DEBIT?'));
      d.querySelector('[data-a=send]').click();
      await pending;
      const raw = _buildEmailMime(captured.to,captured.subject,captured.text,'test.pdf','QUJD',captured.html);
      const [plain,html] = raw.split('Content-Transfer-Encoding: base64\\r\\n\\r\\n').slice(1,3).map(x=>atob(x.split('\\r\\n--')[0]));
      const sent = new DOMParser().parseFromString(html,'text/html');
      const anchor = sent.querySelector('a');
      ok('Fee Saver terms and link without debit notice in both MIME parts', plain.includes('Credit card payments incur') &&
        sent.body.textContent.includes('Credit card payments incur') && !/PAYING WITH DEBIT|turn off Fee Saver/.test(plain+html) &&
        anchor?.href === URL1 && anchor.parentNode.nextElementSibling.textContent.startsWith('Your invoice'));
      ok('no notice on fee-free, unknown or omitted links', [both,undefined,{ach:true,card:false,feeSaver:false},{ach:false,card:true,feeSaver:false}]
        .every(options=>!helcimPayLines(URL1,options).includes('DEBIT')) && !helcimPayLines('',fees));
    }
    // Saved with no URL, then the verified link appears on the invoice.
    for (const include of [true, false]) {
      localStorage.clear();
      const typed = 'Delivery note. ' + START;
      localStorage.setItem(MPEEmailWindow.PREFIX + base.key, JSON.stringify({
        ...base, message: typed, paymentIncluded: include, paymentUrl: '', savedAt: Date.now()
      }));
      const pending = MPEEmailWindow.open({ ...base, message: linked(both), pages: ['linked page'], payLink: { ...paySettings, url: URL1 } });
      await sleep(50);
      const d = document.querySelector('dialog.mew'), msg = d.querySelector('[name="message"]').value;
      ok('link recovered after saving a draft preserves the note and choice ' + include,
        msg === (include ? 'Delivery note. ' + linked(both) : typed) && msg.split(URL1).length === (include ? 2 : 1) &&
        d.querySelector('[data-method="include"]').checked === include);
      d.querySelector('[data-a="close"]').click();
      await pending;
    }
    await run({ pages: ['plain page'], payLink: paySettings }, async ({ q, btn, msg }) => {
      const pick = key => q('[data-method="' + key + '"]');
      q('[data-a="send"]').click();
      ok('missing link blocks send', q('.err').textContent.includes('Add the pay link'));
      pick('feeSaver').click();
      ok('fee warning in preview', q('[data-pay]').textContent.includes('surcharge'));
      pick('card').click();
      ok('mismatch blocks link, Fee Saver disabled', btn().disabled && pick('feeSaver').disabled && !pick('feeSaver').checked);
      pick('card').click(); pick('feeSaver').click();
      q('[name="message"]').value += ' My note.';
      await shot('methods');
      btn().click(); await sleep(30);
      ok('selected fee and custom message', msg() === linked({ ...both, feeSaver: true })+' My note.' && !msg().includes('PAYING WITH DEBIT?'));
      ok('stored methods locked', pick('card').disabled && pick('feeSaver').disabled);
      pick('include').click(); await sleep(30);
      ok('without link keeps edit and plain PDF', msg() === START + ' My note.' && q('.page').srcdoc === 'plain page');
      pick('include').click(); await sleep(30);
      ok('with link restores wording, placement and PDF', msg() === linked({ ...both, feeSaver: true })+' My note.' && q('.page').srcdoc === 'fee page');
    });
    for (const ach of [true, false]) {
      const options = { ach, card: !ach, feeSaver: false };
      await run({ payLink: { ...paySettings, options, hostedOptions: options } }, async ({ q, btn, msg }) => {
        btn().click(); await sleep(20);
        ok('only selected payment option ' + ach, msg().includes('bank transfer') === ach && msg().includes('credit card') === !ach && !msg().includes('surcharge'));
      });
    }
    // Signature (Trevor, 2026-11-07): part of the message box, formatting kept, editable; typed lines are sent and kept in a draft.
    const SIG = '<div style="color:rgb(0,0,0)"><b>Shop Name</b><br><a href="https://shop.example.test">shop.example.test</a></div>';
    localStorage.clear();
    let sent = null;
    const ps = MPEEmailWindow.open({ ...base, message: START, signature: SIG, send: async f => { sent = f; } });
    await sleep(50);
    let d = document.querySelector('dialog.mew'), sig = d.querySelector('.msg [data-sig]');
    ok('signature: in the message box, editable', sig && sig.isContentEditable && sig.closest('.msg').querySelector('textarea'));
    ok('signature: formatting kept (bold, link)', sig.querySelector('b') && sig.querySelector('a[href="https://shop.example.test"]') && /-- /.test(sig.textContent));
    ok('signature: no "goes below" hint', !d.innerHTML.includes('goes below the message'));
    sig.insertAdjacentHTML('beforeend', '<div>Trevor</div>'); sig.dispatchEvent(new Event('input', { bubbles: true }));
    await shot('signature');
    d.querySelector('[data-a="save"]').click();
    d.querySelector('[data-a="close"]').click(); await ps;
    const ps2 = MPEEmailWindow.open({ ...base, message: START, signature: SIG, send: async f => { sent = f; } });
    await sleep(50);
    d = document.querySelector('dialog.mew'); sig = d.querySelector('[data-sig]');
    ok('signature: the saved draft keeps the typed name', /Trevor/.test(sig.textContent) && sig.querySelector('b'));
    d.querySelector('[data-a="send"]').click(); await ps2;
    ok('signature: sent html has the edits, the bold, the link and one "-- " line', sent && /Trevor/.test(sent.html) && /<b>Shop Name<\\/b>/.test(sent.html) && (sent.html.match(/-- /g) || []).length === 1);
    ok('signature: sent text has the typed name', sent && /Shop Name[\\s\\S]*Trevor/.test(sent.text));
    // From picker (Trevor, 2026-12-04): one address = no picker; several = picker, signature swaps, the pick is remembered and sent.
    const AL = [{ email: 'info@mauipowerequipment.com', name: 'Maui Power Equipment', signature: '<b>Shop sig</b>' },
      { email: 'trevor@mauipowerequipment.com', name: 'Trevor Kudo', signature: '<i>Trevor sig</i>' },
      { email: 'ryan@mauipowerequipment.com', name: 'Ryan Shibano', signature: '<u>Ryan sig</u>' }];
    localStorage.clear();
    let g = MPEEmailWindow.open({ ...base, message: START, signature: '<b>Shop sig</b>', aliases: [AL[0]] });
    await sleep(50); d = document.querySelector('dialog.mew');
    ok('picker: one address shows plain From text, no picker', !d.querySelector('select[name="from"]') && /From info@/.test(d.querySelector('.from').textContent));
    d.querySelector('[data-a="close"]').click(); await g;
    localStorage.clear(); sent = null;
    g = MPEEmailWindow.open({ ...base, message: START, signature: AL[0].signature, aliases: AL, send: async f => { sent = f; } });
    await sleep(50); d = document.querySelector('dialog.mew');
    let sel = d.querySelector('select[name="from"]'); sig = d.querySelector('[data-sig]');
    ok('picker: shown, first time on Gmail default (info@) with its signature', sel && sel.options.length === 3 && sel.value === AL[0].email && sig.querySelector('b'));
    sel.value = AL[1].email; sel.dispatchEvent(new Event('change', { bubbles: true }));
    ok('picker: picking Trevor swaps the signature (formatting kept, one "-- ")', sig.querySelector('i') && !sig.querySelector('b') && (sig.textContent.match(/-- /g) || []).length === 1);
    d.querySelector('[data-a="send"]').click(); await g;
    ok('picker: send carries the From header with Gmail display name', sent && sent.from === '"Trevor Kudo" <trevor@mauipowerequipment.com>' && /Trevor sig/.test(sent.html) && !/Shop sig/.test(sent.html));
    ok('picker: pick remembered on this computer', localStorage.getItem('mpeEmailFromV1') === AL[1].email);
    g = MPEEmailWindow.open({ ...base, message: START, signature: AL[0].signature, aliases: AL });
    await sleep(50); d = document.querySelector('dialog.mew');
    ok('picker: next time defaults to the last pick and its signature', d.querySelector('select[name="from"]').value === AL[1].email && d.querySelector('[data-sig] i'));
    d.querySelector('[data-a="close"]').click(); await g;
    // a saved draft keeps its From, over the remembered one
    localStorage.setItem('mpeEmailFromV1', AL[0].email);
    g = MPEEmailWindow.open({ ...base, message: START, signature: AL[0].signature, aliases: AL });
    await sleep(50); d = document.querySelector('dialog.mew'); sel = d.querySelector('select[name="from"]');
    sel.value = AL[2].email; sel.dispatchEvent(new Event('change', { bubbles: true }));
    d.querySelector('[data-a="save"]').click(); d.querySelector('[data-a="close"]').click(); await g;
    localStorage.setItem('mpeEmailFromV1', AL[0].email);
    g = MPEEmailWindow.open({ ...base, message: START, signature: AL[0].signature, aliases: AL });
    await sleep(50); d = document.querySelector('dialog.mew');
    ok('picker: saved draft keeps its From and signature', d.querySelector('select[name="from"]').value === AL[2].email && d.querySelector('[data-sig] u'));
    d.querySelector('[data-a="close"]').click(); await g;
    // Send stays blocked when the account is not the shop's, whatever the From
    localStorage.clear();
    g = MPEEmailWindow.open({ ...base, accountEmail: 'someone@example.test', message: START, signature: AL[0].signature, aliases: AL });
    await sleep(50); d = document.querySelector('dialog.mew');
    ok('picker: wrong Google account still blocks Send', d.querySelector('[data-a="send"]').disabled && /signed in as someone@/.test(d.textContent));
    d.querySelector('[data-a="close"]').click(); await g;
    return out;
  })()`;
  process.on('unhandledRejection', e => { console.log('FAIL: ' + (e && (e.stack || e.message || JSON.stringify(e)))); app.exit(1); });
  app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, width: 1200, height: 800, webPreferences: { offscreen: true } });
    await win.loadFile(path.join(__dirname, 'email-draft.js'));
    await win.webContents.executeJavaScript(SRC + '\nwindow.parseEmailList = parseEmailList; window.buildTypedEmail = buildTypedEmail; 0;');
    if (process.env.SHOT_DIR) {
      let n = 0; win.webContents.on('console-message', () => {});
      await win.webContents.executeJavaScript('window.__shot = async name => { window.__shotName = name; while (window.__shotName) await new Promise(r => setTimeout(r, 20)); await new Promise(r => setTimeout(r, 300)); }; 0');
    }
    // Screenshots: poll the page for a requested name, capture, clear.
    let busyShot = false;
    const timer = process.env.SHOT_DIR && setInterval(async () => {
      if (busyShot) return; busyShot = true;
      const name = await win.webContents.executeJavaScript('window.__shotName || null');
      if (name) { await new Promise(r => setTimeout(r, 300)); fs.writeFileSync(path.join(process.env.SHOT_DIR, 't9_' + name + '.png'), (await win.webContents.capturePage()).toPNG()); await win.webContents.executeJavaScript('window.__shotName = null; 0'); }
      busyShot = false;
    }, 10);
    const res = await win.webContents.executeJavaScript(`(async () => { try { return await ${CASES}; } catch (x) { return [['threw ' + (x && x.stack || x), false]]; } })()`).catch(e => { console.log('FAIL: ' + (e && (e.message || JSON.stringify(e)))); app.exit(1); return []; });
    clearInterval(timer);
    const bad = res.filter(r => !r[1]);
    res.forEach(r => console.log((r[1] ? 'ok   ' : 'FAIL ') + r[0]));
    console.log(bad.length ? `FAIL: ${bad.length}/${res.length} pay link cases` : `PASS: ${res.length}/${res.length} pay link cases`);
    app.exit(bad.length ? 1 : 0);
  });
} else {
  const bin = path.join(__dirname, '..', 'POSDesktop', 'node_modules', '.bin', 'electron');
  if (!fs.existsSync(bin)) console.log('SKIP: pay link cases need POSDesktop/node_modules (Electron)');
  else {
    const r = require('node:child_process').spawnSync(bin, [__filename], { stdio: 'inherit', env: { ...process.env, ELECTRON_ENABLE_LOGGING: '' } });
    process.exit(r.status === null ? 1 : r.status);
  }
}
