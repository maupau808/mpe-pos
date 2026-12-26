/* Ledger tab data logic (pure, no DOM, no network). Browser: window.MPELedgerData. Node: module.exports.
 *
 * Transactions A:Y (0-based; 23 = invoice PO number, 24 = received by): 0 type, 1 txnId, 2 date, 3 time, 4 name/company, 5 phone, 6 email, 7 addr,
 *   12 total (TXN) / sub (item), 13 fromQuote (TXN) / serials (item), 14 docType, 15 number (P),
 *   16-21 name, company, street, city, state, zip (Q-V); item rows: 8 pn, 9 desc, 10 qty, 11 ea, 14 original ea, 15 off per unit.
 * Only TXN and item rows are read; REORDER, STOCK_SESSION, CUSTOMER_*, blank and unknown rows are ignored.
 * Duplicate txnId (in-place edit): the first TXN row from the top wins (edits rewrite the topmost row in place).
 * History's parser (POS/index.html:7118-7426) is to be deleted in T5b so this becomes the only one. Until then
 * search tokens, haystack and customer fixes (MPETransactionContact.displayRows) agree with History's.
 *
 * VOID MARKER (no change to Transactions columns, no extra tab): a corrected invoice is a new invoice whose
 * "from quote" cell (N) holds the TxnID of the OLD INVOICE. N already means "made from that document"; when
 * the target is an invoice (not a quote) the target is void. The old record shows state "void" with
 * replacedBy = the new number. Chains (A->B->C) void A and B. A void invoice owes nothing.
 *
 * Payments tab columns (C3, minus taken_by; method only): see PAYMENT_COLUMNS. Undo appends ONE void row for the newest
 * live payment on the invoice (undoRows; voids = payment_id it undoes); nothing is deleted. A payment_id seen twice
 * counts once. Live payments on an invoice ADD UP (partial payments, Trevor 2026-11-01); the balance is total minus
 * that sum, never below 0, so the same payment taken on two computers still leaves the invoice simply paid. A
 * replacement invoice inherits the live payments of the invoices it replaced (following the void chain).
 *
 * Email draft marker: the page passes `drafts` (array of txnIds or numbers, or an object keyed by them).
 * Record gets draftMade/draftText "Draft made". Never "Sent".
 *
 * MARKS live on the Payments tab too: a row with method 'email_draft' (a Gmail draft was made) or 'edit' (the record was
 * edited in place) and amount 0 (buildMarkRow). parsePayments drops them, so they never count toward paid status;
 * parseMarks turns them into { drafts: {txnId: date}, edits: {txnId: date} }, newest date per record.
 * Output marks 'print', 'pdf' (saved or downloaded) and 'pdf_open' (History's Open PDF) go in the same way; parseMarks also gives
 * log {txnId|number: [{ kind, date, at, place, note }]}, one entry per print, PDF and email draft, for History's timeline.
 *
 * CANCEL (Cancel sale, append-only, nothing on Transactions changes): marks of kind 'cancel' and 'uncancel' on the Payments tab,
 * same columns as every mark: id, invoice_number, txnId, date, '0.00', kind, '', place, recorded_at ISO, ''. For one txnId the NEWEST
 * mark (recorded_at; a later row wins a tie) decides: newest 'cancel' = cancelled. parseMarks gives cancels {txnId: {cancelled, at, date}}.
 * cancelledIds(paymentRows) -> Set of currently cancelled txnIds is THE CONTRACT the stock poll mirrors. A cancelled receipt or invoice
 * gets state 'cancelled' (cancelledAt = the mark's date), owes nothing, and stays out of Customers balances and Awaiting pickup.
 *
 * DUE DATE (History's Edit due date, append-only): a mark of kind 'due' on the Payments tab: note = the new due date YYYY-MM-DD, or '' for
 * back to automatic (date + NET_DAYS). Column J (voids) is ALWAYS 'due' (buildMarkRow): a History page from before this mark existed reads the
 * row as a payment, and a row with voids set is dropped by its livePayments, so it never counts as paid and Undo has nothing to undo. parseMarks gives
 * dues {txnId: {date, at}} (date '' = automatic); the newest recorded_at wins, a later row wins a tie; a note that is neither a real date nor ''
 * is ignored. derive gives a register invoice dueDate = the mark's date else date + 30, with dueAuto (the automatic date) and dueIsCustom.
 * QuickBooks records are never derived here, so they ignore it. Cancelled records also get cancelledTs (the cancel mark's recorded_at).
 *
 * ORDER NOTE (History's "Order note · shop only", append-only): a mark of kind 'note' on the Payments tab: note (G) = the text (orderNoteText:
 * newlines kept, a tab becomes one space, other control characters dropped, trimmed, at most 2000 characters; '' = cleared). Column J is ALWAYS 'note', for
 * the same reason as 'due' (an older page would count the row as a payment). Not a timeline entry. parseMarks gives orderNotes {txnId: {text, at}}
 * (newest recorded_at wins, a later row wins a tie). derive gives every register record orderNote (its own text, '') and orderNoteFrom
 * ({ number, text } of the nearest record it was made from (fromQuote: a quote or a replaced invoice) that has a note, when it has none; null)
 * and adds orderNote to _hay. Never on a printed, emailed or saved document: no request builder copies it. Not to be confused with the
 * printed line notes (items with pn 'Note') or ledger.js's status lines.
 *
 * CUSTOMERS (buildCustomers): QuickBooks customers (the nightly file's `customers` array), rows of the sheet's Customers tab
 * (CUSTOMER_COLUMNS: the register's 9 plus J "QBO Id", written only by History) and the customers seen on Transactions / QuickBooks
 * records, grouped into one customer each. Group = QuickBooks id when known, else the register's key (customerKey). The newest
 * Customers-tab row of a group (Added date, then row order) wins over QuickBooks for every contact field. The balance is the
 * existing owed rule over the group's own records (pre-2026 never counts); QuickBooks' own `balance` field is never used.
 */
(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MPELedgerData = api;
})(typeof globalThis === 'object' ? globalThis : this, function() {
  'use strict';
  const NET_DAYS = 30;
  const COUNT_FROM = '2026-01-01'; // invoices dated earlier never count as owed
  const SOON_DAYS = 7;
  const METHODS = Object.freeze(['cash', 'check', 'ach', 'card_terminal', 'sheffield', 'helcim_card', 'helcim_ach', 'credit_given', 'credit_used']); // helcim_*: payments Helcim reported (helcimPaymentRows); credit_*: store credit
  // Labels for the two store-credit methods (ledger.js owns the rest in its METHOD_LABEL). credit_given on a sale = an overpayment moved off it.
  const CREDIT_LABELS = Object.freeze({ credit_given: 'Moved to store credit', credit_used: 'Store credit' });
  const MARKS = Object.freeze({ email_draft: 'drafts', edit: 'edits', cancel: 'cancels', uncancel: 'cancels', print: 'prints', pdf: 'pdfs', pdf_open: 'pdfs', email_sent: 'sent', paylink: 'paylinks', due: 'dues', date: 'dates', note: 'orderNotes', qbo_void: 'qboVoids' }); // paylink: note = url|helcimInvoiceId (parseMarks.paylinks)
  const LOGGED = new Set(['email_draft', 'email_sent', 'print', 'pdf', 'pdf_open', 'paylink']); // each one shows in History's timeline
  const PAYMENT_COLUMNS = Object.freeze(['payment_id', 'invoice_number', 'txnId', 'date', 'amount', 'method',
    'note', 'place', 'recorded_at', 'voids', 'customer']); // customer (K): store credit's owner (QuickBooks id, else register key); blank on every other row

  const s = v => String(v == null ? '' : v).trim();
  const money = v => { const n = parseFloat(s(v).replace(/[^0-9.\-]/g, '')); return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0; };
  const cents = n => Math.round(n * 100);
  const CREDIT = Object.freeze({ credit_given: true, credit_used: true });
  const signedCents = p => (p.method === 'credit_given' ? -1 : 1) * cents(p.amount); // credit_given moves money OFF the sale it names
  const alnum = v => s(v).toLowerCase().replace(/[^a-z0-9]/g, '');
  // Shop date (Pacific/Honolulu) as YYYY-MM-DD for a Date, ISO string or Date-like; default now.
  function honoluluToday(d) {
    const dt = d == null ? new Date() : new Date(d);
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Honolulu', year: 'numeric', month: '2-digit', day: '2-digit' }).format(dt);
  }
  const todayIso = t => (typeof t === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t)) ? t : honoluluToday(t);

  // The one note line a receipt paid partly with store credit prints, in History and on the register (so the two match).
  const usdText = n => '$' + (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const storeCreditNote = (used, total) => `Store credit \u2212${usdText(used)}. Amount paid ${usdText(Math.max(0, Math.round((total - used) * 100) / 100))}.`;

  // Keep identifiers in the sale and warranty record. Only the printed
  // product column is blank for an included line, on both initial and repeat prints.
  const includedLine = desc => s(desc).startsWith('↳ ');
  // Both physical items stay on the sale. The indented priced bundle
  // already names the charger, so print the pair once, including on reprints.
  function documentItem(item, n, items) {
    if (s(item.desc) !== '↳ AL 101 charger included' || Number(item.qty) !== 1 ||
        Number(item.sub) !== 0 || Number(item.ea) !== 0 || (item.sn || item.serials || []).length) return true;
    const pair = items[n-1];
    return !(pair && Number(pair.qty) === 1 && Number(pair.sub) > 0 &&
      /^↳ AP (?:300(?: S)?|30\.1) \+ AL 101 bundle$/i.test(s(pair.desc)));
  }
  const documentProduct = (item, make = '') => includedLine(item.desc)
    ? {part_number:'', make:'', description:' ' + s(item.desc).replace(/^↳ STIHL /i, '↳ ')}
    : {part_number:item.pn, make, description:item.desc};

  // Request -> renderer facts: the same mapping as POSDesktop/src/document-print.js factsFromRequest (that file is Node-only).
  // test_ledger_page.cjs proves documentPages() equals DocumentPrintService.build() for the same request.
  function factsFromRequest(q) {
    const renderer = typeof module === 'object' && module.exports ? require('./document-renderer') : globalThis.MPEDocumentRenderer;
    const day = honoluluToday(q.completionAt);
    const c = q.customer || {};
    const customer = { name: c.name || '', company: c.company || '', phone: c.phone || '', email: c.email || '' };
    if (c.billing_address) {
      const a = c.billing_address;
      customer.billing_address = { lines: [...a.lines], city: a.city || '', region: a.region || '', postal_code: a.postal_code || '', country: a.country || '' };
    } else customer.address = c.address || '';
    const lines = q.lines.map(l => {
      if (l.kind === 'note') return { kind: 'note', description: l.description || '', ...(l.free ? { free: true } : {}) };
      const make = s(l.make);
      return { kind: 'item', part_number: l.part_number || '', ...(make ? { make } : {}), description: l.description || '', quantity: l.quantity,
        serials: [...l.serials], unit_amount: l.unit_amount, line_total: l.line_total,
        discount_amount: l.discount_amount == null ? '0.00' : l.discount_amount,
        original_unit_amount: l.original_unit_amount == null ? l.unit_amount : l.original_unit_amount };
    });
    const t = q.totals;
    return {
      issued: { document_type: q.type, ...(q.txnId ? { transaction_id: q.txnId } : q.preview ? { preview: true } : {}), document_number: q.number, document_date: day, document_time: renderer.documentTime(q), due_date: q.dueDate || null },
      customer, lines,
      totals: { subtotal: t.subtotal, card_fee: t.card_fee == null ? '0.00' : t.card_fee, tax: t.tax, rounding: t.rounding == null ? '0.00' : t.rounding, total: t.total,
        ...(t.discount_after_tax != null && Number(t.discount_after_tax) !== 0 ? { discount_after_tax: t.discount_after_tax, ...(t.discount_after_tax_percent != null ? { discount_after_tax_percent: t.discount_after_tax_percent } : {}) } : {}) },
      message: '',
    };
  }
  // The pages the app prints: invoice = customer copy then merchant copy; a receipt with a typed serial = customer copy then shop copy
  // (warranty form); quote and every other receipt = one page. Shared by History (ledger.js) and the register (ledger-host.js documentTools).
  function documentPages(request, renderer, template, settings) {
    const facts = factsFromRequest(request);
    const po = s(request.po);
    const receivedBy = s(request.received_by);   // the signature's Print line (the register, and History from Transactions column Y)
    const extras = { ...(po ? { po } : {}), ...(receivedBy ? { received_by: receivedBy } : {}), ...(request.type === 'invoice' && request.paid ? { paid: request.paid } : {}), ...(request.type === 'quote' && request.deposit ? { deposit: request.deposit } : {}),
      ...((request.type === 'invoice' || request.type === 'quote') && Array.isArray(request.payments) && request.payments.length ? { payments: request.payments } : {}),
      ...(request.review === true && (request.type === 'receipt' || request.type === 'invoice') ? { review: true } : {}),
      ...(request.pay_link === true && request.type === 'invoice' ? { pay_link: true, ...(request.pay_options ? { pay_options: request.pay_options } : {}) } : {}),
      ...(request.warranty === true && request.type === 'receipt' ? { warranty: true } : {}),
      ...(request.signature === true && (request.type === 'receipt' || request.type === 'quote') ? { signature: true } : {}) };
    const copies = renderer.copiesFor(request.type, extras);
    return copies.map(copy => renderer.renderOfficialHtml(template, facts, extras, settings || renderer.DEFAULT_SETTINGS, copy));
  }


  // The whole-order discount taken AFTER tax (Trevor, 2026-11-16): the one Discount item row whose description starts "Order discount after
  // tax" (optionally "(10%)"). It is not part of the taxable subtotal and never prints as a line. This is THE helper every subtotal / tax /
  // total worked out from items goes through (register, History, print, PDF). items: anything with pn, desc and sub (a number or "$-5.00").
  // -> { items: the rest (taxable), discount: dollars off (>= 0), percent: '10' or '', rows: the discount rows }
  const AFTER_TAX_ROW = /^Order discount after tax\b/i;
  function splitOrderDiscount(items) {
    const rest = [], rows = [];
    for (const i of items || []) (i && /^Discount$/i.test(s(i.pn)) && AFTER_TAX_ROW.test(s(i.desc)) ? rows : rest).push(i);
    const off = Math.max(0, -rows.reduce((a, i) => a + cents(money(i.sub)), 0));
    const m = rows.length ? /\(([\d.]+)%\)/.exec(s(rows[0].desc)) : null;
    return { items: rest, discount: off / 100, percent: m ? m[1] : '', rows };
  }

  function isoDate(v) {
    const t = s(v);
    let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
    if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(t);
    return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : '';
  }
  const dayNum = iso => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d) / 864e5; };
  const addDays = (iso, n) => new Date((dayNum(iso) + n) * 864e5).toISOString().slice(0, 10);
  // ---- Transactions ----
  // yKnown (default true): false when the rows came through a fallback read (A:X or A:W) from a shell that cannot read column Y, so a
  // row of 24 cells or fewer has an UNKNOWN Received by (undefined, never ''), and its fingerprint stays 24 wide.
  function parseTransactions(rows, states, { yKnown = true } = {}) {
    const out = [], seen = new Set();
    const updated = new Set((rows || []).filter(x => s(x && x[0]) === 'CUSTOMER_UPDATE').map(x => s(x[1]))); // once, not per document
    let cur = null;
    (rows || []).forEach(r => {
      const type = s(r && r[0]).toLowerCase();
      if (type === 'txn') {
        const id = s(r[1]);
        if (!id || seen.has(id)) { cur = null; return; } // first row from the top wins; later duplicates dropped
        seen.add(id);
        const parts = [r[16], r[17], r[18], r[19], r[20], r[21]].map(s);
        const e = s(r[4]);
        const sameAsParts = e === [parts[0], parts[1]].filter(Boolean).join(' / ');
        const split = e.split(' / ');
        const st = states && states.get && states.get(id);
        const unknownY = !yKnown && r.length <= 24; // a fallback read cannot show column Y; unsent rows are always 25 cells
        cur = {
          txnId: id, number: s(r[15]), docType: s(r[14]).toLowerCase(), date: isoDate(r[2]), time: s(r[3]),
          name: sameAsParts ? parts[0] : s(split[0]), company: sameAsParts ? parts[1] : s(split.slice(1).join(' / ')),
          street: parts[2], city: parts[3], region: parts[4], zip: parts[5],
          addr: s(r[7]), phone: s(r[5]), email: s(r[6]),
          total: money(r[12]), fromQuote: s(r[13]), items: [],
          presell: s(r[22]).toUpperCase() === 'PRESELL', po: s(r[23]), receivedBy: unknownY ? undefined : s(r[24]), _yWide: !unknownY,
          completedContact: st && !st.conflict ? st.contact : null,
          contactConflict: st ? !!st.conflict : updated.has(id),
          _ph: s(r[5]).replace(/\D/g, ''),
          _hayParts: [id, s(r[2]), e, s(r[5]), s(r[6]), s(r[7]), s(r[12]), DOC_TITLES[s(r[14]).toLowerCase()] || s(r[14]), s(r[15])],
        };
        cur._raw = [r];
        out.push(cur);
      } else if (type === 'item' && cur && s(r[1]) === cur.txnId) {
        cur._raw.push(r);
        // O, P: original Ea. and the amount off each unit, written only for a discounted line.
        const off = money(r[15]);
        cur.items.push({ pn: s(r[8]), desc: s(r[9]).replace(/^↳ /, ' ↳ '), qty: s(r[10]), ea: money(r[11]), sub: money(r[12]),
          serials: s(r[13]).split(',').map(x => x.trim().toUpperCase()).filter(Boolean),
          ...(s(r[13]) !== s(r[13]).toUpperCase() ? { serialsSaved: s(r[13]).split(',').map(x => x.trim()).filter(Boolean) } : {}), // typed in lower case: Edit must rebuild the saved row exactly
          origEa: off > 0 ? money(r[14]) : 0, off: off > 0 ? off : 0,
          // Q cost (null = an old row saved before cost was kept), R brand, S flags (W warranty unit, O editable custom line, F free-entry line)
          cost: s(r[16]) === '' ? null : money(r[16]), make: s(r[17]), flags: s(r[18]).toUpperCase() });
        cur._hayParts.push(s(r[8]), s(r[9]), s(r[13]));
      } else if (type !== 'item') cur = null; // noise row ends the open group
    });
    for (const t of out) { // same haystacks as History's _parseTxnRows
      t._hay = t._hayParts.filter(Boolean).join(' ').toLowerCase();
      t._serialHay = t.items.flatMap(i => i.serials).map(alnum).filter(Boolean).join(' ');
      t.fingerprint = transactionRowsFingerprint(t._raw, t._yWide ? 25 : 24); // the saved rows as read: an edit is refused if the sheet no longer matches
      delete t._hayParts; delete t._raw; delete t._yWide;
    }
    return out;
  }
  // The token for "the saved rows of one document" (Transactions A:Y, 24 = received by). The register's save and History's edit request use
  // this one function: an in-place rewrite is refused when the sheet block no longer has the fingerprint it was loaded or last verified with.
  // width 24 leaves Received by out (a record read by an app that cannot read column Y); transactionRowsMatch picks the width from the token.
  function transactionRowsFingerprint(rows, width = 25) {
    return JSON.stringify(rows.map(row => Array.from({ length: width }, (_, col) => {
      let value = String(row[col] ?? '').trim().replace(/^'/, '');
      if (col === 12 || (String(row[0]).toLowerCase() === 'item' && [10, 11, 14, 15, 16].includes(col))) {
        return value === '' ? '' : Number(value.replace(/[$,]/g, '')).toFixed(2);
      }
      if (col === 3) value = value.replace(/^0(?=\d:)/, '').toUpperCase();
      if (col === 2) value = value.replace(/^0(?=\d\/)/, '').replace(/\/0(?=\d\/)/, '/'); // 11/04/2026 and 11/4/2026 are the same day (Sheets shows either)
      return value;
    })));
  }
  // Do these sheet rows still match the token fp? They are fingerprinted at fp's own width (24 or 25), so a token taken without column Y
  // still matches a sheet that now has a name there, and a 25-wide token refuses any difference in Received by. Unreadable fp -> false.
  // The one matcher for stale / edit-load checks (History's email check, the register's edit session).
  function transactionRowsMatch(rows, fp) {
    let width;
    try { const first = JSON.parse(fp)[0]; width = Array.isArray(first) ? first.length : 0; } catch (_) { return false; }
    if (width !== 24 && width !== 25) return false;
    return transactionRowsFingerprint(rows, width) === fp;
  }
  function transactionBlockEnd(rows, start, id) {
    let end = start + 1;
    while (end < rows.length && String(rows[end][0]).toLowerCase() === 'item' && String(rows[end][1]) === id) end++;
    return end;
  }
  const DOC_TITLES = { receipt: 'Receipt', invoice: 'Invoice', quote: 'Quote', internal: 'Internal' };
  // The register's ONE writer of a saved document's Transactions rows (moved here from index.html so History can show this
  // computer's unsent documents with the very same rows; the register calls this through MPELedgerData).
  function transactionRowsForOrder(order, txnId = order.txnId, txnDate = new Date(order.date)) {
    // Always use the original transaction date/time, not the push time
    const dateStr = txnDate.toLocaleDateString('en-US');
    const timeStr = txnDate.toLocaleTimeString('en-US', {hour:'2-digit', minute:'2-digit'});

    const c = order.customer || {};
    const addr = [c.addr, c.city, c.state, c.zip].filter(Boolean).join(', ');

    // Build rows: TXN summary row first, then item rows
    const rows = [];

    // Summary row: Type | TxnID | Date | Time | Name | Phone | Email | Address |
    // — | — | — | — | Total | From quote TxnID | Document Type | Document Number |
    // Name | Company | Street | City | State | Zip | Presell  (Q–V: the same customer, unjoined.
    // E and H stay joined for older readers; Ledger reads only A:P.)
    const savedDocType = DOC_TITLES[order.docType] ? order.docType : '';
    const savedDocNumber = order.docNumber ? String(order.docNumber) : '';
    rows.push(['TXN', txnId, dateStr, timeStr,
      [c.name, c.company].filter(Boolean).join(' / ') || '',
      c.phone || '', c.email || '', addr,
      '', '', '', '', order.total, order.fromQuote?.txnId || '', savedDocType,
      savedDocNumber,
      ...[c.name, c.company, c.addr, c.city, c.state, c.zip].map(v => v || ''),
      // W: a quote, receipt or invoice marked Presold (Unit Stock presale).
      ['quote', 'receipt', 'invoice'].includes(savedDocType) && order.presell ? 'PRESELL' : '',
      // X: the PO number (every document type; Trevor, 2026-12-06). Past W (PRESELL) so A:P and Q–V stay as they were; readers that need it read A:X.
      String(order.po || '').trim(),
      // Y: Received by (printed on the signature's Print line; Trevor 2026-11-13). Any document type; readers that need it read A:Y.
      String(order.receivedBy ?? '').trim()]);

    // Item rows
    for (const item of order.items) {
      rows.push(['item', txnId, '', '', '', '', '', '',
        item.pn, item.desc, item.qty,
        item.ea !== '' && item.ea != null ? '$' + parseFloat(item.ea).toFixed(2) : '',
        item.sub !== '' && item.sub != null ? '$' + parseFloat(item.sub).toFixed(2) : '',
        (item.sn && item.sn.length) ? item.sn.join(', ') : '',
        // Per-item discount evidence for Ledger: original Ea. and the amount off each unit.
        parseFloat(item.discountPerUnit) > 0 && item.originalEa != null && item.originalEa !== '' ? '$' + parseFloat(item.originalEa).toFixed(2) : '',
        parseFloat(item.discountPerUnit) > 0 ? '$' + parseFloat(item.discountPerUnit).toFixed(2) : '',
        // Q, R, S (past P, so A:P and the contact hash are unchanged; older readers ignore them): the line's cost, its brand, and flags
        // W warranty unit / O editable custom line / F typed free-entry line. A part line always writes a cost ($0.00 when none); a blank Q is an old row.
        item.cost != null && item.cost !== '' && Number.isFinite(Number(item.cost)) ? '$' + Number(item.cost).toFixed(2) : '',
        String(item.make || '').trim(),
        (item.warranty ? 'W' : '') + (item.isOther ? 'O' : '') + (item.freeEntry ? 'F' : '') + (item.pn === 'Note' ? ({ under: 'U', free: 'N' }[noteKindOf(item)] || '') : '')]);
    }

    return rows;
  }

  // Two kinds of note line (Trevor, 2026-12-10, reports 7695d26d, a58e4aeb). Saved in Transactions S: U = made with a line's "+ Note below"
  // (hangs off the item above), N = made with the top "Add note" (stands alone). An old note has neither; it hangs off the item above
  // when there is one. A note with no item above it always stands alone. Register and History both ask these two functions.
  function noteKindOf(item) {
    if (item.noteKind) return item.noteKind;
    const f = String(item.flags || '').toUpperCase();
    return f.includes('U') ? 'under' : f.includes('N') ? 'free' : '';
  }
  function freeNotes(items) { // the set of note items that stand alone, in an ordered list of lines (a real item is any line but a note)
    const out = new Set();
    let item = false;
    for (const it of items) {
      if (it.pn !== 'Note') item = true;
      else if (noteKindOf(it) === 'free' || !item) out.add(it);
    }
    return out;
  }

  // ---- Payments ----
  function newPaymentId(now) {
    return 'pay_' + (now || Date.now()).toString(36) + Math.random().toString(36).slice(2, 8);
  }
  function buildPaymentRow(p, now) {
    if (!METHODS.includes(p.method)) throw new Error('method must be cash, check, ach, card_terminal, sheffield, helcim_card, helcim_ach, credit_given or credit_used');
    const amt = typeof p.amount === 'string' && p.amount.trim() === '' ? NaN : Number(p.amount);
    if (!Number.isFinite(amt) || amt < 0) throw new Error('amount must be a number, 0 or more');
    if (CREDIT[p.method]) { // store credit: positive amount, an owner in K; given needs a reason, used needs the sale it paid
      if (!(amt > 0)) throw new Error('Store credit needs an amount more than $0.');
      if (!s(p.customer)) throw new Error('Store credit needs a customer.');
      if (p.method === 'credit_given' && !s(p.note)) throw new Error('Store credit needs a reason.');
      if (p.method === 'credit_used' && !s(p.txnId)) throw new Error('Store credit used needs the sale it paid.');
    }
    const at = (now ? new Date(now) : new Date()).toISOString();
    return [p.payment_id || newPaymentId(Date.parse(at)), s(p.invoice_number), s(p.txnId), isoDate(p.date) || honoluluToday(at),
      amt.toFixed(2), p.method, s(p.note), s(p.place), at, '', s(p.customer)];
  }
  function buildVoidRow(target, now, place) { // Undo of one payment: append, never delete
    const at = (now ? new Date(now) : new Date()).toISOString();
    return [newPaymentId(Date.parse(at)), target.invoice_number, target.txnId, honoluluToday(at), '0.00', target.method,
      'undo', s(place), at, target.payment_id, s(target.customer)];
  }
  // Undo for an invoice record: one void row for its NEWEST live payment (undo again for the one before).
  // Store credit: undoing credit_used gives the credit back; undoing a credit_given (an automatic move) brings back "Refund due $X".
  // A credit_given goes through undoCredit's spent check. opts: { paymentRows, records, ctx } as for creditBalances.
  function undoRows(record, now, place, opts) {
    const last = [...(record.paymentsLive || [])].sort(newestFirst)[0];
    if (!last) return [];
    return last.method === 'credit_given' ? [undoCredit(last, now, place, opts)] : [buildVoidRow(last, now, place)];
  }
  // undoCredit(row, now, place, { paymentRows, records, ctx }) -> the void row for one credit_given (a Give credit row has no sale, so
  // History undoes it here; undoRows uses it for automatic moves). Throws a plain sentence unless opts.paymentRows (the Payments tab,
  // read fresh) shows the owner's balance still holds the whole amount. row: a parsed Payments row (paymentRows / paymentsLive).
  function undoCredit(row, now, place, opts) {
    const o = opts || {};
    if (!o.paymentRows) throw new Error('Read the Payments tab again before undoing store credit.');
    const bal = creditBalances(o.paymentRows, o.records, o.ctx)[resolveCredit(row.customer, o.ctx)] || 0;
    const spent = cents(row.amount) - Math.max(0, bal);
    if (spent > 0) throw new Error(`${usd(spent)} of this store credit is already used, so it cannot be undone. Undo that store credit payment first.`);
    return buildVoidRow(row, now, place);
  }
  const paymentRows = rows => (rows || []).filter(r => r && s(r[0]) && s(r[0]) !== PAYMENT_COLUMNS[0]).map(r => { // blank or header out
    const o = {};
    PAYMENT_COLUMNS.forEach((c, i) => { o[c] = s(r[i]); });
    o.amount = money(o.amount);
    return o;
  });
  const parsePayments = rows => paymentRows(rows).filter(o => !MARKS[o.method]);
  // A mark: kind 'email_draft', 'edit', 'cancel', 'uncancel', 'print', 'pdf' (saved/downloaded), 'pdf_open' or 'due', amount 0, never a payment.
  // due: note = the new due date YYYY-MM-DD (a real day) or '' for automatic; voids (J) = 'due' so an older History page never reads it as a payment.
  // A sale's date (History's Change date): a real day from DATE_MIN to today. Used by buildMarkRow, derive and the editor.
  const DATE_MIN = '2026-01-01';
  const dateOk = (d, today) => validDay(d) && d >= DATE_MIN && d <= today;
  const validDay = t => /^\d{4}-\d{2}-\d{2}$/.test(t) && addDays(t, 0) === t;
  // An order note as it is saved and read: \r\n and \r become \n, a tab becomes one space, other control characters and half emoji go, trimmed, 2000 characters at most.
  // The row store's read-back compares cells exactly, so the text written must be the text the sheet gives back.
  const orderNoteText = v => Array.from(String(v == null ? '' : v).replace(/\r\n?/g, '\n').replace(/\t/g, ' ')
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '').trim()).slice(0, 2000).join('').trim();
  function buildMarkRow(m, now) {
    if (!MARKS[m.kind]) throw new Error('mark must be email_draft, email_sent, edit, cancel, uncancel, print, pdf, pdf_open, paylink, due, date, note or qbo_void');
    if ((m.kind === 'due' || m.kind === 'date') && s(m.note) && !validDay(s(m.note))) throw new Error((m.kind === 'due' ? 'due date' : 'date') + ' must be YYYY-MM-DD or empty'); // both kinds: note = a real day or ''
    const at = (now ? new Date(now) : new Date()).toISOString();
    // Keep the url|id contract for older registers. Method flags belong only to this mark.
    const id = m.id ? s(m.id) : 'mark_' + Date.parse(at).toString(36) + Math.random().toString(36).slice(2, 8);
    const flags = m.kind === 'paylink' && m.paymentOptions ? '_methods_' + ['ach', 'card', 'feeSaver'].map(k => m.paymentOptions[k] ? 1 : 0).join('') : '';
    // The sale tab can be saved again without a History edit mark. Remember the amount on new links.
    const amount = m.kind === 'paylink' && m.linkTotal > 0 ? '_cents_' + cents(m.linkTotal) : '';
    // Store the original invoice total separately from the amount requested after deposits.
    const requested = amount && m.linkBalance != null && cents(m.linkBalance) !== cents(m.linkTotal) ? '_request_' + cents(m.linkBalance) : '';
    const revision = m.kind === 'paylink' && m.linkRevision > 1 ? '_rev_' + m.linkRevision : '';
    return [id + (m.kind === 'paylink' && m.paymentRequest ? '_pr' : '') + revision + requested + amount + flags, s(m.invoice_number), s(m.txnId),
      honoluluToday(at), '0.00', m.kind, m.kind === 'note' ? orderNoteText(m.note) : s(m.note), s(m.place), at, m.kind === 'due' || m.kind === 'date' || m.kind === 'note' || m.kind === 'qbo_void' ? m.kind : '', ''];
  }
  const BEFORE = 'before:';
  // The note for an edit mark: the sale's Transactions rows before the edit. Over Sheets' cell limit: no copy (the edit still saves).
  const beforeNote = rows => { const t = BEFORE + JSON.stringify(rows || []); return t.length <= 45000 ? t : ''; };
  function parseMarks(rows) {
    const out = { qboVoids: {}, dues: {}, dates: {}, orderNotes: {}, drafts: {}, edits: {}, cancels: {}, before: {}, prints: {}, pdfs: {}, log: {}, sent: {}, paylinks: {}, editLog: {} };
    for (const o of paymentRows(rows)) {
      // Sheet order decides which request a QuickBooks result must acknowledge.
      if (o.method === 'qbo_void' && /^qbo:\d{1,20}$/.test(o.txnId)) {
        out.qboVoids[o.txnId] = { id: o.payment_id, at: o.recorded_at };
        continue;
      }
      // Every edit mark with its time and the rows before it (null when it has no readable copy): the pay-link check (payLinkStale).
      if (o.method === 'edit' && o.txnId) {
        let before = null;
        if (o.note.startsWith(BEFORE)) { try { before = JSON.parse(o.note.slice(BEFORE.length)); } catch (_) { /* cut off: no copy */ } }
        (out.editLog[o.txnId] = out.editLog[o.txnId] || []).push({ at: o.recorded_at, date: o.date, rows: Array.isArray(before) ? before : null });
      }
      // An edit mark may carry the sale's rows as they were before that edit ("before:" + JSON): History shows that copy.
      if (o.method === 'edit' && o.txnId && o.note.startsWith(BEFORE)) {
        try { (out.before[o.txnId] = out.before[o.txnId] || []).push({ date: o.date, at: o.recorded_at, rows: JSON.parse(o.note.slice(BEFORE.length)) }); } catch (_) { /* a cut-off copy is skipped */ }
      }
      if (o.method === 'cancel' || o.method === 'uncancel') { // newest recorded_at wins; a later row wins a tie
        const prev = out.cancels[o.txnId];
        if (o.txnId && !(prev && prev.at > o.recorded_at)) out.cancels[o.txnId] = { cancelled: o.method === 'cancel', at: o.recorded_at, date: o.date };
        continue;
      }
      if (o.method === 'due') { // newest recorded_at wins; a later row wins a tie; '' = automatic; any other note is ignored
        const prev = out.dues[o.txnId];
        if (o.txnId && (!o.note || validDay(o.note)) && !(prev && prev.at > o.recorded_at)) out.dues[o.txnId] = { date: o.note, at: o.recorded_at };
        continue;
      }
      if (o.method === 'date') { // the sale's date: newest recorded_at wins; a later row wins a tie; '' = the sheet's own date; a note that is not a real day is ignored
        const prev = out.dates[o.txnId];
        if (o.txnId && (!o.note || validDay(o.note)) && !(prev && prev.at > o.recorded_at)) out.dates[o.txnId] = { date: o.note, at: o.recorded_at };
        continue;
      }
      if (o.method === 'note') { // order note: newest recorded_at wins; a later row wins a tie; '' = cleared
        const prev = out.orderNotes[o.txnId];
        if (o.txnId && !(prev && prev.at > o.recorded_at)) out.orderNotes[o.txnId] = { text: orderNoteText(o.note), at: o.recorded_at };
        continue;
      }
      const key = o.txnId || o.invoice_number, bucket = out[MARKS[o.method]];
      if (o.method === 'paylink') { // newest recorded_at wins; the timeline lists each one
        const i = o.note.lastIndexOf('|'), prev = out.paylinks[key], flags = /_methods_([01]{3})$/.exec(o.payment_id);
        const revision = /_rev_(\d+)(?:_request_\d+)?_cents_\d+_methods_[01]{3}$/.exec(o.payment_id);
        const requested = /_request_(\d+)_cents_\d+(?:_methods_[01]{3})?$/.exec(o.payment_id);
        const amount = /_cents_(\d+)(?:_methods_[01]{3})?$/.exec(o.payment_id);
        if (key && i > 0 && !(prev && prev.recorded_at > o.recorded_at)) out.paylinks[key] = { url: o.note.slice(0, i), helcimInvoiceId: o.note.slice(i + 1), recorded_at: o.recorded_at,
          ...(amount ? { totalCents: Number(amount[1]) } : {}),
          ...(/_pr_(?:rev_|request_|cents_)/.test(o.payment_id) ? { paymentRequest: true } : {}),
          ...(revision ? { revision: Number(revision[1]) } : {}),
          ...(requested ? { requestCents: Number(requested[1]) } : {}),
          ...(flags ? { paymentOptions: { ach: flags[1][0] === '1', card: flags[1][1] === '1', feeSaver: flags[1][2] === '1' } } : {}) };
        if (key) (out.log[key] = out.log[key] || []).push({ kind: o.method, date: o.date, at: o.recorded_at, place: o.place, note: o.note });
        continue;
      }
      // Every print, PDF and email draft, one entry each, for the timeline (log[key] = [{ kind, date, at, place, note }]).
      if (key && LOGGED.has(o.method)) (out.log[key] = out.log[key] || []).push({ kind: o.method, date: o.date, at: o.recorded_at, place: o.place, note: o.note });
      if (bucket && key && !(bucket[key] >= o.date)) bucket[key] = o.date;
    }
    return out;
  }
  // The contract the stock poll mirrors: txnIds whose newest cancel/uncancel mark is a cancel.
  const cancelledIds = rows => new Set(Object.entries(parseMarks(rows).cancels).filter(([, c]) => c.cancelled).map(([id]) => id));
  // Card payments keep the existing cumulative ids. ACH ids follow individual transfers so a later
  // bank return reverses only that transfer. Neither a missing card nor amountPaid alone proves ACH.
  function helcimPaymentRows(record, statusResult, allPaymentRows, place, now, link) {
    const review = needsLook => ({ rows: [], needsLook });
    const none = review('');
    const x = statusResult || {};
    if (!x.ok) return review(s(x.message) || 'Helcim could not be checked');
    const expectedNumber = link?.paymentRequest ? record.number + '-P' + (link.revision || 1) : link?.revision ? record.number + '-R' + link.revision : record.number;
    if (s(x.invoiceNumber) !== s(expectedNumber)) return review('Helcim number does not match');
    // The original request stays fixed through partial settlements, fees and later ACH returns.
    const requested = link?.requestCents ?? cents(record.total);
    if (!(requested > 0 && requested <= cents(record.total)) || (link?.totalCents != null && link.totalCents !== cents(record.total))
        || ((link || x.amount != null) && cents(x.amount) !== requested)) return review('Helcim total does not match');
    const hid = s(x.helcimInvoiceId ?? record.helcimInvoiceId), prefix = 'helcim_' + hid + '_';
    if (!hid) return review('Missing Helcim invoice ID');
    if (link && link.helcimInvoiceId !== hid) return review('Helcim invoice ID does not match');
    const payments = parsePayments(allPaymentRows);
    const mine = payments.filter(o => o.payment_id.startsWith(prefix));
    if (mine.some(o => o.txnId !== record.txnId)) return review('Helcim payment belongs to another invoice');
    const live = livePayments(payments).filter(o => o.payment_id.startsWith(prefix)), ach = x.achTxns || [];
    const achId = t => prefix + 'ach_' + t.id;
    const returns = [];
    for (const t of ach.filter(t => t.state === 'returned')) {
      const target = live.find(o => o.payment_id === achId(t));
      if (!target) continue;
      if (target.method !== 'helcim_ach' || cents(target.amount) !== cents(t.amount)) return review('ACH return amount does not match');
      const row = buildVoidRow(target, now, place);
      row[0] = 'return_' + target.payment_id;
      row[6] = 'ACH returned ' + t.id;
      returns.push(row);
    }
    if (returns.length) return { rows: returns, needsLook: 'ACH returned', returned: true };
    const prev = mine.reduce((a, o) => Math.max(a, Number(o.payment_id.slice(prefix.length)) || 0), 0);
    const applied = Math.min(cents(Number(x.amountPaid) || 0), requested);
    const recorded = live.filter(o => o.payment_id.startsWith(prefix + 'ach_')).reduce((v,o) => v + cents(o.amount), 0);
    const amount = applied - prev - recorded;
    const named = new Set(mine.filter(o => o.method === 'helcim_card').flatMap(o => o.note.split('.')[0].split(' ').slice(1)));
    const cards = (x.cardTxns || []).filter(t => s(t.id) && !named.has(s(t.id)));
    const cleared = ach.filter(t => t.state === 'cleared' && !mine.some(o => o.payment_id === achId(t)));
    if (x.achError && (!cards.length || amount <= 0 || live.some(o => o.method === 'helcim_ach'))) return review(x.achError);
    if (ach.some(t => t.state === 'returned') && live.some(o => o.method === 'helcim_ach' && !o.payment_id.startsWith(prefix + 'ach_'))) return review('Check returned ACH against the original payment');
    if (ach.some(t => t.state === 'unknown')) return review('Check ACH status in Helcim');
    if (amount > cents(record.balance)) return review('Helcim paid more than the balance');
    if (cleared.length) {
      if (cards.length || cleared.some(t => !s(t.id) || !(cents(t.amount) > 0)) ||
          new Set(cleared.map(achId)).size !== cleared.length || cleared.reduce((n,t) => n + cents(t.amount), 0) !== amount)
        return review('Check the cleared ACH amount in Helcim');
      return { rows: cleared.map(t => buildPaymentRow({ payment_id: achId(t), invoice_number: record.number, txnId: record.txnId,
        amount: t.amount, method: 'helcim_ach', note: 'ACH ' + t.id + '. Helcim invoice ' + hid, place }, now)), needsLook: '', status: 'ACH cleared' };
    }
    if (ach.some(t => t.state === 'pending' || t.state === 'processing')) return { ...none, status: ach.some(t => t.state === 'processing') ? 'ACH processing' : 'ACH pending' };
    if (ach.some(t => t.state === 'returned') && record.balance > 0 && !cards.length) return review('ACH returned');
    if (ach.some(t => ['declined','cancelled'].includes(t.state)) && !cards.length && record.balance > 0) return review('ACH declined or cancelled');
    if (amount <= 0) return none;
    if (!cards.length) return review(x.achError || 'Payment method or ACH clearance unconfirmed');
    const cardTotal = cards.reduce((n,t) => n + cents(t.amount), 0);
    if (cardTotal !== amount && !(amount === cents(record.balance) && cardTotal >= amount))
      return review('Check the card amount in Helcim');
    const note = 'Card ' + cards.map(t => t.id).join(' ') + '. Helcim invoice ' + hid;
    return { rows: [buildPaymentRow({ payment_id: prefix + (prev + amount), invoice_number: record.number, txnId: record.txnId, amount: amount / 100,
      method: 'helcim_card', note, place }, now)], needsLook: '' };
  }
  // Live payments: unique payment_id, minus any id a void row points at.
  function livePayments(payments) {
    const seen = new Set(), voided = new Set(), uniq = [];
    for (const p of payments) {
      if (seen.has(p.payment_id)) continue;
      seen.add(p.payment_id);
      uniq.push(p);
      if (p.voids) voided.add(p.voids);
    }
    return uniq.filter(p => !p.voids && !voided.has(p.payment_id));
  }

  // ---- Status ----
  const newestFirst = (a, b) => b.recorded_at.localeCompare(a.recorded_at) || b.payment_id.localeCompare(a.payment_id);
  const kindOf = t => (t.docType === 'invoice' || t.docType === 'quote' ? t.docType : 'receipt');
  function derive(txns, payments, today, drafts, cancels, editLog, dues, notes, dates) { // cancels, editLog, dues, notes, dates: parseMarks(...).cancels / .editLog / .dues / .orderNotes / .dates
    today = todayIso(today);
    payments = payments || [];
    const live = livePayments(payments);
    const draftSet = new Set(Array.isArray(drafts) ? drafts : Object.keys(drafts || {}));
    const byId = new Map(txns.map(t => [t.txnId, t]));
    const noteOf = id => (notes && notes[id] && notes[id].text) || '';
    const replacedBy = new Map(), replaces = new Map(); // old txnId -> new record ; new txnId -> [old records]
    for (const t of txns) {
      const old = byId.get(t.fromQuote);
      if (t.docType === 'invoice' && old && old.docType === 'invoice' && old !== t) {
        replacedBy.set(old.txnId, t);
        if (!replaces.has(t.txnId)) replaces.set(t.txnId, []);
        replaces.get(t.txnId).push(old);
      }
    }
    const chain = t => { // this invoice plus every invoice it (transitively) replaced
      const out = [], seen = new Set(), stack = [t];
      while (stack.length) {
        const c = stack.pop();
        if (seen.has(c.txnId)) continue;
        seen.add(c.txnId); out.push(c);
        stack.push(...(replaces.get(c.txnId) || []));
      }
      return out;
    };
    return txns.map(t => {
      const kind = kindOf(t);
      const r = { ...t, kind, draftMade: draftSet.has(t.txnId) || (!!t.number && draftSet.has(t.number)) };
      r.orderNote = noteOf(t.txnId); r.orderNoteFrom = null; // shop only: never copied into a print, email or sale request
      if (r.orderNote) r._hay = s(t._hay) + ' ' + r.orderNote.toLowerCase();
      else for (let c = byId.get(t.fromQuote), seen = new Set([t.txnId]); c && !seen.has(c.txnId); seen.add(c.txnId), c = byId.get(c.fromQuote)) {
        if (noteOf(c.txnId)) { r.orderNoteFrom = { number: c.number || c.txnId, text: noteOf(c.txnId) }; break; }
      }
      r.draftText = r.draftMade ? 'Draft made' : '';
      // The sale's date mark (receipts and invoices only): the date moves everywhere (printed date, lists, owed, due + 30); the time of day stays.
      r.sheetDate = t.date; r.dateIsCustom = false;
      const dm = (kindOf(t) === 'invoice' || kindOf(t) === 'receipt') && t.date && dates && dates[t.txnId] ? dates[t.txnId].date : '';
      if (dm && dateOk(dm, today) && dm !== t.date) { r.date = dm; r.dateIsCustom = true;
        r._hay = s(r._hay || t._hay) + ' ' + dm + ' ' + dm.slice(5, 7).replace(/^0/, '') + '/' + dm.slice(8, 10).replace(/^0/, '') + '/' + dm.slice(0, 4); // the new date is searchable too
      }
      const gone = cancels && cancels[t.txnId] && cancels[t.txnId].cancelled ? cancels[t.txnId] : null;
      const mine = (ids, nums) => live.filter(p => ids.has(p.txnId) || (!p.txnId && nums.has(p.invoice_number)));
      if (kind === 'quote') { // a deposit on a quote (Trevor, Nov 1): payment rows on the quote; the sale made from it counts them
        r.paymentsLive = mine(new Set([t.txnId]), new Set(t.number ? [t.number] : []));
        r.deposit = Math.min(r.paymentsLive.reduce((a, p) => a + cents(p.amount), 0), cents(t.total)) / 100;
      }
      if (kind === 'receipt') r.creditUsed = live.filter(p => p.method === 'credit_used' && p.txnId === t.txnId).reduce((a, p) => a + cents(p.amount), 0) / 100;
      if (kind !== 'invoice') { r.state = gone ? 'cancelled' : kind; if (gone) { r.cancelledAt = gone.date; r.cancelledTs = gone.at; } return r; }
      const ids = new Set(), nums = new Set();
      for (const c of chain(t)) {
        ids.add(c.txnId); if (c.number) nums.add(c.number);
        const q = byId.get(c.fromQuote); // the quote this invoice was made from: its deposit counts here
        if (q && q.docType === 'quote') { ids.add(q.txnId); if (q.number) nums.add(q.number); }
      }
      r.paymentsLive = mine(ids, nums);
      const latest = r.paymentsLive.filter(p => p.method !== 'credit_given').sort(newestFirst)[0];
      const sum = Math.max(0, r.paymentsLive.reduce((a, p) => a + signedCents(p), 0)); // partial payments add up; credit_given takes off
      const sumOf = m => r.paymentsLive.filter(p => p.method === m).reduce((a, p) => a + cents(p.amount), 0);
      r.movedToCredit = sumOf('credit_given') / 100; // dollars, like paid / overpaid
      r.movedText = r.movedToCredit > 0 ? 'Moved ' + usd(cents(r.movedToCredit)) + ' to store credit' : '';
      r.creditUsed = sumOf('credit_used') / 100;
      // Automatic moves ever written for THIS sale (live or undone): autoCreditRow's id index. creditUndone: staff undid the NEWEST one
      // and the sale has not been edited since that Undo (a newer 'edit' mark in editLog means a new overpay, which moves again).
      const autoRows = payments.filter(p => p.method === 'credit_given' && !p.voids && p.txnId === t.txnId);
      const newestAuto = [...autoRows].sort(newestFirst)[0];
      const undoAt = newestAuto ? payments.filter(p => p.voids === newestAuto.payment_id).map(p => p.recorded_at).sort().pop() : '';
      const editAt = ((editLog || {})[t.txnId] || []).map(e => s(e.at)).sort().pop() || '';
      r.lastEditAt = editAt; // newest 'edit' mark (ISO): History shows "Store credit due" only for an overpay from an edit after the credit release
      r.creditMoves = new Set(autoRows.map(p => p.payment_id)).size;
      r.creditUndone = !!undoAt && !(editAt > undoAt);
      r.paid = Math.min(sum, cents(t.total)) / 100;
      r.overpaid = Math.max(0, sum - cents(t.total)) / 100; // more taken than the total (an edit lowered it): Refund due
      r.paidDate = latest ? latest.date : '';
      r.paidMethod = latest ? latest.method : '';
      r.balance = Math.max(0, (cents(t.total) - sum) / 100);
      r.dueAuto = r.date ? addDays(r.date, NET_DAYS) : '';
      const custom = dues && dues[t.txnId] ? dues[t.txnId].date : '';
      r.dueIsCustom = !!custom; r.dueDate = custom || r.dueAuto;
      const next = replacedBy.get(t.txnId);
      if (next) { r.state = 'void'; r.replacedBy = next.number || next.txnId; r.balance = 0; r.overpaid = 0; return r; }
      if (gone) { r.state = 'cancelled'; r.cancelledAt = gone.date; r.cancelledTs = gone.at; r.balance = 0; return r; }
      if (r.balance <= 0) { r.state = 'paid'; return r; }
      // Trevor: money owed on invoices dated before 2026 is never tallied or flagged; it shows only on that invoice.
      if (r.date && r.date < COUNT_FROM) { r.state = 'old'; return r; }
      const left = r.dueDate ? dayNum(r.dueDate) - dayNum(today) : Infinity;
      r.daysLate = left < 0 ? -left : 0;
      r.state = left < 0 ? 'overdue' : left <= SOON_DAYS ? 'dueSoon' : 'unpaid';
      return r;
    });
  }

  // ---- Filters, sort, summary, search ----
  const byDue = (a, b) => (a.dueDate || '9').localeCompare(b.dueDate || '9') || a.number.localeCompare(b.number);
  const newest = (a, b) => (b.date || '').localeCompare(a.date || '') || b.number.localeCompare(a.number);
  const FILTERS = {
    unpaid: [r => r.state === 'unpaid' || r.state === 'dueSoon' || r.state === 'overdue', byDue],
    dueSoon: [r => r.state === 'dueSoon', byDue],
    overdue: [r => r.state === 'overdue', byDue],
    paid: [r => r.state === 'paid', byDue],
    quotes: [r => r.kind === 'quote', newest],
    allSales: [r => r.kind !== 'quote', newest],
  };
  function filter(records, name) {
    const f = FILTERS[name];
    if (!f) throw new Error('unknown filter ' + name);
    return records.filter(f[0]).sort(f[1]);
  }
  function owedSummary(records) {
    let cts = 0, overdue = 0;
    for (const r of records) {
      if (r.state === 'unpaid' || r.state === 'dueSoon' || r.state === 'overdue') cts += cents(r.balance);
      if (r.state === 'overdue') overdue++;
    }
    return { total: cts / 100, overdue };
  }
  // Every word must start a word in the record (Trevor, 2026-11-28: "MS 881" listed dozens without that saw): "ms" no longer
  // matches inside "items", nor "881" inside a longer number; a number may follow letters and letters a number ("21001" finds L21001).
  // A model typed as letters then a number ("ms 881", "ms881", "ms-881") first looks for the two together; only when no record has
  // them together does every word count on its own ("bob 548" = Bob's sale with part 548...). The space-insensitive serial still
  // matches, and 3+ digits match phone digits when nothing but a number was typed.
  // ponytail: "together" is a guess that letters + number is a model; if a name + number search ever hides wanted rows, drop the model pass.
  const charKind = c => (c >= 'a' && c <= 'z' ? 1 : c >= '0' && c <= '9' ? 2 : 0);
  function startsWord(hay, tok) {
    const k = charKind(tok[0]);
    for (let i = hay.indexOf(tok); i >= 0; i = hay.indexOf(tok, i + 1)) if (!i || !k || charKind(hay[i - 1]) !== k) return true;
    return false;
  }
  const reEsc = v => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  function search(records, query) {
    const q = s(query).toLowerCase();
    const tokens = q.split(/\s+/).filter(Boolean);
    if (!tokens.length) return records;
    const qc = q.replace(/[^a-z0-9]/g, ''), qd = /[a-z]/.test(q) ? '' : q.replace(/\D/g, '');
    const extra = r => (qc.length >= 3 && r._serialHay && r._serialHay.includes(qc)) ||
      (qd.length >= 3 && (r._ph != null ? r._ph : r.phone.replace(/\D/g, '')).includes(qd));
    // The model pass: [letters, number] pairs become one test; the other words stay as they are.
    const tests = [];
    let models = 0;
    for (let i = 0; i < tokens.length; i++) {
      const one = /^([a-z]+)-?(\d[a-z0-9]*)$/.exec(tokens[i]);
      const pair = one ? [one[1], one[2]] : /^[a-z]+$/.test(tokens[i]) && /^\d/.test(tokens[i + 1] || '') ? [tokens[i], tokens[++i]] : null;
      if (!pair) { const tok = tokens[i]; tests.push(h => startsWord(h, tok)); continue; }
      models++;
      const re = new RegExp('(?<![a-z])' + reEsc(pair[0]) + '[ -]?' + reEsc(pair[1]));
      tests.push(h => h.includes(pair[0]) && re.test(h));
    }
    if (models) {
      const tight = records.filter(r => tests.every(f => f(r._hay)));
      if (tight.length) return tight;
    }
    return records.filter(r => tokens.every(tok => startsWord(r._hay, tok)) || extra(r));
  }

  // ---- QuickBooks history (read-only; Drive "MPE QuickBooks History.json.gz") ----
  // qboRecords(json) maps once per download into History's record shape, source 'qbo', with the lowercase search strings
  // built here (a search then only calls includes()). addQbo(model, mapped, today) merges and derives the state per load.
  const QBO_TITLES = { invoice: 'Invoice', quote: 'Quote', receipt: 'Receipt' };
  function qboRecords(json) {
    const out = [], custs = new Map(((json && json.customers) || []).map(c => [s(c.id), c]));
    for (const q of (json && json.records) || []) {
      const kind = q.kind === 'invoice' || q.kind === 'quote' ? q.kind : q.kind === 'receipt' ? 'receipt' : '';
      if (!kind) continue;
      const lines = (Array.isArray(q.lines) ? q.lines : []).map(s).filter(Boolean);
      const street = lines.join(', ');
      const items = (q.items || []).map(i => ({ pn: s(i.pn), desc: s(i.desc), qty: s(i.qty), ea: money(i.ea), sub: money(i.sub),
        serials: (i.serials || []).map(x => s(x).toUpperCase()).filter(Boolean), origEa: 0, off: 0 }));
      const number = s(q.number), name = s(q.name), company = s(q.company), phone = s(q.phone), email = s(q.email);
      const r = {
        source: 'qbo', txnId: s(q.txnId) || 'qbo:' + s(q.qboId), customerId: s(q.customerId), number, docType: kind, kind, date: isoDate(q.date), time: '',
        name, company, street, addrLines: lines, city: s(q.city), region: s(q.state), zip: s(q.zip),
        addr: [street, s(q.city), s(q.state), s(q.zip)].filter(Boolean).join(', '), phone, email,
        total: money(q.total), tax: money(q.tax), fromQuote: '', items, presell: false, contactConflict: false, completedContact: null,
        qboStatus: s(q.status).toLowerCase(), qboBalance: money(q.balance), qboLedger: q.ledger && typeof q.ledger === 'object' ? q.ledger : {}, qboFailed: q.ledgerFailed && typeof q.ledgerFailed === 'object' ? q.ledgerFailed : {}, qboDue: isoDate(q.dueDate), qboExpires: isoDate(q.expires),
        draftMade: false, draftText: '', paymentsLive: [], _ph: phone.replace(/\D/g, ''),
      };
      if (kind === 'invoice') {
        r.syncToken = typeof q.syncToken === 'string' && /^\d{1,20}$/.test(q.syncToken) &&
          /^\d{1,20}$/.test(q.qboId) && r.txnId === 'qbo:' + q.qboId && /^\d{1,20}$/.test(r.customerId) &&
          number && number.length <= 100 && !/[\x00-\x1f\x7f]/.test(number) && validDay(q.date) ? q.syncToken : '';
        r.voidResult = q.voidResult;
      }
      r._qc = custs.get(r.customerId) || null; // the QuickBooks customer, for the buyer's contact fields
      r._hay = [r.txnId, number, r.date, name, company, phone, email, r.addr, s(q.total), QBO_TITLES[kind],
        ...items.flatMap(i => [i.pn, i.desc, i.serials.join(' ')])].filter(Boolean).join(' ').toLowerCase();
      r._serialHay = items.flatMap(i => i.serials).map(alnum).filter(Boolean).join(' ');
      out.push(r);
    }
    return out;
  }
  // Money owed: only an open QuickBooks invoice dated 2026-01-01 or later counts (state unpaid/dueSoon/overdue, due date = QuickBooks'
  // dueDate). Earlier ones are 'old' (never tallied, no red). Void is 'void' with no replacement.
  // Payments taken in History (Trevor, 2026-11-22): pays = this invoice's live Payments rows (txnId 'qbo:<id>'). The Mac sends each to
  // QuickBooks and lists it in the record's `ledger` ({ payment_id: amount }, written with the balance it changed). What is left =
  // QuickBooks' balance, less live payments not sent yet, plus sent payments since undone. r.qboPending: something still to send.
  function qboState(r, today, pays, request) {
    if (r.kind !== 'invoice') { r.state = r.kind; return r; }
    r.voidRequest = r.qboStatus !== 'void' && request || null;
    r.voidUncertain = r.qboStatus !== 'void' && r.voidResult?.uncertain === true;
    r.voidRefused = !r.voidUncertain && r.voidRequest && request.id === r.voidResult?.id ? s(r.voidResult.reason) : '';
    r.voidWaiting = r.voidUncertain || (!!r.voidRequest && !r.voidRefused);
    const sent = r.qboLedger || {}, liveIds = new Set((pays || []).map(p => p.payment_id));
    const notSent = (pays || []).filter(p => !(p.payment_id in sent)).reduce((a, p) => a + cents(p.amount), 0);
    const undone = Object.keys(sent).filter(id => !liveIds.has(id)).reduce((a, id) => a + cents(money(sent[id])), 0);
    const total = cents(r.total), left = Math.max(0, cents(r.qboBalance) - notSent + undone);
    r.paymentsLive = pays || []; r.qboPending = notSent > 0 || undone > 0;
    r.qboRefused = (pays || []).map(p => s((r.qboFailed || {})[p.payment_id])).find(Boolean) || ''; // why QuickBooks will not take a payment
    r.dueDate = r.qboDue || (r.date ? addDays(r.date, NET_DAYS) : '');
    r.daysLate = 0; r.paidDate = ''; r.paidMethod = '';
    if (r.qboStatus === 'void') { r.state = 'void'; r.balance = 0; r.paid = 0; return r; }
    if (left <= 0) { r.state = 'paid'; r.balance = 0; r.paid = r.total; return r; }
    r.balance = left / 100; r.paid = Math.max(0, (total - left) / 100);
    if (r.date && r.date < COUNT_FROM) { r.state = 'old'; return r; }
    const days = r.dueDate ? dayNum(r.dueDate) - dayNum(today) : Infinity;
    r.daysLate = days < 0 ? -days : 0;
    r.state = days < 0 ? 'overdue' : days <= SOON_DAYS ? 'dueSoon' : 'unpaid';
    return r;
  }
  // A counter document made before Oct 31 is on the sheet AND in QuickBooks with the same number: keep the sheet one, but an owing
  // sheet invoice takes QuickBooks' payments (Trevor, Nov 1: paid in QuickBooks showed red). Many counter "invoices" went to
  // QuickBooks as a paid sales receipt with the same number: that receipt marks the invoice paid and is not shown twice.
  // Copies, so a re-merge starts clean. A QuickBooks document that is the copy of a register serial sale (addQboBuyers) is left out, unless it
  // still has money owing or the sale is an owing invoice (the number-based payment logic below keeps those).
  const OWING = new Set(['unpaid', 'dueSoon', 'overdue', 'old']);
  function mergeQbo(sheet, mapped, today, payments, requests = {}) {
    today = todayIso(today);
    const pays = new Map(); // QuickBooks invoice txnId -> its live Payments rows
    for (const p of livePayments(payments || [])) if (p.txnId.startsWith('qbo:')) (pays.get(p.txnId) || pays.set(p.txnId, []).get(p.txnId)).push(p);
    const key = r => r.kind + '|' + s(r.number).toLowerCase();
    const have = new Set(sheet.filter(r => r.number).map(key));
    const qInv = new Map(), qRcpt = new Map(), receiptMatches = new Set();
    const invoiceIds = new Set(), invoiceNumbers = new Set(), duplicates = new Set(), duplicateNumbers = new Set();
    for (const r of mapped) {
      const n = s(r.number).toLowerCase();
      if (r.kind === 'invoice') {
        if (invoiceIds.has(r.txnId)) duplicates.add(r.txnId);
        invoiceIds.add(r.txnId);
        if (!n || invoiceNumbers.has(n)) duplicateNumbers.add(n);
        invoiceNumbers.add(n);
      }
      // Void copies still count for duplicate checks, but can neither settle a sale nor mask a real payment.
      if (!n || r.qboStatus === 'void') continue;
      if (r.kind === 'invoice') qInv.set(n, r);
      if (r.kind === 'receipt') qRcpt.set(n, r);
    }
    const hidden = addQboBuyers(sheet, mapped);
    const merged = sheet.map(r => {
      if (r.kind !== 'invoice' || !OWING.has(r.state) || !r.number) return r;
      const n = s(r.number).toLowerCase(), q = qInv.get(n) || qRcpt.get(n);
      if (!q || q.kind === 'receipt') receiptMatches.add(n); // Hide matching void receipts even if no live receipt remains.
      if (!q) return r;
      const left = Math.max(0, cents(q.qboBalance));
      if (q.kind === 'receipt' || q.qboStatus === 'paid' || left <= 0)
        return { ...r, state: 'paid', paidInQbo: true, balance: 0, paid: r.total, daysLate: 0 };
      if (left >= cents(r.balance) || cents(q.total) !== cents(r.total)) return r; // part paid: only the same document (same total)
      return { ...r, paidInQbo: true, balance: left / 100, paid: Math.max(0, (cents(r.total) - left) / 100) };
    });
    const extra = [];
    for (const r of mapped) if (!hidden.has(r) && !(r.number && have.has(key(r)))) {
      const n = s(r.number).toLowerCase();
      if (r.kind === 'receipt' && receiptMatches.has(n) && (r.qboStatus === 'void' || qRcpt.get(n) === r)) continue;
      if (r.kind === 'invoice') r.duplicateInvoice = duplicates.has(r.txnId) || duplicateNumbers.has(n);
      extra.push(qboState(r, today, pays.get(r.txnId), requests[r.txnId]));
    }
    return merged.concat(extra);
  }
  // "QuickBooks buyer": a register sale (not a quote) with no buyer, or the Jana Yamashiro placeholder, whose serial (uppercase letters and
  // digits, 4+ characters; any spacing, dashes or dots; any case) is in a QuickBooks invoice or receipt line (never an estimate) gets
  // r.qboBuyer = { name, customerId, sure, fill } and that name in its search text. Nothing is written here: the History page saves
  // `fill` into the sale on a person's press. Several documents are fine when they are one customer; several customers are told apart by the
  // sale's total (to the cent) within 3 days, else nobody. sure = the nearest matching document is within 3 days of the sale, or within 14 days with the same total.
  // fill = { company, name, phone, email, street, city, region, zip } laid out so customerKey(...) equals the key customerGroups gives that
  // QuickBooks customer. Each document's descriptions are squashed once (cached on the mapped record); idempotent on re-merge.
  const PLACEHOLDER_BUYER = 'jana yamashiro';
  // "Jana Yamashiro" or QuickBooks' "Yamashiro, Jana": the stand-in, never a buyer.
  const isJana = v => s(v).toLowerCase().split(/[^a-z]+/).filter(Boolean).sort().join(' ') === 'jana yamashiro';
  const snKey = v => s(v).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const dayGap = (a, b) => (a && b ? Math.abs(dayNum(a) - dayNum(b)) : Infinity);
  // Does key k (squashed) at p in q's squashed text sit in the original description not inside a longer number? A digit-led key may not
  // follow a digit, and no letter or digit may follow the key.
  function okAt(q, k, p) {
    const sq = q._sq, d = s(q.items[sq.slice(0, p).split('|').length - 1].desc).toUpperCase(), start = p - sq.lastIndexOf('|', p - 1) - 1;
    let a = 0, n = -1;
    for (; a < d.length; a++) if (/[A-Z0-9]/.test(d[a]) && ++n === start) break;
    let e = a;
    for (let left = k.length - 1; left && e < d.length; e++) if (/[A-Z0-9]/.test(d[e + 1])) left--; // stops at the end of the text
    return !((/\d/.test(k[0]) && /\d/.test(d[a - 1] || '')) || /[A-Z0-9]/.test(d[e + 1] || ''));
  }
  // One search index per download (cached on the mapped array): every searchable document's squashed descriptions in one string, so a
  // serial is one indexOf over it; plus exported serial -> documents. hits caches key -> documents so a re-merge searches nothing.
  const qboIdx = new WeakMap();
  function qboIndex(mapped) {
    let x = qboIdx.get(mapped);
    if (x && x.n === mapped.length) return x;
    const cand = mapped.filter(q => q.kind !== 'quote' && q.qboStatus !== 'void'); // Jana documents stay in: they carry a sale but name nobody (q._jana; Trevor, Nov 6)
    const offs = [], by = new Map();
    let big = '';
    for (const q of cand) {
      if (q._sq == null) { q._sq = q.items.map(i => snKey(i.desc)).join('|'); q._jana = isJana(q.company || q.name); }
      offs.push(big.length); big += q._sq + '\n';
      for (const i of q.items) for (const v of i.serials) { const k = snKey(v); if (k.length >= 4) { if (!by.has(k)) by.set(k, new Set()); by.get(k).add(q); } }
    }
    qboIdx.set(mapped, x = { n: mapped.length, cand, big, offs, by, hits: new Map() });
    return x;
  }
  function qboDocs(x, k) {
    let h = x.hits.get(k);
    if (h) return h;
    h = new Set(x.by.get(k));
    for (let p = x.big.indexOf(k); p >= 0; p = x.big.indexOf(k, p + 1)) {
      let lo = 0, hi = x.offs.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (x.offs[mid] <= p) lo = mid; else hi = mid - 1; }
      const q = x.cand[lo];
      if (!h.has(q) && p - x.offs[lo] + k.length <= q._sq.length && okAt(q, k, p - x.offs[lo])) h.add(q);
    }
    x.hits.set(k, h);
    return h;
  }
  // The customer's own profile address first (what QuickBooks shows as the customer's address); the document's only when the customer
  // has none and the document has a city. The document's free-form block is never used as the street when a profile address exists.
  function qboFill(q) {
    const c = q._qc, co = c ? s(c.company) : s(q.company);
    const mine = c ? { name: co ? [s(c.given), s(c.family)].filter(Boolean).join(' ') : s(c.name), phone: s(c.phone || c.mobile), email: s(c.email || q.email) }
      : { name: s(q.name), phone: s(q.phone), email: s(q.email) };
    const cl = c && Array.isArray(c.lines) ? c.lines.map(s).filter(Boolean).join(', ') : '';
    const addr = c && (cl || s(c.city) || s(c.state) || s(c.zip)) ? { street: cl, city: s(c.city), region: s(c.state), zip: s(c.zip) }
      : q.city ? { street: q.street, city: q.city, region: s(q.region), zip: q.zip } : { street: '', city: '', region: '', zip: '' };
    return { company: co, ...mine, ...addr };
  }
  // W3d: every register serial sale (receipt or invoice, live, 4+ character serial) also gets r.inQbo and r.qboCopy. A document carrying a serial
  // vouches (inQbo), per serial, for only the nearest-dated live sale sharing that serial among those it is in window for: inQbo = a carrying
  // document dated no earlier than 3 days before the sale (any total), so one document with two serials can vouch for two sales; qboCopy = one dated from 3 days before to 14 days after the sale with a total within 5 cents (tax rounding). Returns the copies mergeQbo leaves out
  // (at most one per sale, one sale per document: the nearest-dated; nearest date then total); the number joins the sale's search text.
  const snKeys = r => [...new Set(r.items.flatMap(i => i.serials).map(snKey).filter(k => k.length >= 4))];
  const isSerialSale = (r, keys = snKeys(r)) => r.source !== 'qbo' && (r.kind === 'receipt' || r.kind === 'invoice') && r.state !== 'cancelled' && r.state !== 'void' && keys.length > 0;
  // The week check: the newest day D (a serial sale with inQbo) where at least half of the serial sales dated D-6..D have inQbo (one unit
  // typed in early must not move it); '' when none. qboWeek = that 7 day span's counts; qboMissing = every serial sale not inQbo up to D, newest first.
  function qboEnteredThrough(records) {
    const day = new Map(); // date -> [serial sales, with inQbo]
    for (const r of records) if (r.date && isSerialSale(r)) { const c = day.get(r.date) || day.set(r.date, [0, 0]).get(r.date); c[0]++; if (r.inQbo) c[1]++; }
    for (const d of [...day.keys()].filter(d => day.get(d)[1]).sort().reverse()) {
      let n = 0, q = 0;
      for (let k = 0; k < 7; k++) { const c = day.get(addDays(d, -k)); if (c) { n += c[0]; q += c[1]; } }
      if (q * 2 >= n) return d;
    }
    return '';
  }
  function qboWeek(records) {
    const to = qboEnteredThrough(records);
    if (!to) return null;
    const from = addDays(to, -6), wk = records.filter(r => r.date >= from && r.date <= to && isSerialSale(r));
    return { from, to, sold: wk.length, missing: wk.filter(r => !r.inQbo).length };
  }
  function qboMissing(records) {
    const end = qboEnteredThrough(records);
    return end ? records.filter(r => !r.inQbo && r.date && r.date <= end && isSerialSale(r)).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)) : [];
  }
  function addQboBuyers(sheet, mapped) {
    const x = qboIndex(mapped), cand = x.cand, twins = new Map(), hidden = new Set(), serial = new Map(), owner = new Map(), claim = new Map(); // twins: serial key -> txnIds of the live register sales carrying it
    for (const r of sheet) if (r.source !== 'qbo' && r.kind !== 'quote' && r.state !== 'cancelled' && r.state !== 'void')
      for (const i of r.items) for (const v of i.serials) { const k = snKey(v); if (!twins.has(k)) twins.set(k, new Set()); twins.get(k).add(r.txnId); }
    for (const r of sheet) {
      if (r._hayBase == null) r._hayBase = r._hay;
      r._hay = r._hayBase;
      r.qboBuyer = null; r.inQbo = r.qboCopy = false;
      if (r.source === 'qbo' || r.kind === 'quote' || !cand.length) continue;
      const keys = snKeys(r);
      if (!keys.length) continue;
      const all = new Set(); // the same QuickBooks document may hold several of the sale's serials
      const sale = isSerialSale(r, keys);
      for (const k of keys) for (const q of qboDocs(x, k)) {
        all.add(q);
        if (sale && q.date && r.date && dayNum(q.date) - dayNum(r.date) >= -3) { // inQbo: per (document, serial) the nearest-dated sale in window
          const m = claim.get(q) || claim.set(q, new Map()).get(q), g = dayGap(q.date, r.date), c = m.get(k);
          if (!c || g < c.g) m.set(k, { r, g });
        }
      }
      if (sale) {
        serial.set(r, { all, keys });
        for (const q of all) { const g = dayGap(q.date, r.date), c = owner.get(q); if (!c || g < c.g) owner.set(q, { r, g }); }
      }
      // An entered buyer stays, unless it is only a name jotted to find the sale (no phone, email or address; Trevor, 2026-11-17):
      // then QuickBooks still names the buyer, and it is sure only when every jotted word is in the QuickBooks name.
      const noBuyer = [r.name, r.company].filter(Boolean).every(x => x.toLowerCase() === PLACEHOLDER_BUYER);
      if (!noBuyer && (s(r.phone) || s(r.email) || s(r.street) || s(r.city))) continue;
      const hit = new Set([...all].filter(q => !q._jana)); // Jana documents name nobody
      const byCust = new Map(); // customer id (or the document itself) -> its matching documents
      for (const q of hit) { const id = q.customerId || q.txnId; byCust.set(id, (byCust.get(id) || []).concat(q)); }
      const fits = [...byCust.values()].filter(ds => ds.some(q => cents(q.total) === cents(r.total) && dayGap(q.date, r.date) <= 3));
      const docs = byCust.size === 1 ? [...byCust.values()][0] : fits.length === 1 ? fits[0] : null;
      if (!docs) continue;
      const q = docs.reduce((a, b) => (dayGap(b.date, r.date) < dayGap(a.date, r.date) ? b : a)), name = q.company || q.name;
      if (!name) continue;
      // sure: a unit rung up twice at the register is never sure
      const wordsOf = v => s(v).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean), qWords = new Set(wordsOf(q.name + ' ' + q.company));
      const jotFits = noBuyer || wordsOf(r.name + ' ' + r.company).every(w => qWords.has(w));
      r.qboBuyer = { name, customerId: q.customerId, sure: jotFits && !keys.some(k => twins.has(k) && twins.get(k).size > 1) && (dayGap(q.date, r.date) <= 3 || (dayGap(q.date, r.date) <= 14 && cents(q.total) === cents(r.total))), fill: qboFill(q) };
      r._hay += ' ' + name.toLowerCase();
    }
    for (const [r, { all, keys }] of serial) {
      const mine = [...all].filter(q => owner.get(q).r === r), owes = r.kind === 'invoice' && (OWING.has(r.state) || r.qboBuyer); // an invoice with a matched buyer keeps its document: only receipts join the QuickBooks customer
      const off = q => (q.date && r.date ? dayNum(q.date) - dayNum(r.date) : NaN); // days after the sale
      r.inQbo = keys.some(k => [...qboDocs(x, k)].some(q => claim.has(q) && claim.get(q).has(k) && claim.get(q).get(k).r === r));
      const copies = mine.filter(q => off(q) >= -3 && off(q) <= 14 && Math.abs(cents(q.total) - cents(r.total)) <= 5)
        .sort((a, b) => dayGap(a.date, r.date) - dayGap(b.date, r.date) || Math.abs(cents(a.total) - cents(r.total)) - Math.abs(cents(b.total) - cents(r.total)));
      r.qboCopy = copies.length > 0;
      const q = copies[0];
      if (q && !owes && !(q.kind === 'invoice' && q.qboStatus !== 'paid' && cents(q.qboBalance) > 0)) {
        hidden.add(q);
        if (q.number) r._hay += ' ' + s(q.number).toLowerCase();
      }
    }
    return hidden;
  }

  // ---- Customers ----
  const CUSTOMER_COLUMNS = Object.freeze(['Company', 'Contact', 'Phone', 'Email', 'Street', 'City', 'State', 'Zip', 'Added', 'QBO Id', 'Memo']);
  // K "Memo": the shop's private note on a customer, written only by History's Edit (never printed, emailed or sent to QuickBooks).
  // A History row always fills K; a cleared memo is written as MEMO_NONE, because Sheets drops a blank last cell and a row without K
  // (the register's) must not clear it. The memo is the one on the newest row that has K.
  const MEMO_NONE = '-';
  // The register's customer key (POS/index.html custIndex(): 'p:' + phone digits, a leading 1 dropped, + '|' + lowercased company-or-name).
  // Copied, not shared: if the register's rule changes, change this too.
  const digits10 = v => s(v).replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  const customerKey = (phone, company, name) => { const pd = digits10(phone); return (pd ? 'p:' + pd : '') + '|' + s(company || name).toLowerCase(); };
  // "Added" as the register writes it (new Date().toLocaleString(), en-US), read in the shop's own time zone.
  const addedText = now => new Date(now == null ? Date.now() : now).toLocaleString('en-US', { timeZone: 'Pacific/Honolulu' });
  // One Customers-tab row from the edit form: the 9 register columns + J. J is the QuickBooks id when the customer has one. A customer
  // with no QuickBooks id has J blank, except when the edit changes its register key (phone or company): then J holds the customer's
  // own group id ('k:' + old key, from buildCustomers) so the edited row stays with the same customer and its records.
  // f.memo (only when this app reads column K) adds K.
  function buildCustomerRow(f, ref, now) {
    const row = [f.company, f.name, f.phone, f.email, f.street, f.city, f.region, f.zip].map(s);
    if (!row[0] && !row[1]) throw new Error('A customer needs a name or a company');
    const out = [...row, addedText(now), s(ref)];
    if (f.memo !== undefined) out.push(s(f.memo) || MEMO_NONE);
    return out;
  }
  // Rows (the tab, header allowed) -> { company, name, phone, email, street, city, region, zip, added (ISO), qboId, order }.
  function parseCustomerRows(rows) {
    const out = [];
    (rows || []).forEach((r, order) => {
      if (!r || (order === 0 && s(r[0]).toLowerCase() === 'company') || !(s(r[0]) || s(r[1]))) return;
      out.push({ company: s(r[0]), name: s(r[1]), phone: s(r[2]), email: s(r[3]), street: s(r[4]), city: s(r[5]), region: s(r[6]), zip: s(r[7]),
        added: isoDate(r[8]), ref: s(r[9]), memo: s(r[10]) ? (s(r[10]) === MEMO_NONE ? '' : s(r[10])) : null, order });
    });
    return out;
  }
  // customerPeople(rows newest first [{ name, phone, email }], company) -> the customer's people, newest first (Trevor, 2026-12-08,
  // report dde9e85d). Each Customers-tab row the register or History writes for one customer holds one person, so a sale saved
  // with a new name typed over the autofilled one adds that person. Same name (any case) = same person, the newest phone and email
  // win. A row whose name is blank or the company is an inbox (AP), kept only when its phone or email is not already a named
  // person's. Comma-typed emails stay with their row. named(people) counts real people: inboxes never count.
  // A row whose Contact starts with PERSON_GONE removes that person (or inbox, by its phone and email) from the list; a newer row
  // with the same name brings them back. Such a row never names or fills the customer (personGone).
  const PERSON_GONE = '(removed)';
  const personGone = name => s(name).toLowerCase().startsWith(PERSON_GONE);
  function customerPeople(rows, company) {
    const co = s(company).toLowerCase(), out = [], seen = new Map();
    const dig = v => s(v).replace(/\D/g, '');
    for (const r of rows || []) {
      let name = s(r && r.name);
      const gone = personGone(name);
      if (gone) name = s(name.slice(PERSON_GONE.length));
      if (name.toLowerCase() === co) name = '';
      const phone = s(r && r.phone), email = s(r && r.email);
      if (!name && !phone && !email) continue;
      const id = name ? 'n:' + name.toLowerCase() : 'x:' + dig(phone) + '|' + email.toLowerCase();
      if (seen.has(id)) continue;
      if (gone) { seen.set(id, null); continue; }
      const p = { name, phone, email };
      seen.set(id, p); out.push(p);
    }
    // An inbox line that only repeats a named person's phone or email is that person, not a second contact.
    const taken = new Set(out.filter(p => p.name).flatMap(p => [p.phone && 'p' + dig(p.phone), p.email && 'e' + p.email.toLowerCase()]).filter(Boolean));
    return out.filter(p => p.name || !((p.phone && taken.has('p' + dig(p.phone))) || (p.email && taken.has('e' + p.email.toLowerCase())) || (!p.email && !p.phone)));
  }
  const namedPeople = people => (people || []).filter(p => p.name);
  const newerRow = (a, b) => (b.added > a.added || (b.added === a.added && b.order > a.order) ? b : a);
  const joinAddr = c => [c.street, [c.city, c.region, c.zip].filter(Boolean).join(' ')].filter(Boolean).join(', '); // display only
  // qbo: the file's customers array; sheetRows: Customers tab rows; records: model.records (QuickBooks merged in, states derived).
  // Returns customers, newest activity first: contact fields, addr (display), balance / overdue (owed rule), records (unsorted), edited.
  // The grouping both buildCustomers and store credit use: QuickBooks customers, then Customers-tab rows with J (renames), then
  // rows without J. alias: register key -> group ({ id: 'q:<id>' | 'k:<key>' }).
  function customerGroups(qbo, sheetRows) {
    const groups = new Map(), alias = new Map();
    const make = (id, qboId) => { let g = groups.get(id); if (!g) { g = { id, qboId, q: null, rows: [], records: [] }; groups.set(id, g); } return g; };
    const claim = (key, g) => { if (key !== '|' && !alias.has(key)) alias.set(key, g); return g; };
    const byKey = key => alias.get(key) || claim(key, make('k:' + key, ''));
    for (const q of qbo || []) {
      const id = s(q.id);
      if (!id) continue;
      const g = make('q:' + id, id);
      g.q = q;
      claim(customerKey(q.phone || q.mobile, q.company, q.name), g);
    }
    const sheet = parseCustomerRows(sheetRows);
    for (const row of sheet) if (row.ref) {
      const own = row.ref.startsWith('k:'); // a customer with no QuickBooks id, edited to a new key
      const g = make(own ? row.ref : 'q:' + row.ref, own ? '' : row.ref);
      g.rows.push(row);
      claim(customerKey(row.phone, row.company, row.name), g);
      if (own) claim(row.ref.slice(2), g);
    }
    for (const row of sheet) if (!row.ref) {
      const key = customerKey(row.phone, row.company, row.name);
      if (key !== '|') byKey(key).rows.push(row);
    }
    return { groups, alias, make, byKey };
  }
  function buildCustomers({ qbo, sheetRows, records }) {
    const { groups, make, byKey } = customerGroups(qbo, sheetRows);
    const qLines = q => (Array.isArray(q.lines) ? q.lines : []).map(s).filter(Boolean);
    for (const r of records || []) {
      const cid = r.source === 'qbo' ? s(r.customerId) : r.kind === 'receipt' && r.qboBuyer ? s(r.qboBuyer.customerId) : ''; // W3b: a matched register sale joins that customer
      if (cid) { make('q:' + cid, cid).records.push(r); continue; }
      if (s(r.name).toLowerCase() === PLACEHOLDER_BUYER && !s(r.company) && !s(r.phone)) continue; // the placeholder buyer is nobody's customer
      const key = customerKey(r.phone, r.company, r.name);
      if (key !== '|') byKey(key).records.push(r);
    }
    const out = [];
    for (const g of groups.values()) {
      let last = '', seen = null, buyer = null;
      for (const r of g.records) {
        if (r.date > last) last = r.date;
        if (r.source !== 'qbo' && r.qboBuyer) { buyer = buyer || r.qboBuyer; continue; } // its own contact is the placeholder: never names a customer
        if (!seen || (r.date || '') > (seen.date || '')) seen = r;
      }
      const real = g.rows.filter(x => !personGone(x.name)), row = real.length ? real.reduce(newerRow) : null; // a removal row never fills the customer
      for (const r of g.rows) if (r.added > last) last = r.added;
      const q = g.q;
      const memoRows = g.rows.filter(x => x.memo !== null), memo = memoRows.length ? memoRows.reduce(newerRow).memo : '';
      const from = row || (q && { company: s(q.company), name: [s(q.given), s(q.family)].filter(Boolean).join(' ') || (s(q.company) ? '' : s(q.name)),
        phone: s(q.phone || q.mobile), email: s(q.email), street: qLines(q).join(', '), city: s(q.city), region: s(q.state), zip: s(q.zip) })
        || (seen && { company: seen.company, name: seen.name, phone: seen.phone, email: seen.email, street: seen.street, city: seen.city,
          region: s(seen.region) || '', zip: seen.zip }) || (buyer && { name: s(buyer.name) }) || {};
      if (!(s(from.company) || s(from.name))) continue; // nothing to call it by
      const qPerson = q && { name: [s(q.given), s(q.family)].filter(Boolean).join(' '), phone: s(q.phone || q.mobile), email: s(q.email) };
      const people = customerPeople(g.rows.slice().sort((a, b) => (newerRow(a, b) === a ? -1 : 1)).concat(qPerson ? [qPerson] : []), from.company);
      const lead = s(from.company) && namedPeople(people)[0]; // a company's contact is its most recent named person (the newest row may be an inbox)
      const c = { id: g.id, txnId: g.id, qboId: g.qboId, company: s(from.company), name: lead ? lead.name : s(from.name), phone: lead ? lead.phone : s(from.phone), email: lead ? lead.email : s(from.email), people,
        street: s(from.street), city: s(from.city), region: s(from.region), zip: s(from.zip), memo, edited: !!row, inactive: !!(q && q.active === false),
        last, count: g.records.length, records: g.records };
      const owed = owedSummary(g.records);
      c.balance = owed.total; c.overdue = owed.overdue;
      c.addr = joinAddr(c);
      c._hay = [c.company, c.name, c.phone, c.email, c.memo, ...(q ? [q.name, q.company, q.given, q.family, q.phone, q.mobile, q.email] : []),
        ...g.rows.flatMap(x => [x.company, x.name, x.phone, x.email])].map(s).filter(Boolean).join(' ').toLowerCase();
      c._ph = [c.phone, q && q.phone, q && q.mobile, ...g.rows.map(x => x.phone)].map(digits10).filter(Boolean).join(' ');
      out.push(c);
    }
    return out.sort((a, b) => lt(b.last, a.last) || lt((a.company || a.name).toLowerCase(), (b.company || b.name).toLowerCase()));
  }
  const lt = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  // ---- Store credit (Payments methods credit_given / credit_used; column K = owner; the balance is never stored) ----
  // ctx everywhere below: the same { qbo, sheetRows } object History passes to buildCustomers (optional; without it no renames resolve).
  const aliasMemo = new WeakMap();
  const aliasOf = ctx => {
    if (!ctx || typeof ctx !== 'object') return new Map();
    if (!aliasMemo.has(ctx)) aliasMemo.set(ctx, customerGroups(ctx.qbo, ctx.sheetRows).alias);
    return aliasMemo.get(ctx);
  };
  // A stored K read today: a register key that a QuickBooks customer or a Customers-tab rename has since claimed moves to that group.
  const resolveCredit = (k, ctx) => { k = s(k); const g = k.startsWith('k:') && aliasOf(ctx).get(k.slice(2)); return g ? g.id : k; };
  // creditKey(who, ctx) -> column K for a customer, '' when there is none. who: a customer (buildCustomers), a record, or the register's
  // fields ({ qboId | customerId, phone, company, name }). QuickBooks id -> 'q:<id>'; else the register key through the same alias map
  // as buildCustomers, so the value equals that customer's buildCustomers id. Blank buyer or the Jana placeholder -> ''.
  // History and the register call only this.
  function creditKey(who, ctx) {
    const w = who || {}, qid = s(w.qboId || w.customerId);
    if (qid) return 'q:' + qid;
    if (!(s(w.name) || s(w.company)) || isPlaceholderBuyer(w)) return '';
    const key = customerKey(w.phone, w.company, w.name), g = aliasOf(ctx).get(key);
    return g ? g.id : 'k:' + key;
  }
  // creditBalances(paymentRows, records, ctx) -> { [creditKey]: cents }: live credit_given minus live credit_used per owner. Negative =
  // overdrawn (show "Credit overdrawn -$X"). a cancelled sale undoes all it did to credit (its credit_used comes back, its automatic credit_given drops): its txnId has a cancel
  // mark, or it is a live payment of a cancelled record (records: derived, optional; this covers a cancelled replacement invoice).
  // A void (replaced) invoice passes its payments to its replacement, so credit used on it stays spent there: nothing counts twice.
  function creditBalances(rows, records, ctx) {
    const live = livePayments(paymentRows(rows).filter(o => CREDIT[o.method]));
    const gone = cancelledIds(rows), back = new Set();
    for (const r of records || []) if (r.state === 'cancelled') {
      gone.add(r.txnId);
      for (const p of r.paymentsLive || []) back.add(p.payment_id);
    }
    const out = {};
    for (const p of live) {
      const k = resolveCredit(p.customer, ctx);
      if (!k || back.has(p.payment_id) || gone.has(p.txnId)) continue; // Give credit rows have no txnId and always count
      out[k] = (out[k] || 0) + (p.method === 'credit_given' ? 1 : -1) * cents(p.amount);
    }
    return out;
  }
  // creditCap(freshRows, key, dueCents, records, ctx) -> the most credit_used cents allowed now: min(balance, amount due), never below 0.
  const creditCap = (rows, key, dueCents, records, ctx) =>
    Math.max(0, Math.min(creditBalances(rows, records, ctx)[resolveCredit(key, ctx)] || 0, Math.round(Number(dueCents) || 0)));
  // autoCreditRow(record, overpaidCents, customerKey, now, place) -> the automatic credit_given row for an edit that overpaid a sale, or
  // null (nothing over, or no customer). record: derived from fresh rows AFTER the save. Fixed id credit_<txnId>, so two registers
  // write it once; a later edit that overpays again gets credit_<txnId>_2, _3... (record.creditMoves), so it is not lost.
  function autoCreditRow(record, overpaidCents, key, now, place) {
    const c = Math.round(Number(overpaidCents) || 0);
    if (!(c > 0) || !s(key) || !record || !s(record.txnId)) return null;
    const n = record.creditMoves || 0;
    return buildPaymentRow({ payment_id: 'credit_' + record.txnId + (n ? '_' + (n + 1) : ''), invoice_number: record.number, txnId: record.txnId,
      amount: c / 100, method: 'credit_given', note: 'Overpaid after edit of ' + (s(record.number) || record.txnId), place, customer: key }, now);
  }
  // creditUseRow(sale, amountCents, customerKey, now, place) -> one credit_used row paying sale ({ txnId, number, kind }). A receipt
  // (the register) gets the fixed id credit_used_<receipt txnId>; an invoice (History Take payment) a new id each time. Cap it first (creditCap).
  function creditUseRow(sale, amountCents, key, now, place) {
    const receipt = sale.kind !== 'invoice' && sale.kind !== 'quote', at = Date.parse((now ? new Date(now) : new Date()).toISOString());
    return buildPaymentRow({ payment_id: receipt ? 'credit_used_' + s(sale.txnId) : newPaymentId(at).replace(/^pay_/, 'credit_used_'),
      invoice_number: sale.number, txnId: sale.txnId, amount: Math.round(Number(amountCents) || 0) / 100, method: 'credit_used',
      note: 'Store credit', place, customer: key }, now);
  }
  // pendingCreditMoves(records, ctx) -> [{ record, key, cents }]: sales that show Refund due, now have a customer and were never undone
  // by staff. History writes autoCreditRow for each on load (the retry when the credit row failed or the customer came later).
  const pendingCreditMoves = (records, ctx) => (records || []).flatMap(r => {
    if (r.kind !== 'invoice' || r.source === 'qbo' || r.state === 'void' || r.state === 'cancelled' || r.creditUndone) return [];
    const c = cents(r.overpaid || 0), key = c > 0 ? creditKey(r, ctx) : '';
    return key ? [{ record: r, key, cents: c }] : [];
  });

  // One call for the page: rows in, ready model out. displayRows: optional (defaults to the page's
  // MPETransactionContact.displayRows) so CUSTOMER_UPDATE fixes and conflict flags match History.
  async function create({ txnRows, paymentRows, drafts, today, displayRows, yKnown }) {
    const owner = typeof globalThis === 'object' ? globalThis.MPETransactionContact : null;
    const fn = displayRows || (owner && owner.displayRows && (rows => owner.displayRows(rows)));
    let rows = txnRows, states = null;
    if (fn) { const d = await fn(txnRows); rows = d.rows; states = d.states; }
    const marks = parseMarks(paymentRows), payments = parsePayments(paymentRows);
    const records = derive(parseTransactions(rows, states, { yKnown: yKnown !== false }), payments, today, drafts, marks.cancels, marks.editLog, marks.dues, marks.orderNotes, marks.dates);
    const model = {
      records,
      list: (name, query) => search(filter(model.records, name), query),
      owedSummary: () => owedSummary(model.records),
      search: q => search(model.records, q),
      // Merge mapped QuickBooks records (qboRecords) in; model.records is a new array afterwards.
      addQbo(mapped, now) { model.records = mergeQbo(records, mapped || [], now || today, payments, marks.qboVoids); return model.records; },
    };
    return model;
  }

  // ---- Missing info (F02): register sales that sold a serial-numbered item but lack a buyer or one contact field. Read-only; writes nothing.
  // field: 'any' | 'name' | 'phone' | 'address' | 'email'. Quotes, void/cancelled and QuickBooks-only records never qualify.
  // A name is missing when name and company are blank, or the register's stand-in buyer (D10) with no company or phone.
  const isPlaceholderBuyer = r => isJana(r.name) && !s(r.company) && !s(r.phone); // also "Yamashiro, Jana" (X11)
  const MISSING_TESTS = {
    name: r => isPlaceholderBuyer(r) || !(s(r.name) || s(r.company)),
    phone: r => !s(r.phone), email: r => !s(r.email), address: r => !s(r.street) && !s(r.city),
  };
  function missingInfo(records, field) {
    const tests = field && MISSING_TESTS[field] ? [MISSING_TESTS[field]] : Object.values(MISSING_TESTS);
    return records.filter(r => r.source !== 'qbo' && r.kind !== 'quote' && r.state !== 'void' && r.state !== 'cancelled'
      && (r.items || []).some(i => (i.serials || []).some(x => s(x))) && tests.some(t => t(r)));
  }
  // F04 / C4: "Emailed <date>, changed since". Returns the email's date (YYYY-MM-DD) when the newest edit is newer than the newest email_sent, else ''.
  // Full recorded_at on both sides: compare them. Either side date-only (older marks): changed only if the edit's date is later than the email's.
  // Ties, missing marks, an email_draft alone and any malformed time or date: no label. Marks keyed by the old document number still count.
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  function emailedChangedSince(r, marks) {
    const m = marks || {}, keys = [r.txnId, r.number].filter(Boolean);
    const pick = (src) => keys.flatMap(k => (src && src[k]) || []);
    const sent = pick(m.log).filter(e => e.kind === 'email_sent').map(e => ({ at: s(e.at), date: s(e.date) || s(e.at).slice(0, 10) }));
    if (!sent.length) for (const k of keys) if (m.sent && m.sent[k]) sent.push({ at: '', date: s(m.sent[k]) }); // legacy: date only
    const edits = pick(m.before).map(e => ({ at: s(e.at), date: s(e.date) || s(e.at).slice(0, 10) }));
    for (const k of keys) if (m.edits && m.edits[k]) edits.push({ at: '', date: s(m.edits[k]) });
    if (!sent.length || !edits.length) return '';
    const bad = e => (e.at && Number.isNaN(Date.parse(e.at))) || !DAY.test(e.date);
    if (sent.some(bad) || edits.some(bad)) return '';
    const newest = list => list.reduce((a, b) => (!a || (a.at && b.at ? Date.parse(b.at) > Date.parse(a.at) : b.date > a.date) ? b : a), null);
    const mail = newest(sent), edit = newest(edits);
    const changed = mail.at && edit.at ? Date.parse(edit.at) > Date.parse(mail.at) : edit.date > mail.date;
    return changed ? mail.date : '';
  }
  // ---- Item edits in History (F03, C3 money; integer cents) ----
  const usd = c => '$' + (Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const liveCents = r => (r.paymentsLive || []).reduce((a, p) => a + signedCents(p), 0);
  // The panel's line for an invoice that took more than its total: 'Store credit due $X' (plus ' · add a customer' with no buyer), else ''.
  // Trevor (Nov 5): never "refund"; an overpayment is store credit.
  const refundDue = r => (r && r.kind === 'invoice' && r.state !== 'void' && r.state !== 'cancelled' && cents(r.overpaid || 0) > 0
    ? 'Store credit due ' + usd(cents(r.overpaid)) + ((s(r.company) || s(r.name)) && !isPlaceholderBuyer(r) ? '' : ' · add a customer') : '');
  // The Editing bar's money line for record (as loaded, before the edit) at a new total. Paid before the edit is the record's own paid
  // (QuickBooks-recognized paid included) plus anything already over the total (R7); it is never recomputed from the new total.
  // Returns { kind, cents, text }. Overpaid (D18): kind 'credit', "Becomes store credit $X" when there is a customer, else
  // "Add a customer to keep $X as credit" (needsCustomer: true; saved that way the panel shows refundDue's "Refund due $X").
  // customer: the fields the edit's customer editor holds now (optional; defaults to the record's own buyer).
  function editMoney(r, newTotalCents, originalTotalCents, customer) {
    const now = Math.round(Number(newTotalCents)), was = Number.isFinite(Number(originalTotalCents)) ? Math.round(Number(originalTotalCents)) : cents(r.total);
    if (!Number.isFinite(now)) return { kind: 'unknown', cents: 0, text: '' };
    if (r.kind === 'invoice') {
      const paid = cents(r.paid || 0) + cents(r.overpaid || 0);
      if (paid <= 0) return { kind: 'newTotal', cents: now, text: 'New total ' + usd(now) };
      if (paid > now) return creditKey(customer || r) ? { kind: 'credit', cents: paid - now, text: 'Becomes store credit ' + usd(paid - now) }
        : { kind: 'credit', cents: paid - now, text: 'Add a customer to keep ' + usd(paid - now) + ' as credit', needsCustomer: true };
      return now === paid ? { kind: 'paid', cents: 0, text: 'Paid in full' } : { kind: 'owed', cents: now - paid, text: 'Still owed ' + usd(now - paid) };
    }
    if (r.kind === 'quote') {
      const dep = liveCents(r);
      if (dep <= 0) return { kind: 'newTotal', cents: now, text: 'New total ' + usd(now) };
      return dep > now ? { kind: 'depositExceeds', cents: dep - now, text: 'Deposit exceeds total, ' + usd(dep - now) } : { kind: 'balance', cents: now - dep, text: 'Balance due ' + usd(now - dep) };
    }
    const d = now - was;
    return { kind: 'difference', cents: d, text: 'Difference ' + (d > 0 ? '+' : d < 0 ? '-' : '') + usd(d) };
  }
  // Sale and History print the same dated payments, including signed transfers to store credit.
  const documentPayments = r => (r.paymentsLive || []).filter(p => p.amount > 0 && p.date)
    .map(p => ({ date: p.date, amount: (p.method === 'credit_given' ? '-' : '') + (cents(p.amount) / 100).toFixed(2) }));
  const canRequestPayLink = r => r.source !== 'qbo' && r.kind === 'invoice' && FILTERS.unpaid[0](r)
    && cents(r.balance) > 0 && cents(r.balance) <= cents(r.total);
  const payLinkBalanceMatches = (r, link) => (link.requestCents ?? cents(r.total)) === cents(r.balance);
  function canReusePayLink(r, link, settings) {
    if (!link?.url || !canRequestPayLink(r)) return false;
    // Legacy requests always covered the whole invoice.
    if ((link.totalCents != null && link.totalCents !== cents(r.total)) || !payLinkBalanceMatches(r, link)) return false;
    const options = link.paymentOptions;
    if (!settings) return !options; // legacy app and legacy mark only
    return !!options && settings.enabled !== false && (link.paymentRequest || link.revision > 1 || (settings.ach === options.ach && settings.card === options.card));
  }
  // R5 / A5: a pay link is stale when an edit after it changed the total. The total when the link was made is the before-rows TXN
  // total (column M) of the FIRST edit after the link; it is compared with the current total. An edit after the link with no readable
  // copy (or a date-only legacy edit dated after the link's day) counts as stale: the total cannot be proved.
  function payLinkStale(r, marks) {
    const m = marks || {}, link = (m.paylinks || {})[r.txnId] || (m.paylinks || {})[r.number];
    if (!link) return false;
    if (link.totalCents != null && link.totalCents !== cents(r.total)) return true;
    const linkAt = Date.parse(link.recorded_at);
    if (!Number.isFinite(linkAt)) return false;
    const log = (m.editLog || {})[r.txnId] || [];
    if (log.some(e => !Number.isFinite(Date.parse(e.at)) && s(e.date) > honoluluToday(linkAt))) return true; // date-only edit after the link's day
    const after = log.filter(e => Date.parse(e.at) > linkAt).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    if (!after.length) return !log.length && !!(m.edits && m.edits[r.txnId] > honoluluToday(linkAt));
    const txn = (after[0].rows || []).find(row => s(row && row[0]).toUpperCase() === 'TXN');
    return !txn || cents(money(txn[12])) !== cents(r.total);
  }
  return { documentPayments, payLinkBalanceMatches, canRequestPayLink, canReusePayLink, includedLine, documentItem, documentProduct, CREDIT_LABELS, creditKey, resolveCredit, creditBalances, creditCap, undoCredit, autoCreditRow, creditUseRow, pendingCreditMoves, refundDue, editMoney, payLinkStale, missingInfo, emailedChangedSince, isPlaceholderBuyer, transactionRowsFingerprint, transactionRowsMatch, transactionBlockEnd, transactionRowsForOrder, noteKindOf, freeNotes, DATE_MIN, dateOk, NET_DAYS, SOON_DAYS, METHODS, PAYMENT_COLUMNS, parseTransactions, parsePayments, parseMarks, cancelledIds, buildMarkRow, orderNoteText, buildPaymentRow, helcimPaymentRows,
    buildVoidRow, beforeNote, undoRows, splitOrderDiscount, honoluluToday, factsFromRequest, documentPages, storeCreditNote, qboRecords, mergeQbo, qboEnteredThrough, qboWeek, qboMissing, COUNT_FROM, CUSTOMER_COLUMNS, MEMO_NONE, customerKey, customerPeople, namedPeople, personGone, PERSON_GONE, buildCustomerRow, parseCustomerRows, buildCustomers, livePayments, derive, filter, owedSummary, search, create };
});
