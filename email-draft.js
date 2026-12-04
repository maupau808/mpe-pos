/* Gmail draft pieces shared by the register (index.html) and the Ledger page (ledger.html): base64 helpers, the MIME
 * builder and the email body. Moved here from index.html (one change: checkoutTotals is skipped when frozen totals are given) so both pages use ONE copy. buildEmailBody needs the
 * register's checkoutTotals only when order.ledgerTotals is absent; _emailIdentity needs the register's desktopGoogleAvailable.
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
async function _emailIdentity(token) {
  if (desktopGoogleAvailable()) {
    if (typeof window.mpeDesktop.google.gmailIdentity !== 'function') {
      throw new Error('This POS Desktop needs an update to load your Gmail signature. Use the browser POS for this email.');
    }
    return window.mpeDesktop.google.gmailIdentity();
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

function buildEmailBody(order, title, number, dateStr, signature = '') {
  // A short summary, not a copy of the invoice: the attached PDF is the document.
  const esc = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const money = value => '$' + Number(value).toFixed(2);
  const items = order.items || [];
  const frozenTotals = order.ledgerTotals;
  const split = globalThis.MPELedgerData?.splitOrderDiscount?.(items) || { items, discount: 0 };   // an after-tax order discount is not taxed
  const subtotal = split.items.reduce((sum, item) => sum + (parseFloat(item.sub) || 0), 0);
  const total = frozenTotals ? Number(frozenTotals.total) : checkoutTotals(subtotal, !!order.toggles?.cardFee, 0, split.discount).total;
  const kind = String(title).toLowerCase();
  const plus30 = () => {
    const d = new Date(dateStr);
    if (Number.isNaN(d.getTime())) return '';
    d.setDate(d.getDate() + 30);
    return d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  };
  const names = items.filter(item => String(item.desc || item.pn || '').trim()).map(item => {
    const qty = parseFloat(item.qty) || 1;
    return String(item.desc || item.pn).trim() + (qty !== 1 ? ` (${qty})` : '');
  });
  const itemText = names.length > 5 ? names.slice(0, 5).join(', ') + `, and ${names.length - 5} more` : names.join(', ');
  const rows = [['Date', dateStr]];
  if (kind === 'invoice') rows.push(['Due', plus30()]);
  if (kind === 'quote') rows.push(['Valid until', plus30()]);
  rows.push(['Items', itemText], ['Total', money(total)]);
  const shown = rows.filter(([, value]) => value);
  const greeting = 'Aloha' + (order.customer?.name ? ' ' + order.customer.name : '') + ',';
  const intro = `Your ${kind} ${number} from Maui Power Equipment is attached.`;
  const cell = 'padding:3px 16px 3px 0;vertical-align:top;text-align:left';
  const table = `<table style="border-collapse:collapse;font-size:14px;margin:8px 0 4px">` +
    shown.map(([label, value]) => `<tr><td style="${cell};color:#555">${esc(label)}</td>` +
      `<td style="${cell}${label === 'Total' ? ';font-weight:bold' : ''}">${esc(value)}</td></tr>`).join('') + `</table>`;
  // The summary sits before the signature, so Gmail swapping the signature never touches it.
  const signatureHtml = _signatureHtml(signature);
  // Invoices only (History passes order.payLink): the Helcim pay page, bank transfer first. Absent = output exactly as before.
  const payLink = kind === 'invoice' ? String(order.payLink || '').trim() : '';
  const payText = payLink ? `Pay online: ${payLink}\nBank transfer has no card fee, and card payments carry a surcharge.` : '';
  const payHtml = payLink ? `<p>Pay online: <a href="${esc(payLink)}">${esc(payLink)}</a><br>Bank transfer has no card fee, and card payments carry a surcharge.</p>` : '';
  const html = `<div dir="ltr" style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#111">` +
    `<p>${esc(greeting)}</p><p>${esc(intro)}</p>${table}${payHtml}${signatureHtml}</div>`;
  const text = [greeting, intro, shown.map(([label, value]) => `${label}: ${value}`).join('\n'), payText,
    _signatureText(signature)].filter(Boolean).join('\n\n');
  return { html, text };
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
  const paras = String(message || '').replace(/\r/g, '').trim().split(/\n{2,}/).filter(Boolean);
  const html = `<div dir="ltr" style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#111">` +
    paras.map(p => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('') + (opts.block ? _signatureBlockHtml(signature) : _signatureHtml(signature)) + `</div>`;
  const text = [String(message || '').trim(), _signatureText(signature)].filter(Boolean).join('\n\n');
  return { html, text };
}
// "a@x.com, b@y.com; c@z.com" -> { list, bad } (bad = the first entry that is not an email address).
function parseEmailList(value) {
  const list = String(value || '').split(/[,;\s]+/).map(v => v.trim()).filter(Boolean);
  return { list, bad: list.find(v => !/^[^@\s<>()"]+@[^@\s<>()"]+\.[a-z]{2,}$/i.test(v)) || '' };
}
