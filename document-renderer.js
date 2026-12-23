'use strict';

// Fills POS/document-template.html (the one shared template) with a sale: the counter's copy of Ledger's
// render_official_html (Ledger/tools/ledger_recipient_document.py). Pure: no file, no network, no Electron. The markup comes
// from the template; this file only works out the values. Keep it line for line with the Python, because
// test/document-renderer.test.js requires byte-identical output for the cases in test/fixtures/document_parity.json.

// Loads two ways: require() in Node (Desktop, tests), and a plain <script> on the website register, which gets window.MPEDocumentRenderer
// (nothing else leaks into the page: the file is wrapped).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else root.MPEDocumentRenderer = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
const PIECE = /<template data-name="([^"]+)">\n([\s\S]*?)\n<\/template>/g;
const SLOT = /\{\{(\w+)\}\}/g;

const TEXT_FIELDS = ['shop_name', 'address_1', 'address_2', 'phone', 'email', 'invoice_footer_1', 'invoice_footer_2', 'quote_footer',
  'receipt_footer', 'default_terms', 'closing'];
// The wording used until the counter has a saved copy of Ledger's Document settings: Ledger's own defaults
// (Ledger/tools/ledger_document_settings.py). The parity test renders with these and compares to Ledger's bytes.
// Invoice footer line 1 when the invoice has an online pay link (extras.pay_link; Trevor, 2026-11-17). Without one it is invoice_footer_1.
const PAY_LINK_FOOTER = 'Please either pay via the link (surcharge added for credit cards) or send a check made payable to:';
function payLinkFooter(options) {
  if (!options || options.feeSaver) return PAY_LINK_FOOTER;
  const method = options.ach && options.card ? 'bank transfer or credit card' : options.card ? 'credit card' : 'bank transfer';
  return `Pay online by ${method} or send a check made payable to:`;
}
const DEFAULT_SETTINGS = Object.freeze({
  shop_name: 'Maui Power Equipment',
  address_1: '970 Lower Main St',
  address_2: 'Wailuku, HI 96793',
  phone: '(808) 249-2730',
  email: 'info@mauipowerequipment.com',
  invoice_footer_1: 'Please send a check made payable to:',
  invoice_footer_2: 'Maui Power Equipment Inc.\n970 Lower Main St\nWailuku, HI 96793',
  quote_footer: 'Quotes are valid for {valid_days} days from issued date. However, Maui Power Equipment maintains the right to adjust prices in response to extreme increases in product or freight cost.',
  receipt_footer: '',
  default_terms: 'Net 30',
  closing: 'Mahalo for your business.',
  quote_valid_days: 30,
  style: 'counter',
});
const TAX_LABEL = 'Tax (4.712%)';
const TITLES = Object.freeze({ invoice: 'Invoice', quote: 'Quote', receipt: 'Receipt' });
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const EXTRA_LIMITS = { po: 200, received_by: 200, terms: 200, ordered_by: 200, bill_to: 500, paid: 20, deposit: 20, revised_on: 10, valid_until: 10 };

class DocumentRenderError extends Error {}

// Payment history (Trevor, 2026-11-16): [{ date: 'YYYY-MM-DD', amount: 'x.xx' (or '-x.xx' for a credit moved off the sale) }], oldest first, at most MAX_PAYMENTS. Strict: anything
// off-shape is refused (never silently trimmed), so a printed "Remaining due" is never worked out from a partial list.
const MAX_PAYMENTS = 24;
function cleanPayments(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_PAYMENTS) throw new DocumentRenderError('Payments are not valid');
  const list = value.map((p) => {
    if (!p || typeof p !== 'object' || typeof p.date !== 'string' || typeof p.amount !== 'string'
        || !/^\d{4}-\d{2}-\d{2}$/.test(p.date) || !/^-?\d{1,12}\.\d{2}$/.test(p.amount)) throw new DocumentRenderError('Payments are not valid');
    isoParts(p.date);
    return { date: p.date, amount: p.amount };
  });
  return list.map((p, i) => [p, i]).sort((a, b) => (a[0].date < b[0].date ? -1 : a[0].date > b[0].date ? 1 : a[1] - b[1])).map((x) => x[0]);
}

function parseTemplate(text) {
  const pieces = new Map();
  for (const match of String(text).matchAll(PIECE)) pieces.set(match[1], match[2]);
  return pieces;
}

function escape(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
}

// ---- exact decimals (Python's Decimal): an integer count of 10^-scale ----
function dec(value) {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(value).trim());
  if (!match) throw new DocumentRenderError('Amount is not a plain decimal');
  const fraction = match[3] || '';
  return { n: BigInt(match[1] + match[2] + fraction), scale: fraction.length };
}
const align = (a, b) => {
  const scale = Math.max(a.scale, b.scale);
  return [a.n * 10n ** BigInt(scale - a.scale), b.n * 10n ** BigInt(scale - b.scale), scale];
};
const isZero = (a) => a.n === 0n;
const isOne = (a) => a.n === 10n ** BigInt(a.scale);
const mul = (a, b) => ({ n: a.n * b.n, scale: a.scale + b.scale });
const sub = (a, b) => { const [x, y, scale] = align(a, b); return { n: x - y, scale }; };
const add = (a, b) => { const [x, y, scale] = align(a, b); return { n: x + y, scale }; };
const maxZero = (a) => (a.n < 0n ? { n: 0n, scale: 2 } : a);

function money(value) {
  const a = typeof value === 'object' ? value : dec(value);
  let cents;
  if (a.scale <= 2) cents = a.n * 10n ** BigInt(2 - a.scale);
  else {
    const divisor = 10n ** BigInt(a.scale - 2);
    if (a.n % divisor !== 0n) throw new DocumentRenderError('Artifact money must have exact cents');
    cents = a.n / divisor;
  }
  const negative = cents < 0n;
  const digits = (negative ? -cents : cents).toString().padStart(3, '0');
  const whole = digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `$${negative ? '-' : ''}${whole}.${digits.slice(-2)}`;
}

// ---- dates (ISO text in, long text out; no time zones involved) ----
function isoParts(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
  if (!match) throw new DocumentRenderError('Date is not ISO');
  const parts = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (parts[1] < 1 || parts[1] > 12 || parts[2] < 1 || parts[2] > 31) throw new DocumentRenderError('Date is not ISO');
  return parts;
}
function longDate(value) {
  const [year, month, day] = isoParts(value);
  return `${MONTHS[month - 1]} ${day}, ${year}`;
}
// Explicit saved times (History) may be blank; never turn a date-only record into noon.
function documentTime(request) {
  if (request.documentTime !== undefined) {
    const m = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)?$/i.exec(String(request.documentTime).trim());
    if (!m || +m[2] > 59 || +m[1] > (m[3] ? 12 : 23) || (m[3] && +m[1] < 1)) return '';
    const hour = m[3] ? +m[1] % 12 + (/p/i.test(m[3]) ? 12 : 0) : +m[1];
    return `${hour % 12 || 12}:${m[2]} ${hour < 12 ? 'AM' : 'PM'}`;
  }
  const d = new Date(request.completionAt);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('en-US', {timeZone:'Pacific/Honolulu', hour:'numeric', minute:'2-digit'});
}
function plusDays(value, days) {
  const [year, month, day] = isoParts(value);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}
function numericDate(value) {
  const [year, month, day] = isoParts(value);
  return [String(month).padStart(2, '0'), String(day).padStart(2, '0'), String(year).padStart(4, '0')];
}

// ---- Bill to: Ledger's _bill_to_v2 ----
const LINE_BREAK = new RegExp('\\r\\n|[\\n\\r\\v\\f\\x1c-\\x1e\\x85\\u2028\\u2029]');
const wordsOf = (value) => new Set(String(value).toLowerCase().match(/[\p{L}\p{N}_]+/gu) || []);
const isSubset = (small, big) => [...small].every((word) => big.has(word));
function addressText(customer) {
  const structured = customer.billing_address;
  if (structured === undefined || structured === null) return customer.address || '';
  const region = [String(structured.region).trim(), String(structured.postal_code).trim()].filter(Boolean).join(' ');
  const locality = [String(structured.city).trim(), region].filter(Boolean).join(', ');
  return [...structured.lines.map((line) => String(line).trim()).filter(Boolean), ...(locality ? [locality] : [])].join('\n');
}
function billToLines(customer) {
  const address = addressText(customer).split(LINE_BREAK).map((line) => line.trim()).filter(Boolean);
  const said = address.filter((line) => !/\d/.test(line)).map(wordsOf);
  const top = [];
  for (const value of [customer.name, customer.company]) {
    const words = wordsOf(value);
    if (words.size && !said.some((line) => isSubset(words, line))) {
      top.push(value);
      said.push(words);
    }
  }
  return [...top, ...address, ...[customer.phone, customer.email].filter(Boolean)];
}

function officialExtras(extras) {
  const clean = {};
  for (const [key, limit] of Object.entries(EXTRA_LIMITS)) {
    const value = extras && extras[key];
    if (typeof value === 'string' && value.trim()) clean[key] = Array.from(value.trim()).slice(0, limit).join('');
  }
  const revision = extras && extras.revision;
  if (Number.isInteger(revision) && revision >= 1) clean.revision = revision;
  const payments = cleanPayments(extras && extras.payments);
  if (payments.length) clean.payments = payments;
  if (extras && extras.pay_link === true) clean.pay_link = true; // invoices: this one has an online pay link, so the footer offers it
  if (clean.pay_link && extras.pay_options) {
    const { ach, card, feeSaver } = extras.pay_options;
    if (ach === true || card === true) clean.pay_options = { ach: ach === true, card: card === true, feeSaver: feeSaver === true };
  }
  if (extras && extras.review === true) clean.review = true;   // the shop-wide Review QR switch is on (POS/shop-settings.js)
  if (extras && extras.warranty === true) clean.warranty = true;   // receipts: a serial was typed, so a shop copy with the warranty form prints
  if (extras && extras.signature === true) clean.signature = true; // receipts and quotes: the Signature toggle (Received by / Print / Sign)
  return clean;
}

// Ledger's wording exactly as Ledger validates it, or null when a copy is missing or not whole.
function strictSettings(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};
  for (const key of TEXT_FIELDS) {
    if (typeof value[key] !== 'string') return null;
    const one = (text) => text.split(/\s+/).filter(Boolean).join(' ');
    // The how-to-pay address keeps its line breaks (company / street / city); every other wording is one line.
    out[key] = key === 'invoice_footer_2' ? value[key].split('\n').map(one).filter(Boolean).join('\n') : one(value[key]);
  }
  if (!out.shop_name || !Number.isInteger(value.quote_valid_days) || value.quote_valid_days < 1 || value.quote_valid_days > 365
      || !['counter', 'clean'].includes(value.style)) return null;
  out.quote_valid_days = value.quote_valid_days;
  out.style = value.style;
  return out;
}

// What to print with: Ledger's wording, or the built-in defaults when there is no whole copy.
function cleanSettings(value) {
  return strictSettings(value) || { ...DEFAULT_SETTINGS };
}

// A phone as the register shows it on the warranty form: 7 digits get area code 808, 10 digits are grouped; anything else as typed.
function warrantyPhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 7) return `(808) ${digits.slice(0, 3)}-${digits.slice(3)}`;
  if (digits.length === 10) return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
  return String(raw || '').trim();
}

// The copies a document prints, in order: an invoice is customer then merchant; a receipt with a typed serial is customer then
// shop (the shop copy carries the warranty form); everything else is one page (copy undefined).
function copiesFor(kind, extras) {
  if (kind === 'invoice') return ['customer', 'merchant'];
  if (kind === 'receipt' && extras && extras.warranty === true) return ['customer', 'shop'];
  return [undefined];
}

// The warranty registration form for the shop copy: typed values print as text, an empty one keeps a handwriting line.
function warrantyForm(customer, fill) {
  const field = (value, cls = '') => (value ? fill('counter.wf.val', { text: escape(value), cls }) : fill('counter.wf.fill', { cls }));
  const a = customer.billing_address;
  const address = a ? [...a.lines.map((line) => String(line).trim()).filter(Boolean)].join(', ') : String(customer.address || '').trim();
  const at = (key) => (a ? String(a[key] || '').trim() : '');
  const phone = warrantyPhone(customer.phone);
  return fill('counter.warranty', {
    name: field([customer.name, customer.company].map((x) => String(x || '').trim()).filter(Boolean).join(' / ')),
    address: field(address), town: field(at('city')), state: field(at('region'), ' wf-state'), zip: field(at('postal_code'), ' wf-zip'),
    phone: field(phone), email: field(String(customer.email || '').trim()),
  });
}

// copy: absent prints as before (Ledger parity); 'customer' keeps only the PO line, 'merchant' keeps the whole signature box; a receipt's 'shop' copy carries the warranty form.
// Each copy is labeled when the template has the counter.copy piece (an older cached template simply has no label).
// Register numbers are permanent. Limit the scan rule to the shop's counter
// range. Longer Q-prefixed Honda parts and all-numeric products stay item scans.
// Web numbers (place 9) can be reassigned after printing if two browsers clash.
function registerNumber(value) {
  if (typeof value !== 'string') return false;
  const match = /^[RQL][1-5]([1-9]\d{3,6})$/i.exec(value);
  return !!match && Number(match[1]) > 1000;
}
function documentCode(id, number) {
  if (typeof id !== 'string' || !id) return '';
  if (registerNumber(number) && !id.startsWith('qbo:')) return number.toUpperCase();
  // Legacy paper, web sales, imports and older numeric numbers use the
  // transaction key. The old Code 128 strips still point to the same record.
  const m = /^TX-(\d{4})-(\d{4})-(\d{2})(?:-([1-9]))?(-\d+)?$/.exec(id);
  if (m) return '~D' + Number(m[1]+m[2]+m[3]+(m[4] || '0')).toString(36).toUpperCase().padStart(7,'0') + (m[5] || '');
  if (/^qbo:\d+$/.test(id)) return '~Q' + id.slice(4);
  return /^[A-Za-z0-9_:.-]{1,80}$/.test(id) ? '~X' + id.toUpperCase() : '';
}
function isDocumentScan(value) {
  return registerNumber(value) || (typeof value === 'string' && /^~[DQX]/i.test(value));
}
function validDocumentScan(value) {
  return registerNumber(value) || (typeof value === 'string' && /^~(?:D[A-Z0-9]{7,8}(?:-\d{1,8})?|Q\d{1,20}|X[A-Z0-9_:.-]{1,80})$/i.test(value));
}
function matchesDocument(code, record) {
  if (registerNumber(code)) return String(record.number || '').trim().toUpperCase() === code.toUpperCase();
  return documentCode(record.txnId) === code;
}

// Shared with the register's battery-set choices. Select the smallest QR
// version that fits. Error correction H fits ordinary six-character numbers.
function qrRows(text, version = -1, correction = 0) {
  const qr = new QRCode(version, correction);
  qr.addData(text);
  qr.make();
  return qr.modules.map(row => row.map(Number).join(''));
}
function documentStrip(id, number, preview = false) {
  const code = documentCode(id, number);
  if (!code && !preview) return '';
  // A draft has no lookup target. Draw a size sample without the three
  // finder centers. It cannot resolve to a real sale, even on old registers.
  const rows = qrRows(code || '~D-PREV', -1, (!code || code.length <= 7) ? 2 : 0);
  const size = rows.length;
  let path = '';
  rows.forEach((row, y) => {
    for (let x = 0; x < size; x++) {
      if (row[x] !== '1') continue;
      if (!code && ((y >= 2 && y < 5 && (x >= 2 && x < 5 || x >= size-5 && x < size-2))
        || (x >= 2 && x < 5 && y >= size-5 && y < size-2))) continue;
      path += `M${x} ${y}h1v1h-1Z`;
    }
  });
  return `<span class="paper-slot"><svg class="document-strip" aria-label="${code ? 'History QR' : 'Preview QR sample'}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><path fill="#000" d="${path}"/></svg></span>`;
}

// Position from the actual paginated Total, not the item count. Subtract half
// a line before rounding so a Total flush with an edge stays on its own page.
// No in-flow height, including on the last possible line. Keep clear of the
// signature, warranty form and review block by moving alongside Total if needed.
const documentStripCss = `
  :is(.wrap,.sheet):has(.document-strip){position:relative;anchor-scope:--sale-total,--sale-end;
    --paper-height:calc(11in - 3cm);--paper-edge:0px;--paper-left:0px}
  .sheet:has(.document-strip){--paper-height:10.1in}
  .paper-slot{position:absolute;left:0;bottom:0;width:0;height:27px;pointer-events:none;container:paper-slot / size}
  /* Chromium rounds the SVG clip to whole CSS pixels on paper. At a fractional
     page offset this can crop a finder edge. Let the vector reach its true bounds. */
  .document-strip{display:block;position:absolute;left:0;bottom:0;width:.28in;height:.28in;overflow:visible}
  :is(.totals-row,.bottom-bar,.after):has(.document-strip){position:relative}
  .totals-row:has(>.pay) .document-strip{left:2.25in}
  /* The register shows one scrolling sheet. Match its left gutter and
     keep the mark at the foot, including when the sale is only one line. */
  @media screen{
    :is(.wrap,.sheet):has(.document-strip){min-height:min(100vh,11in);padding-bottom:64px}
    :is(.totals-row,.bottom-bar,.after):has(.document-strip){position:static}
    .paper-slot{left:1.5cm;bottom:24px}
    .sheet .paper-slot{left:.5in}
    .totals-row:has(>.pay) .document-strip{left:0}
  }
  @media screen and (max-width:700px){
    :is(.wrap,.sheet) .paper-slot{left:18px}
  }
  @media print{
    @supports (top:anchor(--sale-total bottom)) and (top:round(up,1px,1px)){
      :is(.totals-row,.bottom-bar,.after):has(.document-strip){position:static}
      :is(.wrap,.sheet):has(.document-strip) :is(.summary,.totals)>.total{anchor-name:--sale-total}
      :is(.wrap,.sheet):has(.document-strip)>:last-child{anchor-name:--sale-end}
      .paper-slot{
        /* bottom measures from the end of the sheet. Convert the anchors
           to distances from its start before finding the Letter page edge. */
        --line:calc(100% - anchor(--sale-total bottom));
        --foot:calc(round(up,var(--line) - 12px,var(--paper-height)) - var(--paper-edge) - 4px);
        --end:calc(100% - anchor(--sale-end bottom,anchor(--sale-total bottom)));
        --space:calc(var(--foot) - var(--end) - 33px);
        top:calc(anchor(--sale-total bottom) - 27px);height:auto;left:var(--paper-left);
        bottom:calc(100% - max(var(--line),min(var(--foot),var(--space)*10000)))
      }
      /* Only an inline invoice needs to clear payment instructions on the left. */
      @container paper-slot (height > 28px){
        .totals-row:has(>.pay) .document-strip{left:0}
      }
    }
  }
`;

function renderOfficialHtml(template, facts, extras, settings, copy) {
  const pieces = template instanceof Map ? template : parseTemplate(template);
  const piece = (name) => {
    if (!pieces.has(name)) throw new DocumentRenderError(`Template piece ${name} is missing`);
    return pieces.get(name);
  };
  const fill = (name, values = {}) => piece(name).replace(SLOT, (_all, slot) => {
    if (values[slot] === undefined) throw new DocumentRenderError(`Template slot ${slot} has no value`);
    return values[slot];
  });
  // Received by (Trevor, 2026-11-13): the typed name fills the signature's Print line. The '.received' pieces carry the slot; an older
  // cached template lacks them and prints the blank line as before (the old pieces never gain a slot, so an older renderer still fills them).
  const sigPiece = (name, values = {}) => (pieces.has(`${name}.received`)
    ? fill(`${name}.received`, { ...values, received: escape(extra.received_by || '') }) : fill(name, values));
  const cfg = cleanSettings(settings);
  const extra = officialExtras(extras);
  const { issued, totals, customer } = facts;
  const kind = issued.document_type;
  if (!Object.hasOwn(TITLES, kind)) throw new DocumentRenderError('Unknown document type');
  const title = TITLES[kind];
  const number = issued.document_number;
  const day = issued.document_date;
  const style = cfg.style;
  const bill = extra.bill_to !== undefined
    ? extra.bill_to.split(LINE_BREAK).map((line) => line.trim()).filter(Boolean)
    : billToLines(customer);
  const terms = extra.terms || cfg.default_terms;
  const validUntil = longDate(extra.valid_until || plusDays(day, cfg.quote_valid_days));
  // A blank note (the register saves an empty one as "(note)") stays in the sale but never prints (Trevor, report 9b53cfcc).
  const printable = facts.lines.filter((line) => line.kind !== 'note' || (String(line.description).trim() && String(line.description).trim() !== '(note)'));
  const items = printable.filter((line) => line.kind !== 'note');
  const multi = items.some((line) => !isOne(dec(line.quantity)) || !isZero(dec(line.discount_amount)));
  const rows = [];
  for (const line of printable) {
    if (line.kind === 'note') {   // notes print where they sit in the sale (Trevor, D16)
      // A top-added note stands alone (centered, its own ruled row; Trevor, 2026-12-10); an attached one keeps the hook under its item. A template
      // cached before the .free pieces existed has none, so a standing-alone note falls back to the hook piece rather than print blank.
      const noteName = line.free && pieces.has(`${style}.row.free`) ? `${style}.row.free` : `${style}.row.note`;
      rows.push(fill(noteName, { text: escape(line.description) }));
      continue;
    }
    const serials = line.serials.length ? escape(line.serials.join(', ').toUpperCase()) : '';
    const off = !isZero(dec(line.discount_amount));
    if (style === 'clean') {
      rows.push(fill('clean.row', {
        part: escape(line.part_number), description: escape(line.description),
        serials: serials ? fill('clean.serial', { serials }) : '', qty: escape(line.quantity),
        unit: escape(money(line.unit_amount)),
        disc: off ? fill('clean.disc', { was: escape(money(line.original_unit_amount)), save: escape(money(line.discount_amount)) }) : '',
        amount: escape(money(line.line_total)),
      }));
      continue;
    }
    let each = '';
    if (off) each = fill('counter.orig', { was: escape(money(line.original_unit_amount)), unit: escape(money(line.unit_amount)) });
    else if (multi && !isOne(dec(line.quantity))) each = escape(money(line.unit_amount));
    const saved = off ? fill('counter.off', { amount: escape(money(mul(dec(line.discount_amount), dec(line.quantity)))) }) : '';
    let shown = line.description;   // the brand prints above the part number, so it is not repeated in front of the description
    if (line.make && shown.toLowerCase().startsWith(`${line.make.toLowerCase()} `)) shown = shown.slice(line.make.length + 1).trimStart();
    const part = line.make ? fill('counter.part.make', { make: escape(line.make), part: escape(line.part_number) }) : escape(line.part_number);
    rows.push(fill('counter.row', {
      part, description: escape(shown) + (serials ? fill('counter.serial', { serials }) : ''), each, qty: escape(line.quantity), saved,
      amount: escape(money(line.line_total)),
    }));
  }
  const total = dec(totals.total);
  const afterTax = totals.discount_after_tax === undefined ? null : dec(totals.discount_after_tax);   // an order discount taken off after tax (not a line)
  if (afterTax && !isZero(afterTax)) {
    const parts = add(add(add(dec(totals.subtotal), dec(totals.card_fee)), dec(totals.rounding)), dec(totals.tax));
    const [left, right] = align(sub(parts, afterTax), total);
    if (left !== right) {
      throw new DocumentRenderError('Totals do not add up');   // subtotal + card fee + rounding + tax - discount must be the total
    }
  }
  const sums = [['Subtotal', totals.subtotal, '']];
  // Rounding stays in the arithmetic above and never gets a customer-facing row.
  if (!isZero(dec(totals.card_fee))) sums.push(['Card fee', totals.card_fee, '']);
  sums.push([isZero(dec(totals.tax)) ? 'Tax' : TAX_LABEL, totals.tax, '']);
  if (afterTax && !isZero(afterTax)) {
    sums.push([totals.discount_after_tax_percent ? `Discount (${totals.discount_after_tax_percent}%)` : 'Discount', afterTax, '', `-${money(afterTax)}`]);
  }
  // Payment history (invoices and quotes): the full Total, one plain row per payment (oldest first, MM/DD), then what is still due.
  // It replaces the older "Deposit paid" / "Amount paid + Balance due" ending, which stay for requests without it.
  const history = (kind === 'invoice' || kind === 'quote') && extra.payments ? extra.payments : null;
  // A quote's deposit prints as its own line before the total, and the total is what is left to pay (Trevor, Nov 5).
  const deposit = !history && kind === 'quote' && extra.deposit !== undefined ? dec(extra.deposit) : null;
  if (history) {
    sums.push(['Total', totals.total, '.total']);
    let left = total;
    for (const p of history) {
      const [, mm, dd] = /^\d{4}-(\d{2})-(\d{2})/.exec(p.date);
      const paid = dec(p.amount);   // a store-credit move off the sale keeps its sign (negative amount prints as a plus)
      sums.push([`${mm}/${dd}`, paid, '', paid.n < 0n ? money({ n: -paid.n, scale: paid.scale }) : `-${money(paid)}`]);
      left = sub(left, paid);
    }
    sums.push(['Remaining due', maxZero(left), '.due']);
  } else if (deposit && !isZero(deposit)) sums.push(['Deposit paid', deposit, '', `-${money(deposit)}`], ['Total', maxZero(sub(total, deposit)), '.total']);
  else sums.push(['Total', totals.total, '.total']);
  if (kind === 'invoice' && !history) {
    const paid = dec(extra.paid === undefined ? '0.00' : extra.paid);
    if (style === 'clean' || !isZero(paid)) sums.push(['Amount paid', paid, ''], ['Balance due', maxZero(sub(total, paid)), '.due']);
  }
  const sumsHtml = sums.map(([label, value, level, text]) => fill(`${style}.sum${level}`, { label: escape(label), amount: escape(text || money(value)) })).join('');
  const revised = (extra.revision === undefined ? 1 : extra.revision) >= 2 && extra.revised_on
    ? fill('revised', { date: escape(longDate(extra.revised_on)) }) : '';
  const words = (text) => text.split('{terms}').join(terms).split('{valid_until}').join(validUntil).split('{valid_days}').join(String(cfg.quote_valid_days));
  // Quotes print no fine print (Trevor, Oct 31); quote_footer stays a setting so saved wording still loads.
  const footerKeys = { invoice: ['invoice_footer_1', 'invoice_footer_2'], quote: [], receipt: ['receipt_footer'] }[kind];
  const footers = footerKeys.map((key) => words(key === 'invoice_footer_1' && extra.pay_link ? payLinkFooter(extra.pay_options) : cfg[key])).filter(Boolean);
  const contact = [cfg.phone, cfg.email].filter(Boolean).join(' · ');
  const strip = documentStrip(issued.transaction_id, number, issued.preview);
  const page = {
    title: escape(title), number: escape(number), shop_name: escape(cfg.shop_name), css: piece(`${style}.css`) + (strip ? documentStripCss : ''), revised,
    rows: rows.join(''), sums: sumsHtml + strip,
  };
  const lines = (values) => values.map((text) => fill('line', { text: escape(text) })).join('');
  const paragraphs = (values) => values.map((text) => fill('p', { text: escape(text).replace(/\n/g, '<br>') })).join('');
  if (style === 'clean') {
    const factRows = [['Date', longDate(day)]];
    if (kind === 'invoice') {
      if (issued.due_date) factRows.push(['Due date', longDate(issued.due_date)]);
      factRows.push(['Terms', terms]);
    } else if (kind === 'quote') factRows.push(['Valid until', validUntil]);
    for (const [label, key] of [['PO / Job', 'po'], ['Ordered by', 'ordered_by']]) {
      if (extra[key] !== undefined) factRows.push([label, extra[key]]);
    }
    const questions = [contact ? `Questions? ${contact}.` : '', cfg.closing].filter(Boolean).join(' ');
    return fill('clean.page', {
      ...page,
      shop_lines: [cfg.address_1, cfg.address_2, contact].filter(Boolean).map((text) => fill('clean.shop_line', { text: escape(text) })).join(''),
      bill: bill.map(escape).join(piece('sep.br')),
      facts: factRows.map(([label, value]) => fill('clean.fact', { label: escape(label), value: escape(value) })).join(''),
      message: facts.message ? fill('clean.message', { text: escape(facts.message) }) : piece('clean.message.none'),
      pay: paragraphs([...footers, ...(questions ? [questions] : [])]),
    });
  }
  // Counter style. Bill to: the company (or the person) and the address. The middle column is always the contact: the person's
  // name (again, when the customer is only a person), phone and email.
  const contactName = extra.ordered_by || customer.name;
  const billLines = extra.bill_to !== undefined ? bill
    : billToLines({ ...customer, phone: '', email: '', ...(wordsOf(customer.company).size ? { name: '' } : {}) });
  // Ordered by shows at most one name, phone, email and PO #: the first of several. Print-only; the saved customer is untouched.
  const firstOf = (value, splitter) => String(value || '').split(splitter).map((part) => part.trim()).find(Boolean) || '';
  const contactLines = [firstOf(contactName, /[;\n]/), firstOf(customer.phone, /[,;\/\n]|\s+or\s+/i), firstOf(customer.email, /[,;\s]+/)].filter(Boolean);
  // The PO # leads the Ordered by block, bold like the Bill to name. Every document type (Trevor, 2026-12-06).
  const poLine = firstOf(extra.po, /[,;\n]/) ? `<div class="bill-name">PO # ${escape(firstOf(extra.po, /[,;\n]/))}</div>` : '';
  const box = [];
  if (kind === 'invoice') {
    if (issued.due_date) {
      const [mm, dd, yy] = numericDate(issued.due_date);
      box.push(['Due date', `${mm}/${dd}/${yy}`]);
    }
    box.push(['Terms', terms]);
  } else if (kind === 'quote') {
    const [mm, dd, yy] = numericDate(extra.valid_until || plusDays(day, cfg.quote_valid_days));
    if (extra.valid_until === undefined) box.push(['Valid for', `${cfg.quote_valid_days} days`]);
    box.push(['Expires', `${mm}/${dd}/${yy}`]);
  }
  const address = [cfg.address_1, cfg.address_2].filter(Boolean).map(escape).join(piece('sep.dot'));
  const contactHtml = escape(contact).split(' · ').join(piece('sep.dot'));
  const infoBlocks = (billLines.length ? fill('counter.bill', { name: escape(billLines[0]), rest: lines(billLines.slice(1)) }) : '')
    + (contactLines.length || poLine ? fill('counter.ordered', { label: kind === 'quote' ? 'Requested by' : 'Ordered by', lines: poLine + lines(contactLines) }) : '')
    + fill('counter.box', { rows: box.map(([label, value]) => fill('counter.boxrow', { label: escape(label), value: escape(value) })).join('') });
  return fill('counter.page', {
    ...page,
    contact: address + (address && contact ? piece('sep.br') : '') + contactHtml,
    logo: piece('logo'), date: escape([longDate(day), issued.document_time].filter(Boolean).join(' · ')),
    numbered: fill('counter.no', { number: escape(number) }),
    info: kind === 'receipt' ? '' : fill('counter.info', { content: infoBlocks }),
    ea: multi ? piece('counter.ea') : '',
    note: facts.message ? fill('counter.note', { text: escape(facts.message) }) : '',
    closing: escape(cfg.closing),
    after: bill.length && kind === 'receipt' && copy !== 'shop' ? fill('counter.cust', { lines: lines(bill) }) : '',
    pay: footers.length ? fill('counter.pay', { paragraphs: paragraphs(footers) }) : '',
    // The review request (text + Google review QR, Trevor 2026-11-05): receipts and invoices, the customer's copy only (an invoice's
    // copy 'customer'; a receipt has one copy). Never quotes or the merchant copy. An older cached template has no piece: none prints.
    sig: (extra.review && pieces.has('counter.review') && (kind === 'receipt' ? copy !== 'merchant' && copy !== 'shop' : kind === 'invoice' && copy === 'customer')
      ? piece('counter.review') : '')
      + (kind === 'invoice' && copy !== 'customer' ? sigPiece('counter.sig', { po: escape(firstOf(extra.po, /[,;\n]/)) }) : '')
      // Received by / Print / Sign (Signature toggle): receipts and quotes; on a two-copy receipt it goes on the shop copy. A template
      // without the piece throws, so a requested signature is never silently left off.
      + (extra.signature && (kind === 'quote' || (kind === 'receipt' && (extra.warranty ? copy === 'shop' : true))) ? sigPiece('counter.sign') : '')
      + (copy && pieces.has('counter.copy') ? fill('counter.copy', { label: { customer: 'Customer copy', shop: 'Shop copy' }[copy] || 'Merchant copy' }) : '')
      // The warranty form: the receipt's shop copy, pinned to the bottom of the page by the piece's own CSS. A cached older template
      // lacks the piece and throws, so POS prints its own page (with its warranty form) instead.
      + (kind === 'receipt' && extra.warranty && copy === 'shop' ? warrantyForm(customer, fill) : ''),
  });
}

  /* QRCode for JavaScript. Copyright (c) 2009 Kazuhiko Arase.
   * http://www.d-project.com/  QR Code is a registered trademark of DENSO WAVE INCORPORATED.
   * Bundled locally with esbuild --bundle --minify --global-name=QRCode
   * from qrcode-terminal/vendor/QRCode/index.js. MIT license:
   *
   * Permission is hereby granted, free of charge, to any person obtaining a copy
   * of this software and associated documentation files (the "Software"), to deal
   * in the Software without restriction, including without limitation the rights
   * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
   * copies of the Software, and to permit persons to whom the Software is
   * furnished to do so, subject to the following conditions:
   *
   * The above copyright notice and this permission notice shall be included in all
   * copies or substantial portions of the Software.
   *
   * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
   * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
   * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
   * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
   * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
   * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
   * SOFTWARE. */
var QRCode=(()=>{var E=(t,e)=>()=>{try{return e||t((e={exports:{}}).exports,e),e.exports}catch(n){throw e=0,n}};var k=E((g1,S)=>{S.exports={MODE_NUMBER:1,MODE_ALPHA_NUM:2,MODE_8BIT_BYTE:4,MODE_KANJI:8}});var U=E((v1,K)=>{var o1=k();function G(t){this.mode=o1.MODE_8BIT_BYTE,this.data=t}G.prototype={getLength:function(){return this.data.length},write:function(t){for(var e=0;e<this.data.length;e++)t.put(this.data.charCodeAt(e),8)}};K.exports=G});var I=E((E1,X)=>{var v={glog:function(t){if(t<1)throw new Error("glog("+t+")");return v.LOG_TABLE[t]},gexp:function(t){for(;t<0;)t+=255;for(;t>=256;)t-=255;return v.EXP_TABLE[t]},EXP_TABLE:new Array(256),LOG_TABLE:new Array(256)};for(h=0;h<8;h++)v.EXP_TABLE[h]=1<<h;var h;for(h=8;h<256;h++)v.EXP_TABLE[h]=v.EXP_TABLE[h-4]^v.EXP_TABLE[h-5]^v.EXP_TABLE[h-6]^v.EXP_TABLE[h-8];var h;for(h=0;h<255;h++)v.LOG_TABLE[v.EXP_TABLE[h]]=h;var h;X.exports=v});var b=E((m1,Y)=>{var A=I();function c(t,e){if(t.length===void 0)throw new Error(t.length+"/"+e);for(var n=0;n<t.length&&t[n]===0;)n++;this.num=new Array(t.length-n+e);for(var r=0;r<t.length-n;r++)this.num[r]=t[r+n]}c.prototype={get:function(t){return this.num[t]},getLength:function(){return this.num.length},multiply:function(t){for(var e=new Array(this.getLength()+t.getLength()-1),n=0;n<this.getLength();n++)for(var r=0;r<t.getLength();r++)e[n+r]^=A.gexp(A.glog(this.get(n))+A.glog(t.get(r)));return new c(e,0)},mod:function(t){if(this.getLength()-t.getLength()<0)return this;for(var e=A.glog(this.get(0))-A.glog(t.get(0)),n=new Array(this.getLength()),r=0;r<this.getLength();r++)n[r]=this.get(r);for(var i=0;i<t.getLength();i++)n[i]^=A.gexp(A.glog(t.get(i))+e);return new c(n,0).mod(t)}};Y.exports=c});var x=E((T1,J)=>{J.exports={PATTERN000:0,PATTERN001:1,PATTERN010:2,PATTERN011:3,PATTERN100:4,PATTERN101:5,PATTERN110:6,PATTERN111:7}});var W=E((d1,V)=>{var g=k(),F=b(),s1=I(),d=x(),f={PATTERN_POSITION_TABLE:[[],[6,18],[6,22],[6,26],[6,30],[6,34],[6,22,38],[6,24,42],[6,26,46],[6,28,50],[6,30,54],[6,32,58],[6,34,62],[6,26,46,66],[6,26,48,70],[6,26,50,74],[6,30,54,78],[6,30,56,82],[6,30,58,86],[6,34,62,90],[6,28,50,72,94],[6,26,50,74,98],[6,30,54,78,102],[6,28,54,80,106],[6,32,58,84,110],[6,30,58,86,114],[6,34,62,90,118],[6,26,50,74,98,122],[6,30,54,78,102,126],[6,26,52,78,104,130],[6,30,56,82,108,134],[6,34,60,86,112,138],[6,30,58,86,114,142],[6,34,62,90,118,146],[6,30,54,78,102,126,150],[6,24,50,76,102,128,154],[6,28,54,80,106,132,158],[6,32,58,84,110,136,162],[6,26,54,82,110,138,166],[6,30,58,86,114,142,170]],G15:1335,G18:7973,G15_MASK:21522,getBCHTypeInfo:function(t){for(var e=t<<10;f.getBCHDigit(e)-f.getBCHDigit(f.G15)>=0;)e^=f.G15<<f.getBCHDigit(e)-f.getBCHDigit(f.G15);return(t<<10|e)^f.G15_MASK},getBCHTypeNumber:function(t){for(var e=t<<12;f.getBCHDigit(e)-f.getBCHDigit(f.G18)>=0;)e^=f.G18<<f.getBCHDigit(e)-f.getBCHDigit(f.G18);return t<<12|e},getBCHDigit:function(t){for(var e=0;t!==0;)e++,t>>>=1;return e},getPatternPosition:function(t){return f.PATTERN_POSITION_TABLE[t-1]},getMask:function(t,e,n){switch(t){case d.PATTERN000:return(e+n)%2===0;case d.PATTERN001:return e%2===0;case d.PATTERN010:return n%3===0;case d.PATTERN011:return(e+n)%3===0;case d.PATTERN100:return(Math.floor(e/2)+Math.floor(n/3))%2===0;case d.PATTERN101:return e*n%2+e*n%3===0;case d.PATTERN110:return(e*n%2+e*n%3)%2===0;case d.PATTERN111:return(e*n%3+(e+n)%2)%2===0;default:throw new Error("bad maskPattern:"+t)}},getErrorCorrectPolynomial:function(t){for(var e=new F([1],0),n=0;n<t;n++)e=e.multiply(new F([1,s1.gexp(n)],0));return e},getLengthInBits:function(t,e){if(1<=e&&e<10)switch(t){case g.MODE_NUMBER:return 10;case g.MODE_ALPHA_NUM:return 9;case g.MODE_8BIT_BYTE:return 8;case g.MODE_KANJI:return 8;default:throw new Error("mode:"+t)}else if(e<27)switch(t){case g.MODE_NUMBER:return 12;case g.MODE_ALPHA_NUM:return 11;case g.MODE_8BIT_BYTE:return 16;case g.MODE_KANJI:return 10;default:throw new Error("mode:"+t)}else if(e<41)switch(t){case g.MODE_NUMBER:return 14;case g.MODE_ALPHA_NUM:return 13;case g.MODE_8BIT_BYTE:return 16;case g.MODE_KANJI:return 12;default:throw new Error("mode:"+t)}else throw new Error("type:"+e)},getLostPoint:function(t){var e=t.getModuleCount(),n=0,r=0,i=0;for(r=0;r<e;r++)for(i=0;i<e;i++){for(var a=0,o=t.isDark(r,i),s=-1;s<=1;s++)if(!(r+s<0||e<=r+s))for(var u=-1;u<=1;u++)i+u<0||e<=i+u||s===0&&u===0||o===t.isDark(r+s,i+u)&&a++;a>5&&(n+=3+a-5)}for(r=0;r<e-1;r++)for(i=0;i<e-1;i++){var l=0;t.isDark(r,i)&&l++,t.isDark(r+1,i)&&l++,t.isDark(r,i+1)&&l++,t.isDark(r+1,i+1)&&l++,(l===0||l===4)&&(n+=3)}for(r=0;r<e;r++)for(i=0;i<e-6;i++)t.isDark(r,i)&&!t.isDark(r,i+1)&&t.isDark(r,i+2)&&t.isDark(r,i+3)&&t.isDark(r,i+4)&&!t.isDark(r,i+5)&&t.isDark(r,i+6)&&(n+=40);for(i=0;i<e;i++)for(r=0;r<e-6;r++)t.isDark(r,i)&&!t.isDark(r+1,i)&&t.isDark(r+2,i)&&t.isDark(r+3,i)&&t.isDark(r+4,i)&&!t.isDark(r+5,i)&&t.isDark(r+6,i)&&(n+=40);var L=0;for(i=0;i<e;i++)for(r=0;r<e;r++)t.isDark(r,i)&&L++;var P=Math.abs(100*L/e/e-50)/5;return n+=P*10,n}};V.exports=f});var $=E((B1,Z)=>{Z.exports={L:1,M:0,Q:3,H:2}});var q=E((L1,z)=>{var w=$();function m(t,e){this.totalCount=t,this.dataCount=e}m.RS_BLOCK_TABLE=[[1,26,19],[1,26,16],[1,26,13],[1,26,9],[1,44,34],[1,44,28],[1,44,22],[1,44,16],[1,70,55],[1,70,44],[2,35,17],[2,35,13],[1,100,80],[2,50,32],[2,50,24],[4,25,9],[1,134,108],[2,67,43],[2,33,15,2,34,16],[2,33,11,2,34,12],[2,86,68],[4,43,27],[4,43,19],[4,43,15],[2,98,78],[4,49,31],[2,32,14,4,33,15],[4,39,13,1,40,14],[2,121,97],[2,60,38,2,61,39],[4,40,18,2,41,19],[4,40,14,2,41,15],[2,146,116],[3,58,36,2,59,37],[4,36,16,4,37,17],[4,36,12,4,37,13],[2,86,68,2,87,69],[4,69,43,1,70,44],[6,43,19,2,44,20],[6,43,15,2,44,16],[4,101,81],[1,80,50,4,81,51],[4,50,22,4,51,23],[3,36,12,8,37,13],[2,116,92,2,117,93],[6,58,36,2,59,37],[4,46,20,6,47,21],[7,42,14,4,43,15],[4,133,107],[8,59,37,1,60,38],[8,44,20,4,45,21],[12,33,11,4,34,12],[3,145,115,1,146,116],[4,64,40,5,65,41],[11,36,16,5,37,17],[11,36,12,5,37,13],[5,109,87,1,110,88],[5,65,41,5,66,42],[5,54,24,7,55,25],[11,36,12],[5,122,98,1,123,99],[7,73,45,3,74,46],[15,43,19,2,44,20],[3,45,15,13,46,16],[1,135,107,5,136,108],[10,74,46,1,75,47],[1,50,22,15,51,23],[2,42,14,17,43,15],[5,150,120,1,151,121],[9,69,43,4,70,44],[17,50,22,1,51,23],[2,42,14,19,43,15],[3,141,113,4,142,114],[3,70,44,11,71,45],[17,47,21,4,48,22],[9,39,13,16,40,14],[3,135,107,5,136,108],[3,67,41,13,68,42],[15,54,24,5,55,25],[15,43,15,10,44,16],[4,144,116,4,145,117],[17,68,42],[17,50,22,6,51,23],[19,46,16,6,47,17],[2,139,111,7,140,112],[17,74,46],[7,54,24,16,55,25],[34,37,13],[4,151,121,5,152,122],[4,75,47,14,76,48],[11,54,24,14,55,25],[16,45,15,14,46,16],[6,147,117,4,148,118],[6,73,45,14,74,46],[11,54,24,16,55,25],[30,46,16,2,47,17],[8,132,106,4,133,107],[8,75,47,13,76,48],[7,54,24,22,55,25],[22,45,15,13,46,16],[10,142,114,2,143,115],[19,74,46,4,75,47],[28,50,22,6,51,23],[33,46,16,4,47,17],[8,152,122,4,153,123],[22,73,45,3,74,46],[8,53,23,26,54,24],[12,45,15,28,46,16],[3,147,117,10,148,118],[3,73,45,23,74,46],[4,54,24,31,55,25],[11,45,15,31,46,16],[7,146,116,7,147,117],[21,73,45,7,74,46],[1,53,23,37,54,24],[19,45,15,26,46,16],[5,145,115,10,146,116],[19,75,47,10,76,48],[15,54,24,25,55,25],[23,45,15,25,46,16],[13,145,115,3,146,116],[2,74,46,29,75,47],[42,54,24,1,55,25],[23,45,15,28,46,16],[17,145,115],[10,74,46,23,75,47],[10,54,24,35,55,25],[19,45,15,35,46,16],[17,145,115,1,146,116],[14,74,46,21,75,47],[29,54,24,19,55,25],[11,45,15,46,46,16],[13,145,115,6,146,116],[14,74,46,23,75,47],[44,54,24,7,55,25],[59,46,16,1,47,17],[12,151,121,7,152,122],[12,75,47,26,76,48],[39,54,24,14,55,25],[22,45,15,41,46,16],[6,151,121,14,152,122],[6,75,47,34,76,48],[46,54,24,10,55,25],[2,45,15,64,46,16],[17,152,122,4,153,123],[29,74,46,14,75,47],[49,54,24,10,55,25],[24,45,15,46,46,16],[4,152,122,18,153,123],[13,74,46,32,75,47],[48,54,24,14,55,25],[42,45,15,32,46,16],[20,147,117,4,148,118],[40,75,47,7,76,48],[43,54,24,22,55,25],[10,45,15,67,46,16],[19,148,118,6,149,119],[18,75,47,31,76,48],[34,54,24,34,55,25],[20,45,15,61,46,16]];m.getRSBlocks=function(t,e){var n=m.getRsBlockTable(t,e);if(n===void 0)throw new Error("bad rs block @ typeNumber:"+t+"/errorCorrectLevel:"+e);for(var r=n.length/3,i=[],a=0;a<r;a++)for(var o=n[a*3+0],s=n[a*3+1],u=n[a*3+2],l=0;l<o;l++)i.push(new m(s,u));return i};m.getRsBlockTable=function(t,e){switch(e){case w.L:return m.RS_BLOCK_TABLE[(t-1)*4+0];case w.M:return m.RS_BLOCK_TABLE[(t-1)*4+1];case w.Q:return m.RS_BLOCK_TABLE[(t-1)*4+2];case w.H:return m.RS_BLOCK_TABLE[(t-1)*4+3];default:return}};z.exports=m});var e1=E((A1,t1)=>{function j(){this.buffer=[],this.length=0}j.prototype={get:function(t){var e=Math.floor(t/8);return(this.buffer[e]>>>7-t%8&1)==1},put:function(t,e){for(var n=0;n<e;n++)this.putBit((t>>>e-n-1&1)==1)},getLengthInBits:function(){return this.length},putBit:function(t){var e=Math.floor(this.length/8);this.buffer.length<=e&&this.buffer.push(0),t&&(this.buffer[e]|=128>>>this.length%8),this.length++}};t1.exports=j});var f1=E((P1,i1)=>{var u1=U(),B=W(),h1=b(),r1=q(),n1=e1();function T(t,e){this.typeNumber=t,this.errorCorrectLevel=e,this.modules=null,this.moduleCount=0,this.dataCache=null,this.dataList=[]}T.prototype={addData:function(t){var e=new u1(t);this.dataList.push(e),this.dataCache=null},isDark:function(t,e){if(t<0||this.moduleCount<=t||e<0||this.moduleCount<=e)throw new Error(t+","+e);return this.modules[t][e]},getModuleCount:function(){return this.moduleCount},make:function(){if(this.typeNumber<1){var t=1;for(t=1;t<40;t++){for(var e=r1.getRSBlocks(t,this.errorCorrectLevel),n=new n1,r=0,i=0;i<e.length;i++)r+=e[i].dataCount;for(var a=0;a<this.dataList.length;a++){var o=this.dataList[a];n.put(o.mode,4),n.put(o.getLength(),B.getLengthInBits(o.mode,t)),o.write(n)}if(n.getLengthInBits()<=r*8)break}this.typeNumber=t}this.makeImpl(!1,this.getBestMaskPattern())},makeImpl:function(t,e){this.moduleCount=this.typeNumber*4+17,this.modules=new Array(this.moduleCount);for(var n=0;n<this.moduleCount;n++){this.modules[n]=new Array(this.moduleCount);for(var r=0;r<this.moduleCount;r++)this.modules[n][r]=null}this.setupPositionProbePattern(0,0),this.setupPositionProbePattern(this.moduleCount-7,0),this.setupPositionProbePattern(0,this.moduleCount-7),this.setupPositionAdjustPattern(),this.setupTimingPattern(),this.setupTypeInfo(t,e),this.typeNumber>=7&&this.setupTypeNumber(t),this.dataCache===null&&(this.dataCache=T.createData(this.typeNumber,this.errorCorrectLevel,this.dataList)),this.mapData(this.dataCache,e)},setupPositionProbePattern:function(t,e){for(var n=-1;n<=7;n++)if(!(t+n<=-1||this.moduleCount<=t+n))for(var r=-1;r<=7;r++)e+r<=-1||this.moduleCount<=e+r||(0<=n&&n<=6&&(r===0||r===6)||0<=r&&r<=6&&(n===0||n===6)||2<=n&&n<=4&&2<=r&&r<=4?this.modules[t+n][e+r]=!0:this.modules[t+n][e+r]=!1)},getBestMaskPattern:function(){for(var t=0,e=0,n=0;n<8;n++){this.makeImpl(!0,n);var r=B.getLostPoint(this);(n===0||t>r)&&(t=r,e=n)}return e},createMovieClip:function(t,e,n){var r=t.createEmptyMovieClip(e,n),i=1;this.make();for(var a=0;a<this.modules.length;a++)for(var o=a*i,s=0;s<this.modules[a].length;s++){var u=s*i,l=this.modules[a][s];l&&(r.beginFill(0,100),r.moveTo(u,o),r.lineTo(u+i,o),r.lineTo(u+i,o+i),r.lineTo(u,o+i),r.endFill())}return r},setupTimingPattern:function(){for(var t=8;t<this.moduleCount-8;t++)this.modules[t][6]===null&&(this.modules[t][6]=t%2===0);for(var e=8;e<this.moduleCount-8;e++)this.modules[6][e]===null&&(this.modules[6][e]=e%2===0)},setupPositionAdjustPattern:function(){for(var t=B.getPatternPosition(this.typeNumber),e=0;e<t.length;e++)for(var n=0;n<t.length;n++){var r=t[e],i=t[n];if(this.modules[r][i]===null)for(var a=-2;a<=2;a++)for(var o=-2;o<=2;o++)Math.abs(a)===2||Math.abs(o)===2||a===0&&o===0?this.modules[r+a][i+o]=!0:this.modules[r+a][i+o]=!1}},setupTypeNumber:function(t){for(var e=B.getBCHTypeNumber(this.typeNumber),n,r=0;r<18;r++)n=!t&&(e>>r&1)===1,this.modules[Math.floor(r/3)][r%3+this.moduleCount-8-3]=n;for(var i=0;i<18;i++)n=!t&&(e>>i&1)===1,this.modules[i%3+this.moduleCount-8-3][Math.floor(i/3)]=n},setupTypeInfo:function(t,e){for(var n=this.errorCorrectLevel<<3|e,r=B.getBCHTypeInfo(n),i,a=0;a<15;a++)i=!t&&(r>>a&1)===1,a<6?this.modules[a][8]=i:a<8?this.modules[a+1][8]=i:this.modules[this.moduleCount-15+a][8]=i;for(var o=0;o<15;o++)i=!t&&(r>>o&1)===1,o<8?this.modules[8][this.moduleCount-o-1]=i:o<9?this.modules[8][15-o-1+1]=i:this.modules[8][15-o-1]=i;this.modules[this.moduleCount-8][8]=!t},mapData:function(t,e){for(var n=-1,r=this.moduleCount-1,i=7,a=0,o=this.moduleCount-1;o>0;o-=2)for(o===6&&o--;;){for(var s=0;s<2;s++)if(this.modules[r][o-s]===null){var u=!1;a<t.length&&(u=(t[a]>>>i&1)===1);var l=B.getMask(e,r,o-s);l&&(u=!u),this.modules[r][o-s]=u,i--,i===-1&&(a++,i=7)}if(r+=n,r<0||this.moduleCount<=r){r-=n,n=-n;break}}}};T.PAD0=236;T.PAD1=17;T.createData=function(t,e,n){for(var r=r1.getRSBlocks(t,e),i=new n1,a=0;a<n.length;a++){var o=n[a];i.put(o.mode,4),i.put(o.getLength(),B.getLengthInBits(o.mode,t)),o.write(i)}for(var s=0,u=0;u<r.length;u++)s+=r[u].dataCount;if(i.getLengthInBits()>s*8)throw new Error("code length overflow. ("+i.getLengthInBits()+">"+s*8+")");for(i.getLengthInBits()+4<=s*8&&i.put(0,4);i.getLengthInBits()%8!==0;)i.putBit(!1);for(;!(i.getLengthInBits()>=s*8||(i.put(T.PAD0,8),i.getLengthInBits()>=s*8));)i.put(T.PAD1,8);return T.createBytes(i,r)};T.createBytes=function(t,e){for(var n=0,r=0,i=0,a=new Array(e.length),o=new Array(e.length),s=0;s<e.length;s++){var u=e[s].dataCount,l=e[s].totalCount-u;r=Math.max(r,u),i=Math.max(i,l),a[s]=new Array(u);for(var L=0;L<a[s].length;L++)a[s][L]=255&t.buffer[L+n];n+=u;var P=B.getErrorCorrectPolynomial(l),a1=new h1(a[s],P.getLength()-1),O=a1.mod(P);o[s]=new Array(P.getLength()-1);for(var p=0;p<o[s].length;p++){var y=p+O.getLength()-o[s].length;o[s][p]=y>=0?O.get(y):0}}for(var Q=0,C=0;C<e.length;C++)Q+=e[C].totalCount;for(var N=new Array(Q),H=0,D=0;D<r;D++)for(var _=0;_<e.length;_++)D<a[_].length&&(N[H++]=a[_][D]);for(var M=0;M<i;M++)for(var R=0;R<e.length;R++)M<o[R].length&&(N[H++]=o[R][M]);return N};i1.exports=T});return f1();})();

return {
  DEFAULT_SETTINGS,
  DocumentRenderError,
  cleanPayments,
  cleanSettings,
  copiesFor,
  longDate,
  documentTime,
  parseTemplate,
  renderOfficialHtml,
  strictSettings,
  documentCode, isDocumentScan, validDocumentScan, matchesDocument, documentStrip, documentStripCss, qrRows,
};
});
