/* Gmail draft pieces shared by the register (index.html) and the Ledger page (ledger.html): base64 helpers, the MIME
 * builder and the email body. Moved here from index.html so both pages use ONE copy. _emailIdentity needs the register's desktopGoogleAvailable.
 * Classic script: the functions are page globals, as they were inline. Test: node POS/test_email_document.cjs */
function _bytesToB64(bytes) {
  let bin = ''; const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  return btoa(bin);
}
function _b64UrlUtf8(str) {
  return _bytesToB64(new TextEncoder().encode(str)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function _blobToB64(blob) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result.split(',')[1]); r.onerror = rej; r.readAsDataURL(blob); });
}
function _buildEmailMime(to, subject, bodyText, filename, pdfB64, bodyHtml = '', from = '', cc = '', bcc = '') {
  const boundary = 'mpe_' + Date.now();
  const alternative = boundary + '_body';
  const header = value => String(value || '').replace(/[\r\n]/g, ' ');
  const encoded = value => _bytesToB64(new TextEncoder().encode(value)).match(/.{1,76}/g)?.join('\r\n') || '';
  return [
    'MIME-Version: 1.0',
    'To: ' + header(to),
    // The shop address carries its name, as Gmail's own setting does ("Maui Power Equipment"); a bare address shows as "info".
    ...(from ? ['From: ' + (/^info@mauipowerequipment\.com$/i.test(String(from).trim()) ? '"Maui Power Equipment" <info@mauipowerequipment.com>' : header(from))] : []),
    ...(cc ? ['Cc: ' + header(cc)] : []),
    ...(bcc ? ['Bcc: ' + header(bcc)] : []), // Gmail delivers to Bcc and strips the header
    'Subject: =?UTF-8?B?' + _bytesToB64(new TextEncoder().encode(header(subject))) + '?=',
    'Content-Type: multipart/mixed; boundary="' + boundary + '"',
    '', '--' + boundary,
    'Content-Type: multipart/alternative; boundary="' + alternative + '"',
    '', '--' + alternative,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64', '', encoded(bodyText),
    ...(bodyHtml ? ['', '--' + alternative,
      'Content-Type: text/html; charset="UTF-8"',
      'Content-Transfer-Encoding: base64', '', encoded(bodyHtml)] : []),
    '', '--' + alternative + '--',
    '', '--' + boundary,
    'Content-Type: application/pdf',
    'Content-Transfer-Encoding: base64',
    'Content-Disposition: attachment; filename="' + header(filename).replace(/["\\]/g, '_') + '"',
    '', pdfB64.match(/.{1,76}/g)?.join('\r\n') || '',
    '', '--' + boundary + '--', ''
  ].join('\r\n');
}

// The From header for a send-as address: "Display Name" <address>. The shop address always keeps "Maui Power Equipment";
// a non-ASCII name goes out as an encoded word.
function _fromHeader(email, name) {
  email = String(email || '').trim().replace(/[\r\n<>"]/g, '');
  name = /^info@mauipowerequipment\.com$/i.test(email) ? 'Maui Power Equipment' : String(name || '').replace(/[\r\n<>"\\]/g, ' ').trim();
  if (!name) return email;
  return (/^[\x20-\x7e]+$/.test(name) ? '"' + name + '"' : '=?UTF-8?B?' + _bytesToB64(new TextEncoder().encode(name)) + '?=') + ' <' + email + '>';
}
// The account's own send-as addresses the From picker may offer (Trevor, 2026-12-04): the primary one or an accepted one.
function _sendAsList(sendAs) {
  return (sendAs || []).filter(a => a.sendAsEmail && (a.isPrimary || a.verificationStatus === 'accepted'))
    .map(a => ({ email: a.sendAsEmail, name: a.displayName || '', signature: a.signature || '' }));
}
// The app's Google sign-in is older than its Gmail permission (counter PCs signed in Aug 2026, Gmail added Nov): Gmail refuses. Only the
// message crosses from the app, so it is matched on text. Returns the error to show (emailConsentRequired: sign in again), or null.
function _gmailRefusal(err) {
  if (!/sign in to POS again|insufficient authentication scopes|insufficient permission/i.test(String((err && err.message) || ''))) return null;
  const error = new Error('Google needs to approve email on this computer again. Approve it in the browser window that opens.');
  error.emailConsentRequired = true;
  return error;
}
async function _emailIdentity(token) {
  if (desktopGoogleAvailable()) {
    if (typeof window.mpeDesktop.google.gmailIdentity !== 'function') {
      throw new Error('This POS Desktop needs an update to load your Gmail signature. Use the browser POS for this email.');
    }
    return window.mpeDesktop.google.gmailIdentity().catch(e => { throw _gmailRefusal(e) || e; });
  }
  const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/settings/sendAs?fields=sendAs(sendAsEmail,displayName,isDefault,isPrimary,verificationStatus,signature)', {
    headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(15000),
  });
  if (response.status === 401 || response.status === 403) {
    const error = new Error('Sign in again to allow POS to read your Gmail signature.');
    error.emailConsentRequired = true;
    throw error;
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || 'Could not read your Gmail signature.');
  const aliases = data.sendAs || [];
  const sender = aliases.find(alias => alias.isDefault) || aliases.find(alias => alias.isPrimary);
  if (!sender?.sendAsEmail) throw new Error('Gmail did not return your default From address.');
  return { email: sender.sendAsEmail, accountEmail: aliases.find(alias => alias.isPrimary)?.sendAsEmail || sender.sendAsEmail, signature: sender.signature || '', aliases: _sendAsList(aliases) };
}

const DEBIT_HEADING = 'PAYING WITH DEBIT?';
const DEBIT_NOTICE = DEBIT_HEADING + " Please reply to this email first. I'll turn off Fee Saver and let you know when to pay.";

function helcimPayLines(url, options) {
  if (!url) return '';
  const note = !options ? 'Bank transfer has no card fee, and card payments carry a surcharge.'
    : options.ach && options.card ? (options.feeSaver
      ? 'Bank transfers are free. Credit card payments incur a surcharge shown before you confirm payment.'
      : 'Pay by bank transfer or credit card at no additional cost.')
    : options.card ? 'Pay by credit card at no additional cost.'
    : 'Pay by bank transfer (ACH) at no additional cost.';
  const debit = options?.card && options.ach && options.feeSaver === true ? '\n\n' + DEBIT_NOTICE : '';
  return `Pay online: ${url}\n${note}${debit}`;
}
// The email window's starting message (Trevor, report b1ff05ce, 2026-12-07): a short greeting, then a mini invoice with the numbers the
// attached PDF shows, taken from the document request the PDF is made from (order.request: lines, totals, payments). Plain text, one
// "qty × item - price" line per line item (note lines as they sit, $0 lines kept), then Subtotal, Tax, Total, payments and Remaining due.
// Never Cost or margin. Invoices with a live pay link (order.payLink) add the pay lines. No request: greeting only.
function buildEmailBody(order, title, number, dateStr, signature = '') {
  const kind = String(title).toLowerCase();
  const cents = v => Math.round((Number(v) || 0) * 100);
  const usd = c => (c < 0 ? '-' : '') + '$' + (Math.abs(c) / 100).toFixed(2);
  const name = String(order.customer?.name || '').trim();
  const first = name.includes(',') ? name : name.split(/\s+/)[0];   // "Last, First" keeps whole: no guessing which word is the first name
  const greeting = `Aloha${first ? ' ' + first : ''}, your ${kind} ${number} from Maui Power Equipment is attached.`;
  const req = order.request;
  let mini = '';
  if (req && req.totals) {
    const t = req.totals, row = (label, c) => `${label}: ${usd(c)}`;
    const lines = (req.lines || []).map(l => l.kind === 'note' ? String(l.description || '').trim()
      : `${String(l.quantity || '1').trim()} × ${String(l.description || l.part_number || '').trim()} - ${usd(cents(l.line_total))}`).filter(Boolean);
    const sums = [row('Subtotal', cents(t.subtotal))];
    if (cents(t.card_fee)) sums.push(row('Card fee', cents(t.card_fee)));
    sums.push(row('Tax', cents(t.tax)));
    if (cents(t.discount_after_tax)) sums.push(row('Discount', -cents(t.discount_after_tax)));
    sums.push(row('Total', cents(t.total)));
    // Payments as the PDF prints them: the payment list, else the older Amount paid / Deposit paid single line.
    const paid = req.payments ? req.payments.map(p => [`Paid ${String(p.date).slice(5, 7)}/${String(p.date).slice(8, 10)}`, cents(p.amount)])
      : cents(req.paid) ? [['Paid', cents(req.paid)]] : cents(req.deposit) ? [['Deposit paid', cents(req.deposit)]] : [];
    if (paid.length && (kind === 'invoice' || kind === 'quote')) {
      paid.forEach(([label, c]) => sums.push(row(label, -c)));
      sums.push(row('Remaining due', Math.max(0, cents(t.total) - paid.reduce((n, [, c]) => n + c, 0))));
    }
    mini = [`${title} ${number}`, ...lines].join('\n') + '\n\n' + sums.join('\n');
  }
  // Invoices only (History passes order.payLink): the Helcim pay page, bank transfer first.
  const payLink = kind === 'invoice' ? String(order.payLink || '').trim() : '';
  const pay = helcimPayLines(payLink, order.payOptions || req?.pay_options);
  return buildTypedEmail([greeting, pay, mini].filter(Boolean).join('\n\n'), signature, { payLink });
}
function _signatureHtml(signature) {
  // One blank line before the signature (Trevor, 2026-11-07): the 1em top margin merges with the last paragraph's bottom margin.
  return signature ? `<div style="margin-top:1em"><span class="gmail_signature_prefix">-- </span><br><div dir="ltr" class="gmail_signature" data-smartmail="gmail_signature">${signature}</div></div>` : '';
}
function _signatureText(signature) {
  if (!signature) return '';
  return new DOMParser().parseFromString(signature.replace(/<br\s*\/?\s*>/gi, '\n').replace(/<\/(?:div|p|tr)>/gi, '\n'), 'text/html').body.textContent.trim();
}
// What the email window's signature box starts with: the "-- " line and the Gmail signature, formatting kept.
function signatureBlockStart(signature) {
  return signature ? `<span class="gmail_signature_prefix">-- </span><br>${signature}` : '';
}
// The edited signature box as sent (opts.block): already holds its "-- " line; blank when everything in it was deleted.
function _signatureBlockHtml(block) {
  const text = _signatureText(block);
  return text ? `<div style="margin-top:1em"><div dir="ltr" class="gmail_signature" data-smartmail="gmail_signature">${block}</div></div>` : '';
}
// The email window's message as typed, plus the Gmail signature: { text, html } for the MIME builder. opts.block: signature is the
// email window's edited signature box (signatureBlockStart, then whatever was typed there).
function buildTypedEmail(message, signature = '', opts = {}) {
  const esc = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  // Only the active checkout supplied by POS gets a hyperlink. The editable
  // message and the plain-text MIME alternative keep the full URL.
  const url = opts.payLink;
  const canLink = typeof url === 'string' && /^https:\/\/[^\s<>"'\\]+$/i.test(url);
  function lineHtml(line) {
    if (canLink && line === DEBIT_NOTICE) return '<strong>' + DEBIT_HEADING + '</strong>' + esc(line.slice(DEBIT_HEADING.length));
    if (!canLink || !line.includes(url)) return esc(line);
    const link = label => `<a href="${esc(url)}" style="color:#145b39;font-weight:700;text-decoration:underline">${esc(label)}</a>`;
    if (line.trim() === 'Pay online: ' + url) return link('Pay online');
    // Keep the cashier's custom wording. Never link an edited or partial URL.
    return line.split(/(\s+)/).map(word => word === url ? link(url) : esc(word)).join('');
  }
  const paras = String(message || '').replace(/\r/g, '').trim().split(/\n{2,}/).filter(Boolean);
  const html = `<div dir="ltr" style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#111">` +
    paras.map(p => `<p>${p.split('\n').map(lineHtml).join('<br>')}</p>`).join('') + (opts.block ? _signatureBlockHtml(signature) : _signatureHtml(signature)) + `</div>`;
  const text = [String(message || '').trim(), _signatureText(signature)].filter(Boolean).join('\n\n');
  return { html, text };
}
// "a@x.com, b@y.com; c@z.com" -> { list, bad } (bad = the first entry that is not an email address).
function parseEmailList(value) {
  const list = String(value || '').split(/[,;\s]+/).map(v => v.trim()).filter(Boolean);
  return { list, bad: list.find(v => !/^[^@\s<>()"]+@[^@\s<>()"]+\.[a-z]{2,}$/i.test(v)) || '' };
}
