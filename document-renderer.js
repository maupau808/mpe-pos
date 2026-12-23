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
// A print identifies the saved transaction, never its current type or provisional
// display number. Pack the usual TX-MMDD-HHMM-SS[-place] losslessly into 7 characters.
// Zero is reserved for an old register without a place. Keep disambiguating suffixes.
function documentCode(id) {
  if (typeof id !== 'string' || !id) return '';
  const m = /^TX-(\d{4})-(\d{4})-(\d{2})(?:-([1-9]))?(-\d+)?$/.exec(id);
  if (m) return '~D' + Number(m[1]+m[2]+m[3]+(m[4] || '0')).toString(36).toUpperCase().padStart(7,'0') + (m[5] || '');
  if (/^qbo:\d+$/.test(id)) return '~Q' + id.slice(4);
  // Earlier and imported ids. Match the complete key and refuse ambiguous matches.
  return /^[A-Za-z0-9_:.-]{1,80}$/.test(id) ? '~X' + id.toUpperCase() : '';
}
function isDocumentScan(value) {
  return typeof value === 'string' && /^~[DQX]/i.test(value);
}
function validDocumentScan(value) {
  return typeof value === 'string' && /^~(?:D[A-Z0-9]{7,8}(?:-\d{1,8})?|Q\d{1,20}|X[A-Z0-9_:.-]{1,80})$/i.test(value);
}

// Code 128 B, the same symbol table and checksum as Tools/tagprint.html.
// Only generated numeric geometry enters the document (no customer text or URL).
const CODE128_PATTERNS=("212222,222122,222221,121223,121322,131222,122213,122312,132212,221213,221312,231212,112232,122132,122231,113222,"+
"123122,123221,223211,221132,221231,213212,223112,312131,311222,321122,321221,312212,322112,322211,212123,212321,232121,111323,"+
"131123,131321,112313,132113,132311,211313,231113,231311,112133,112331,132131,113123,113321,133121,313121,211331,231131,213113,"+
"213311,213131,311123,311321,331121,312113,312311,332111,314111,221411,431111,111224,111422,121124,121421,141122,141221,112214,"+
"112412,122114,122411,142112,142211,241211,221114,413111,241112,134111,111242,121142,121241,114212,124112,124211,411212,421112,"+
"421211,212141,214121,412121,111143,111341,131141,114113,114311,411113,411311,113141,114131,311141,411131,211412,211214,211232,2331112").split(",");
function code128b(text){
  text=String(text);
  if(!/^[\x20-\x7e]+$/.test(text)) throw new Error('Code 128 supports printable letters, numbers, spaces, and punctuation only');
  const values=[104].concat([...String(text)].map(c=>c.charCodeAt(0)-32));
  let check=values[0]; for(let i=1;i<values.length;i++) check+=i*values[i];
  return values.concat([check%103,106]).map(v=>CODE128_PATTERNS[v]).join('');
}
function documentStrip(id) {
  const code = documentCode(id);
  if (!code) return '';
  let x=10, path='';
  for (const [i,d] of [...code128b(code)].entries()) {
    if (!(i%2)) path+='M'+x+' 0h'+d+'v25H'+x+'Z';
    x+=Number(d);
  }
  const width=x+10;
  return `<span class="paper-slot"><svg class="document-strip" aria-label="History barcode" xmlns="http://www.w3.org/2000/svg" style="width:${width/100}in;height:.25in" viewBox="0 0 ${width} 25" preserveAspectRatio="none"><path fill="#000" d="${path}"/></svg></span>`;
}

// Position from the actual paginated Total, not the item count. Subtract half
// a line before rounding so a Total flush with an edge stays on its own page.
// No in-flow height, including on the last possible line. Keep clear of the
// signature, warranty form and review block by moving alongside Total if needed.
const documentStripCss = `
  :is(.wrap,.sheet):has(.document-strip){position:relative;anchor-scope:--sale-total,--sale-end;
    --paper-height:calc(11in - 3cm);--paper-edge:0px;--paper-left:0px}
  .sheet:has(.document-strip){--paper-height:10.1in}
  .paper-slot{position:absolute;left:0;bottom:0;width:0;height:24px;pointer-events:none;container:paper-slot / size}
  .document-strip{display:block;position:absolute;left:-.1in;bottom:0;max-width:3.5in}
  :is(.totals-row,.bottom-bar,.after):has(.document-strip){position:relative}
  .totals-row:has(>.pay) .document-strip{left:2.25in}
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
        --space:calc(var(--foot) - var(--end) - 28px);
        top:calc(anchor(--sale-total bottom) - 24px);height:auto;left:var(--paper-left);
        bottom:calc(100% - max(var(--line),min(var(--foot),var(--space)*10000)))
      }
      /* Only an inline invoice needs to clear payment instructions on the left. */
      @container paper-slot (height > 25px){
        .totals-row:has(>.pay) .document-strip{left:-.1in}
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
  const strip = documentStrip(issued.transaction_id);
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
  documentCode, isDocumentScan, validDocumentScan, documentStrip, documentStripCss,
};
});
