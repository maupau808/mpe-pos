/* Ledger page (POS/ledger.html). Pure view model + the page's UI. Browser: window.MPELedger. Node: module.exports (pure parts).
 *
 * Data: MPELedgerData (ledger-data.js) only. Every outside effect goes through ONE adapter, window.MPELedgerHost:
 *   readTransactions()        -> Promise<rows A:Y of the Transactions tab (A:X or A:W from an older app: then yKnown() is false)>
 *   yKnown()      (optional)  -> false when the last readTransactions() could not see column Y (Received by); records then have no receivedBy
 *   readPayments()            -> Promise<rows of the Payments tab (PAYMENT_COLUMNS order; header row allowed)>
 *   readMarks()   (optional)  -> Promise<{ drafts: {txnId|number: 'YYYY-MM-DD'}, edits: {txnId: 'YYYY-MM-DD'} }>
 *   appendPaymentRows(rows)   -> Promise; resolves only after the durable write (save locally, append, read back)
 *   renderDocument(request)   (optional) -> Promise<html pages>; without it the page fills document-template.html itself
 *                                with window.MPEDocumentRenderer (POSDesktop/src/document-renderer.js), the same filler the app prints with
 *   reprint(record, request)  -> Promise; prints `request` (the exact document shown) via printDocument
 *   emailPrepare(record, request) -> Promise<{ from, signature, to, subject, message, pages, attachment, canSend }>; sends nothing
 *   sendEmail(record, prep, fields) -> Promise; sends ONE email. Called only by the email window's Send button (a person presses it)
 *   openInNewSale({ kind: 'quote' | 'copy' | 'newInvoice' | 'edit', txn: record }) -> Promise; opens a NEW sale tab
 *   refreshQboOne(kind, id) (optional, Mac app only) -> Promise<{ ok, record?, notFound?, reason? }>; re-reads ONE QuickBooks document and patches it into the shared file.
 *   refreshQbo() (optional, Mac app only) -> Promise<{ ok, reason? }>; rebuilds the QuickBooks file and resolves once it changed.
 *                                Without it History says "Refresh on the Mac".
 *   readQboHistory(knownVersion) (optional) -> Promise<{ unchanged: true } | { data, modifiedTime }>; History's read-only QuickBooks
 *                                copy (see ledger-data.js qboRecords). The sheet shows first; these merge in when they arrive.
 *   editEmbed(record, extra, { onState, onClose }) (optional) -> { sessionId, result: Promise<one result>, rect(msg), command(msg),
 *                                saveCustomer, scan? }; the one Edit: the register's sale lines in the middle, the customer in the panel
 *                                (editFlow). saveCustomer: the save command carries the customer (app 0.3.67+, website). Without it the
 *                                customer goes through editSession after the items. Without editEmbed Edit opens a new sale tab.
 *   editSession(record, patch, extra) (optional) -> Promise<one result>; customer fields saved by a hidden register page (0.3.66 fallback).
 *   readTransactionsLocal() (optional) -> rows (or null before the first readTransactions): the last sheet rows plus this computer's
 *                                unsent documents, with no Sheets call. Run on the register's 'storage' event (see localRefresh).
 *   honoluluToday()           -> 'YYYY-MM-DD'
 *   place         (optional)  -> '1' Mac, '2' PC Left, '3' PC Right, '4' Tech Dept, '5' back_office, '9' web; stamped on payment rows
 *   documentSettings (optional) -> the app's saved Document settings; defaults to the renderer's DEFAULT_SETTINGS
 * A rejected call whose error has code 'not_signed_in' shows the signed-out state.
 */
(function (root, factory) {
  const L = root.MPELedgerData || (typeof require === 'function' ? require('./ledger-data.js') : null);
  const K = root.MPELedgerHostKit || (typeof require === 'function' ? require('./ledger-host.js') : null);
  const api = factory(root, L, K);
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else { root.MPELedger = api; if (root.document) api.boot(); }
})(typeof globalThis === 'object' ? globalThis : this, function (root, L, K) {
  'use strict';
  const { addPayLink, documentUnchanged } = K || {};
  const { canReusePayLink } = L;
  const TAX_RATE = 0.04712; // POS/index.html TAX_RATE
  const QUOTE_DAYS = 30;
  const ARCHIVE_DAYS = 30; // Trevor (Nov 13): an open quote dated more than 30 days ago moves to the collapsed Archived quotes group (hide only)
  const HIDE_CANCELLED_MS = 5 * 60 * 1000; // Trevor (Nov 13): a cancelled sale stays struck through this long, then leaves the lists (search still finds it)
  const PLACES = { 1: 'Mac', 2: 'PC Left', 3: 'PC Right', 4: 'Tech Dept', 5: 'back_office', 9: 'Web' };
  const METHOD_LABEL = { cash: 'Cash', check: 'Check', ach: 'ACH / Direct deposit', card_terminal: 'Card terminal', sheffield: 'Sheffield', helcim_card: 'Card online', helcim_ach: 'Bank transfer', ...L.CREDIT_LABELS }; // + credit_given / credit_used
  const KIND_LABEL = { invoice: 'Invoice', quote: 'Quote', receipt: 'Sale' };
  const STORE_KEY = 'mpe.ledger.ui';
  const UNPAID = new Set(['unpaid', 'dueSoon', 'overdue']);
  const PAGE = 400; // rows drawn at a time; "Show more" adds another page (25,000 rows at once would freeze the list)
  const SEARCH_HINT = { recent: 'Search all sales', invoices: 'Search invoices', quotes: 'Search quotes', sales: 'Search register sales', customers: 'Search customers' };
  const QBO_RECHECK_MS = 10 * 60 * 1000;
  const HELCIM_RECHECK_MS = 10 * 60 * 1000;
  const CREDIT_FROM = '2026-11-05T18:30:00-10:00'; // store credit release: only an overpay from an edit saved on or after this moves by itself
  // Trevor (Nov 5): disregard credit dues from before the store credit release (nobody knows what was paid back in the end).
  const creditDue = r => (r && r.lastEditAt && Date.parse(r.lastEditAt) >= Date.parse(CREDIT_FROM) ? L.refundDue(r) : '');

  const s = v => String(v == null ? '' : v).trim();
  const cents = n => Math.round(n * 100) / 100;
  const m2 = n => { const v = cents(n); return (Object.is(v, -0) ? 0 : v).toFixed(2); };
  const money = n => '$' + (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const esc = v => s(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const dayNum = iso => { const [y, mo, d] = iso.split('-').map(Number); return Date.UTC(y, mo - 1, d) / 864e5; };
  const addDays = (iso, n) => new Date((dayNum(iso) + n) * 864e5).toISOString().slice(0, 10);
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  // Timeline words for an output mark (ledger-data.js log). note 'reprint' = from History's Reprint.
  const OUTPUT_LABEL = m => ({ print: m.note === 'reprint' ? 'Reprinted' : 'Printed', pdf: 'PDF saved', pdf_open: 'PDF opened', email_draft: 'Email draft made', paylink: 'Pay link added', email_sent: m.note ? 'Emailed to ' + m.note : 'Emailed' }[m.kind] || m.kind);
  const timeOf = iso => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleTimeString('en-US', { timeZone: 'Pacific/Honolulu', hour: 'numeric', minute: '2-digit' }); };
  const fmtD = iso => { if (!iso) return ''; const [, mo, d] = iso.split('-').map(Number); return `${MONTHS[mo - 1]} ${d}`; };
  const fmtDY = iso => iso ? `${fmtD(iso)}, ${iso.slice(0, 4)}` : '';
  // List rows (Trevor, 2026-11-28): a date more than a year back shows its year, "Nov 3, 2024"; newer ones stay "Nov 3".
  const fmtDList = (iso, today) => (iso && today && iso <= `${today.slice(0, 4) - 1}${today.slice(4)}` ? fmtDY(iso) : fmtD(iso));
  const placeOf = number => (/^[A-Z]/.test(s(number)) && PLACES[s(number).charAt(1)]) || ''; // QuickBooks numbers are digits: no place
  // ledger-data.js puts the address state (column U) in r.state and then overwrites r.state with the paid status, so the
  // region is read back from the joined address (column H: "street, city, state, zip"). Drop this once ledger-data keeps it.
  // QuickBooks free-form addresses (lines only, no state) never guess: the city would print as the state (Trevor, Nov 6).
  const regionOf = r => { if (s(r.region) || isQbo(r)) return s(r.region); const p = s(r.addr).split(',').map(x => x.trim()); return p.length >= 3 ? p[p.length - 2] : ''; };
  // No customer: name the sale by its highest-value line, as Oldger did.
  const topItem = r => (r.items || []).filter(i => i.pn !== 'Note').reduce((a, i) => (!a || i.sub > a.sub ? i : a), null);
  const who = r => r.company || r.name || (topItem(r) && (topItem(r).desc || topItem(r).pn)) || 'No items';
  const fmtT = t => s(t).replace(/^0(?=\d:)/, '');
  const minutes = t => { const x = /(\d{1,2}):(\d{2})\s*([AP]M)?/i.exec(s(t)); if (!x) return 0; let h = +x[1] % 12; if (/p/i.test(x[3] || '')) h += 12; return h * 60 + +x[2]; };
  // Newest first = date, then time, then number, all descending. The key is built once per record and the sorted array is kept per
  // records array, so a keystroke in search filters an already sorted list (25,000 records) instead of sorting again.
  const lt = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const sortedCache = new WeakMap();
  function byNewest(records) {
    let c = sortedCache.get(records);
    if (!c) {
      for (const r of records) if (r._k === undefined) r._k = `${r.date || ''}|${String(minutes(r.time)).padStart(4, '0')}|${s(r.number)}`;
      c = records.slice().sort((a, b) => lt(b._k, a._k));
      sortedCache.set(records, c);
    }
    return c;
  }
  const isQbo = r => r.source === 'qbo';
  const qboOpenQuote = r => r.kind === 'quote' && isQbo(r) && (!r.qboStatus || r.qboStatus === 'pending');

  // Links between records: quote -> the sale made from it; replacement invoice -> the void one it replaces.
  function decorate(records) {
    const byId = new Map(records.map(r => [r.txnId, r]));
    for (const r of records) {
      const src = byId.get(r.fromQuote);
      if (!src || src === r) continue;
      if (src.kind === 'quote' && r.kind !== 'quote') { src.convertedTo = r.number || r.txnId; r.madeFromQuote = src.number || src.txnId; }
      if (src.kind === 'invoice' && r.kind === 'invoice') r.replaces = src.number || src.txnId;
    }
    for (const r of records) if (r.kind === 'quote') r.goodUntil = isQbo(r) ? r.qboExpires : r.date ? addDays(r.date, QUOTE_DAYS) : '';
    return records;
  }

  // One status per record: the list text, its tone and the pill.
  function statusOf(r, today) {
    if (r.state === 'cancelled') return { key: 'cancelled', tone: 'void', text: `Cancelled ${fmtD(r.cancelledAt)}`, pill: `Cancelled ${fmtD(r.cancelledAt)}` };
    if (r.kind === 'receipt') return { key: 'sale', tone: 'muted', text: 'Register sale', pill: '' };
    if (isQbo(r) && r.kind === 'quote' && !qboOpenQuote(r)) { const w = r.qboStatus.charAt(0).toUpperCase() + r.qboStatus.slice(1); return { key: 'quote', tone: 'quote', text: w, pill: `Quote · ${w}` }; }
    if (r.kind === 'quote') return r.convertedTo
      ? { key: 'converted', tone: 'muted', text: `Now ${r.convertedTo}`, pill: `Turned into sale ${r.convertedTo}` }
      : r.deposit > 0 ? { key: 'quote', tone: 'quote', text: `Deposit ${money(r.deposit)}`, pill: `Quote · deposit ${money(r.deposit)} paid` }
      : { key: 'quote', tone: 'quote', text: r.goodUntil ? `Good to ${fmtD(r.goodUntil)}` : 'Quote', pill: r.goodUntil ? `Quote · good to ${fmtD(r.goodUntil)}` : 'Quote' };
    if (r.state === 'old') return { key: 'old', tone: 'muted', text: 'Before 2026', pill: `Before 2026 · ${money(r.balance)} open · not counted as owed` };
    if (r.state === 'void') return { key: 'void', tone: 'void', text: isQbo(r) ? 'Void' : `Void · see ${r.replacedBy}`, pill: 'Void' };
    if (r.state === 'paid' && isQbo(r)) return { key: 'paid', tone: 'paid', text: 'Paid', pill: 'Paid' };
    if (r.state === 'paid' && r.paidInQbo) return { key: 'paid', tone: 'paid', text: 'Paid in QuickBooks', pill: 'Paid in QuickBooks' };
    if (r.state === 'paid') {
      const how = METHOD_LABEL[r.paidMethod] || 'Paid';
      return { key: 'paid', tone: 'paid', text: `Paid ${fmtD(r.paidDate)} · ${how}`, pill: `Paid · ${how} · ${fmtD(r.paidDate)}` };
    }
    const left = r.paid > 0 ? ` · ${money(r.balance)} left` : '';
    if (r.state === 'overdue') { const n = r.daysLate; return { key: 'overdue', tone: 'late', text: `${n} day${n === 1 ? '' : 's'} past due`, pill: `${n} day${n === 1 ? '' : 's'} past due${left}` }; }
    if ((r.state === 'dueSoon' || r.state === 'unpaid') && /^\d{4}-\d{2}-\d{2}$/.test(r.dueDate || '')) {
      const n = dayNum(r.dueDate) - dayNum(today);
      const t = n === 0 ? 'Due today' : n === 1 ? 'Due tomorrow' : `Due in ${n} days`;
      return { key: r.state, tone: r.state === 'dueSoon' ? 'soon' : 'muted', text: t, pill: t + left };
    }
    return { key: 'unpaid', tone: 'muted', text: `Due ${fmtD(r.dueDate)}`, pill: `Unpaid · due ${fmtD(r.dueDate)}${left}` };
  }

  const SECTIONS = [['recent', 'Recent'], ['invoices', 'Invoices'], ['quotes', 'Quotes'], ['sales', 'Sales'], ['customers', 'Customers']];
  const INVOICE_SUBS = [['all', 'All'], ['overdue', 'Past due'], ['unpaid', 'Open or unpaid'], ['paid', 'Paid or closed']]; // Trevor, Nov 6: no due-soon split; void and cancelled are closed. Nov 13: All first, the default
  const QUOTE_SUBS = [['open', 'Open'], ['converted', 'Turned into sale'], ['closed', 'Closed in QuickBooks'], ['deleted', 'Deleted']];
  const SALES_SUBS = [['all', 'All'], ['missing', 'Missing info']];
  const MISSING_FIELDS = [['any', 'Any'], ['name', 'Name'], ['phone', 'Phone'], ['address', 'Address'], ['email', 'Email']];
  // Filters under the search box. Records: when and where from. Customers: who to show and the order.
  const FILTERS = {
    when: [['', 'Any date'], ['30', 'Last 30 days'], ['90', 'Last 90 days'], ['sixMonths', 'Past 6 months'], ['year', 'This year'], ['lastYear', 'Last year']],
    src: [['', 'All sources'], ['register', 'Register only'], ['qbo', 'QuickBooks only'], ['missing', 'Units not in QuickBooks']],
    cShow: [['', 'All customers'], ['owes', 'Owes money'], ['overdue', 'Overdue'], ['year', 'Bought this year']],
    cSort: [['', 'Newest activity'], ['name', 'Name A–Z'], ['balance', 'Most owed']],
  };
  function filterRecords(records, ui, today) {
    const y = today.slice(0, 4), from30 = addDays(today, -30), from90 = addDays(today, -90);
    const [cy, cm, cd] = today.split('-').map(Number), month = new Date(Date.UTC(cy, cm - 7, 1));
    const last = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0)).getUTCDate();
    month.setUTCDate(Math.min(cd, last));
    const fromSix = month.toISOString().slice(0, 10), selectedWhen = ui.section === 'invoices' ? (ui.invoiceWhen ?? ui.when ?? 'sixMonths') : ui.when;
    const when = { sixMonths: r => (r.date || '') >= fromSix, '30': r => (r.date || '') >= from30, '90': r => (r.date || '') >= from90, year: r => (r.date || '').startsWith(y), lastYear: r => (r.date || '').startsWith(String(y - 1)) }[selectedWhen];
    const miss = ui.src === 'missing' && new Set(qboMissingOf(records));
    const src = { register: r => !isQbo(r), qbo: isQbo, missing: r => miss.has(r) }[ui.src];
    return when || src ? records.filter(r => (!when || when(r)) && (!src || src(r))) : records;
  }
  // A receipt or invoice marked Presold in the register: held in stock, still to be picked up.
  const awaitingPickup = r => !!r.presell && (r.kind === 'receipt' || r.kind === 'invoice') && r.state !== 'void' && r.state !== 'cancelled' && !isQbo(r);
  const isGone = r => r.state === 'void' || r.state === 'cancelled';
  const amountOf = r => (UNPAID.has(r.state) ? r.balance : r.total);
  const group = (key, label, rows, opts = {}) => ({ key, label, rows, count: rows.length,
    total: opts.noTotal ? null : cents(rows.reduce((a, r) => a + amountOf(r), 0)), tone: opts.tone || '', ...(opts.collapsed ? { collapsed: true } : {}) });

  // Cancelled more than HIDE_CANCELLED_MS ago (a cancel with no readable time counts as long ago).
  const cancelGone = (r, now) => r.state === 'cancelled' && !(Date.parse(r.cancelledTs) > now - HIDE_CANCELLED_MS);
  // When the next cancelled record leaves the lists (ms), or 0. times: the cancel times (ms) of the cancelled records.
  const nextHideAt = (times, now) => times.reduce((a, t) => (t + HIDE_CANCELLED_MS > now && (!a || t + HIDE_CANCELLED_MS < a) ? t + HIDE_CANCELLED_MS : a), 0);
  const openQuote = r => !isGone(r) && !r.convertedTo && !(isQbo(r) && !qboOpenQuote(r));
  const archived = (r, today) => !!r.date && r.date < addDays(today, -ARCHIVE_DAYS); // strictly older than 30 days
  // The row selected after a redraw: a record that left the view (just paid) stays; one that is gone, or a cancelled one that was on
  // screen (shown: the id selected and listed at the last draw) and timed out, gives way to the first row.
  const keepSelection = (sel, cur, rows, shown, now) => (!cur || (shown === sel && cancelGone(cur, now) && !rows.includes(cur)) ? (rows[0] ? rows[0].txnId : '') : sel);
  // A collapsed group (Archived quotes) is shut until opened or searching. The rows of a shut group are not walked by the arrow keys,
  // not auto-selected and not counted by "Show more".
  const groupOpen = (g, view, ui) => (g.collapsed ? !!view.search || ui.opened.includes(g.key) : !ui.closed.includes(g.key));
  const openRows = (view, ui) => view.groups.flatMap(g => (!g.label || groupOpen(g, view, ui) ? g.rows : []));
  function subCounts(records, today) {
    const inv = records.filter(r => r.kind === 'invoice');
    const q = records.filter(r => r.kind === 'quote'), day = today || L.honoluluToday();
    return {
      unpaid: inv.filter(r => UNPAID.has(r.state)).length, dueSoon: inv.filter(r => r.state === 'dueSoon').length,
      overdue: inv.filter(r => r.state === 'overdue').length, paid: inv.filter(r => r.state === 'paid').length,
      void: inv.filter(isGone).length,
      deleted: q.filter(isGone).length,
      open: q.filter(r => openQuote(r) && !archived(r, day)).length, converted: q.filter(r => r.convertedTo).length,
      closed: q.filter(r => isQbo(r) && !qboOpenQuote(r)).length,
    };
  }

  // The left list for the current ui: { groups, empty }. Search and filters narrow the section (and sub-tab) on screen.
  // now: cancelled records leave every list HIDE_CANCELLED_MS after the cancel, except while searching and in Quotes > Deleted.
  const regroup = (g, rows) => group(g.key, g.label, rows, { noTotal: g.total == null, tone: g.tone, collapsed: g.collapsed });
  function buildView(records, ui, today, now = Date.now()) {
    const q = s(ui.q), day = today || L.honoluluToday();
    const view = sectionView(filterRecords(records, ui, day), ui, day);
    if (!q) {
      if (ui.section === 'quotes' && ui.quoteSub === 'deleted') return view;
      return { ...view, groups: view.groups.map(g => { const rows = g.rows.filter(r => !cancelGone(r, now)); return rows.length === g.rows.length ? g : regroup(g, rows); }).filter(g => g.rows.length) };
    }
    const hit = new Set(L.search(view.groups.flatMap(g => g.rows), q)); // one search over the whole section: every group follows the same rule
    const groups = view.groups.map(g => ({ ...g, rows: g.rows.filter(r => hit.has(r)) })).filter(g => g.rows.length).map(g => regroup(g, g.rows));
    const n = groups.reduce((a, g) => a + g.count, 0);
    return { search: true, groups: groups.length ? groups : [group('search', '0 found', [], { noTotal: true })], found: n, empty: `Nothing matches “${q}”.` };
  }
  function sectionView(records, ui, today) {
    if (ui.section === 'invoices') { // every choice newest first, as Recent (Trevor, Nov 13)
      const inv = byNewest(records).filter(r => r.kind === 'invoice');
      const sub = INVOICE_SUBS.some(x => x[0] === ui.invSub) ? ui.invSub : 'all'; // an old saved choice (Due soon, Void) opens All
      const pick = { overdue: r => r.state === 'overdue', unpaid: r => UNPAID.has(r.state), open: r => r.state === 'unpaid' || r.state === 'dueSoon', paid: r => r.state === 'paid' || isGone(r) };
      const one = (key, k, label) => { const rows = inv.filter(pick[k]); return rows.length ? [group(key, label, rows, { noTotal: k === 'paid', tone: k === 'overdue' ? 'late' : '' })] : []; };
      if (sub === 'all') return { groups: [...one('allOverdue', 'overdue', 'Past due'), ...one('allOpen', 'open', 'Open or unpaid'), ...one('allPaid', 'paid', 'Paid or closed')], empty: 'No invoices yet.' };
      const empties = { unpaid: 'Nothing is owed. Every invoice is paid.', overdue: 'No invoices are past due.', paid: 'No paid or closed invoices yet.' };
      return { groups: one(sub, sub, INVOICE_SUBS.find(x => x[0] === sub)[1]), empty: empties[sub] };
    }
    if (ui.section === 'quotes') {
      const sub = ui.quoteSub || 'open';
      const pick = { deleted: isGone, open: openQuote, converted: r => !!r.convertedTo, closed: r => isQbo(r) && !qboOpenQuote(r) && !r.convertedTo }[sub] || (() => false);
      const rows = byNewest(records).filter(r => r.kind === 'quote' && pick(r));
      const empty = { open: 'No open quotes.', converted: 'No quotes have been turned into a sale yet.', closed: 'No closed QuickBooks quotes.', deleted: 'No deleted quotes.' }[sub];
      if (sub === 'open') { // quotes older than 30 days go to one folder at the bottom, closed until opened (ui.opened)
        const day = today || L.honoluluToday(), cur = rows.filter(r => !archived(r, day)), old = rows.filter(r => archived(r, day));
        return { groups: [...(cur.length ? [group('open', 'Open quotes', cur)] : []), ...(old.length ? [group('archived', 'Archived quotes', old, { noTotal: true, collapsed: true })] : [])], empty };
      }
      return { groups: rows.length ? [group(sub, { converted: 'Turned into sale', closed: 'Closed in QuickBooks', deleted: 'Deleted quotes' }[sub], rows)] : [], empty };
    }
    if (ui.section === 'sales') {
      if (ui.salesSub === 'missing') { // F02: serial-numbered sales with no buyer or a missing phone, email or address; read-only
        const miss = byNewest(L.missingInfo(records, ui.missField || 'any'));
        return { groups: miss.length ? [group('missing', 'Missing info', miss, { noTotal: true })] : [], empty: 'No sales with a serial number are missing that.' };
      }
      const rows = byNewest(records).filter(r => r.kind === 'receipt' || (ui.src === 'missing' && r.kind === 'invoice')); // units not in QuickBooks include serial invoices
      return { groups: rows.length ? [group('sales', 'Register sales', rows)] : [], empty: 'No register sales yet.' };
    }
    // Recent leaves out open quotes older than 30 days too (Trevor, Nov 13); searching still finds them
    const rows = byNewest(records).filter(r => s(ui.q) || !(r.kind === 'quote' && openQuote(r) && archived(r, today)));
    return { groups: rows.length ? [group('recent', '', rows, { noTotal: true })] : [], empty: 'No sales yet.' };
  }

  // Customers section: the list for the current ui, built from L.buildCustomers() (newest activity first). Search is name, company,
  // phone, email (the same word-by-word rule as the other sections), over all customers.
  function buildCustomerView(customers, ui, today) {
    const q = s(ui.q), y = (today || L.honoluluToday()).slice(0, 4);
    const show = { owes: c => c.balance > 0, overdue: c => c.overdue > 0, year: c => c.records.some(r => (r.date || '').startsWith(y) && r.kind !== 'quote') }[ui.cShow];
    let rows = show ? customers.filter(show) : customers;
    if (q) rows = L.search(rows, q);
    const nameOf = c => (c.company || c.name).toLowerCase();
    if (ui.cSort === 'name') rows = rows.slice().sort((a, b) => lt(nameOf(a), nameOf(b)));
    else if (ui.cSort === 'balance') rows = rows.slice().sort((a, b) => b.balance - a.balance || lt(nameOf(a), nameOf(b)));
    return { search: !!q, groups: rows.length ? [group('customers', q ? `${rows.length} found` : 'Customers', rows, { noTotal: true })] : [],
      empty: q ? `Nothing matches “${q}”.` : show ? 'No customers match this filter.' : 'No customers yet.' };
  }
  // The customer's own text, for the panel: the plain words for where it came from and the balance pill.
  function customerSource(c) {
    const from = c.qboId ? 'In QuickBooks.' : 'From the register customer list or past sales.';
    return c.edited ? `${from} Contact details are from the latest change.` : from;
  }
  function customerBalance(c) {
    if (c.overdue) return { tone: 'late', text: `Owes ${money(c.balance)} · ${c.overdue} overdue` };
    if (c.balance > 0) return { tone: 'soon', text: `Owes ${money(c.balance)}` };
    return { tone: 'paid', text: 'Nothing owed' };
  }
  // What the register opens for "New invoice for this customer": contact only, no lines, no number.
  function newInvoiceTxn(c) {
    return { txnId: '', number: '', docType: '', date: '', time: '', name: c.name, company: c.company, phone: c.phone, email: c.email, street: c.street,
      city: c.city, region: c.region, zip: c.zip, addr: [c.street, c.city, c.region, c.zip].filter(Boolean).join(', '), total: 0, fromQuote: '', items: [] };
  }

  // Buttons for one record, strongest first. Each: { act, label, primary?, quiet?, menu?, disabled?, why? }.
  const canVoidQbo = r => isQbo(r) && r.kind === 'invoice' && r.qboStatus === 'open' && UNPAID.has(r.state) &&
    !!r.syncToken && !r.duplicateInvoice && !!(r.company || r.name) && !r.voidWaiting && r.total > 0 &&
    Number.isSafeInteger(Math.round(r.total * 100)) && r.balance === r.total && r.qboBalance === r.total &&
    !r.qboPending && !r.paymentsLive.length && !Object.keys(r.qboLedger).length;
  const voidDetails = r => JSON.stringify({ syncToken: r.syncToken, customerId: r.customerId, date: r.date, totalCents: Math.round(r.total * 100) });
  function actionsFor(r, canPdf, helcim) { // helcim: { connected, link } for Add pay link (only when History runs in the app with Helcim set up)
    const a = [];
    if (isQbo(r)) { // a copy from QuickBooks: no edit, but it can be emailed (the same PDF as Print, no pay link). An open invoice takes payments (the Mac sends each to QuickBooks).
      if (qboOpenQuote(r) && !r.convertedTo) a.push({ act: 'toSale', label: 'Convert to invoice', primary: true });
      if (r.kind === 'invoice' && !r.voidWaiting && UNPAID.has(r.state)) a.push({ act: 'pay', label: r.paid > 0 ? `Take payment · ${money(r.balance)} left` : 'Take payment', primary: true });
      if (r.kind === 'invoice' && (r.paymentsLive || []).length) a.push({ act: 'undoPay', label: r.paymentsLive.length > 1 ? 'Undo last payment' : 'Undo payment' });
      a.push({ act: 'reprint', label: 'Print' });
      if (canPdf) a.push({ act: 'pdf', label: 'Download' });
      if (r.state !== 'void' && r.state !== 'cancelled') a.push({ act: 'email', label: 'Email' });
      if (canVoidQbo(r)) a.push({ act: 'qboVoid', label: 'Void', quiet: true });
      a.push({ act: 'copy', label: 'Copy to new sale', quiet: true });
      if (r.name || r.company) a.push({ act: 'newInvoice', label: 'New invoice for this customer', quiet: true });
      return a;
    }
    const isVoid = r.state === 'void' || r.state === 'cancelled'; // a cancelled sale gets no Edit or Email draft, as a void one
    if (r.kind === 'quote' && !r.convertedTo && !isVoid) a.push({ act: 'toSale', label: 'Convert to invoice', primary: true });
    if (r.kind === 'quote' && !r.convertedTo && !isVoid && cents(r.total - (r.deposit || 0)) > 0) a.push({ act: 'pay', label: r.deposit > 0 ? `Take more deposit · ${money(r.deposit)} paid` : 'Take deposit' });
    if (r.kind === 'invoice' && UNPAID.has(r.state)) a.push({ act: 'pay', label: r.paid > 0 ? `Take payment · ${money(r.balance)} left` : 'Take payment', primary: true });
    if (L.canRequestPayLink(r) && helcim && helcim.connected && !helcim.link) a.push({ act: 'payLink', label: 'Add pay link' });
    a.push({ act: 'reprint', label: 'Print' });
    if (canPdf) a.push({ act: 'pdf', label: 'Download' }); // the same document as Print, saved as a PDF
    if (!isVoid) a.push({ act: 'email', label: 'Email' });
    if (!isVoid) a.push({ act: 'edit', label: 'Edit' });
    if (r.kind === 'invoice' && !isVoid && (r.paymentsLive || []).length) a.push({ act: 'undoPay', label: r.paymentsLive.length > 1 ? 'Undo last payment' : r.state === 'paid' ? 'Undo paid' : 'Undo payment' });
    if (r.kind === 'quote' && !r.convertedTo && (r.paymentsLive || []).length) a.push({ act: 'undoPay', label: 'Undo last deposit' });
    if (!isVoid && r.docType !== 'internal' && !r.convertedTo && !r.replaces && !isQbo(r)) a.push({ act: 'retype', label: 'Change type', quiet: true, menu: true });
    if (r.state === 'cancelled') a.push({ act: 'uncancel', label: r.kind === 'quote' ? 'Restore quote' : 'Undo cancel' });
    else if (!isVoid && r.docType !== 'internal' && !(r.kind === 'quote' && r.convertedTo)) a.push({ act: 'cancel', label: r.kind === 'quote' ? 'Delete quote' : 'Cancel sale', quiet: true });
    a.push({ act: 'copy', label: 'Copy to new sale', quiet: true });
    if (r.name || r.company) a.push({ act: 'newInvoice', label: 'New invoice for this customer', quiet: true });
    return a;
  }

  // Short history for the right panel, oldest first.
  function historyFor(r, paymentRows, marks, records) {
    const ev = [];
    const at = placeOf(r.number);
    ev.push({ t: `${KIND_LABEL[r.kind]} made`, d: r.date, at });
    if (r.madeFromQuote) ev.push({ t: `Made from quote ${r.madeFromQuote}`, d: r.date, at });
    if (r.replaces) ev.push({ t: `Replaces ${r.replaces}`, d: r.date, at });
    const edited = marks && marks.edits && marks.edits[r.txnId];
    const befores = (marks && marks.before && marks.before[r.txnId]) || [];
    if (befores.length) befores.forEach((b, i) => ev.push({ t: 'Edited', d: b.date, at: '', before: i }));
    else if (edited) ev.push({ t: 'Edited', d: edited, at: '' });
    const log = marks && marks.log && [...(marks.log[r.txnId] || []), ...(r.number && r.number !== r.txnId ? marks.log[r.number] || [] : [])];
    if (log && log.length) {
      for (const m of log.sort((a, b) => a.at.localeCompare(b.at))) ev.push({ t: OUTPUT_LABEL(m), d: m.date, at: [timeOf(m.at), PLACES[m.place] || ''].filter(Boolean).join(' · ') });
    } else {
      const draft = marks && marks.drafts && (marks.drafts[r.txnId] || marks.drafts[r.number]);
      if (draft) ev.push({ t: 'Email draft made', d: draft, at: '' });
    }
    { // a register sale lists only the store credit it used (D17)
      const from = (records || []).find(x => x.txnId === r.fromQuote && x.kind === 'quote'); // its deposit shows on the sale made from it
      const ids = new Set([r.txnId, from && from.txnId].filter(Boolean)), nums = new Set([r.number, from && from.number].filter(Boolean));
      const mine = L.parsePayments(paymentRows).filter(p => (ids.has(p.txnId) || (!p.txnId && nums.has(p.invoice_number))) && (r.kind !== 'receipt' || p.method === 'credit_used'));
      const seen = new Set();
      for (const p of mine.sort((a, b) => a.recorded_at.localeCompare(b.recorded_at))) {
        if (seen.has(p.payment_id)) continue;
        seen.add(p.payment_id);
        const dep = r.kind === 'quote' || (from && p.txnId === from.txnId);
        const t = p.method === 'credit_given' ? (p.voids ? 'Move to store credit undone' : `Moved ${money(p.amount)} to store credit`) // credit_given takes money off the sale
          : p.voids ? (dep ? 'Deposit undone' : 'Payment undone') : `${dep ? 'Deposit' : 'Paid'} ${money(p.amount)} by ${(METHOD_LABEL[p.method] || p.method).toLowerCase()}`;
        ev.push({ t, d: p.date, at: PLACES[p.place] || '' });
      }
    }
    if (r.state === 'void' && !isQbo(r)) { const n = (records || []).find(x => (x.number || x.txnId) === r.replacedBy); ev.push({ t: `Corrected, replaced by ${r.replacedBy}`, d: n ? n.date : '', at: n ? placeOf(n.number) : '' }); }
    const due = r.dueIsCustom && marks && marks.dues && marks.dues[r.txnId];
    if (due && due.date) ev.push({ t: `Due date changed to ${fmtD(due.date)}`, d: due.at ? L.honoluluToday(due.at) : '', at: timeOf(due.at) });
    const dm = r.dateIsCustom && marks && marks.dates && marks.dates[r.txnId];
    if (dm && dm.date) ev.push({ t: `Date changed to ${fmtD(dm.date)} (was ${fmtD(r.sheetDate)})`, d: dm.at ? L.honoluluToday(dm.at) : '', at: timeOf(dm.at) });
    if (r.state === 'cancelled') ev.push({ t: 'Cancelled', d: r.cancelledAt, at: '' });
    if (r.convertedTo) { const n = (records || []).find(x => (x.number || x.txnId) === r.convertedTo); ev.push({ t: `Turned into sale ${r.convertedTo}`, d: n ? n.date : '', at: n ? placeOf(n.number) : '' }); }
    return ev.sort((a, b) => (a.d || '').localeCompare(b.d || ''));
  }

  // The print request, built from a Ledger record the way POS/index.html saleScreenDocumentRequest() builds it from the sale
  // screen. The sheet keeps the invoice PO (column X) but no brand, so brand prints empty; a line discount comes from item columns O and P.
  // A quote with a deposit carries one note line saying so, on screen, on every print and in the sale made from it (Trevor, Nov 1).
  // Added once: a sale that already has a "Deposit paid" note (saved from an earlier conversion) is left as it is.
  function withDeposit(r) {
    // A register receipt paid partly with store credit: one note line, the same way as a quote deposit (no renderer change).
    if (r && r.kind === 'receipt' && r.creditUsed > 0 && !(r.items || []).some(i => i.pn === 'Note' && /^store credit/i.test(s(i.desc)))) {
      const desc = L.storeCreditNote(r.creditUsed, r.total);
      return { ...r, items: [...(r.items || []), { pn: 'Note', desc, qty: '', ea: 0, sub: 0, serials: [], origEa: 0, off: 0 }] };
    }
    if (!(r && r.kind === 'quote' && r.deposit > 0) || (r.items || []).some(i => i.pn === 'Note' && /^deposit paid/i.test(s(i.desc)))) return r;
    const desc = `Deposit paid ${money(r.deposit)}. Balance due ${money(cents(r.total - r.deposit))}.`;
    return { ...r, items: [...(r.items || []), { pn: 'Note', desc, qty: '', ea: 0, sub: 0, serials: [], origEa: 0, off: 0 }] };
  }
  // The 3% card fee is not stored in the rows: total minus subtotal minus tax, five cents or more (less is rounding). QuickBooks sales have none.
  function cardFeeOf(rec) {
    const r = withDeposit(rec);
    if (isQbo(r)) return 0;
    const split = L.splitOrderDiscount((r.items || []).filter(i => i.pn !== 'Note'));   // an after-tax order discount is not taxed
    const subtotal = split.items.reduce((a, i) => a + i.sub, 0);
    const rest = cents(r.total) - cents(subtotal) - cents(subtotal * TAX_RATE) + cents(split.discount);
    return Math.abs(rest) >= 0.05 ? rest : 0;
  }
  // Could the host's last Transactions read see column Y (Received by)? Hosts without yKnown() always can.
  const yKnownOf = h => !(h && typeof h.yKnown === 'function' && h.yKnown() === false);
  // opts.review: the shop-wide Review QR switch is on; it rides only on receipts and invoices (the renderer prints it on the customer copy).
  function requestFromRecord(rec, opts) {
    const r = rec.kind === 'quote' ? rec : withDeposit(rec); // a quote's deposit prints in the totals (deposit below), not as a note
    const split = L.splitOrderDiscount(r.items.filter(i => i.pn !== 'Note'));   // after-tax order discount: out of the lines and the taxable subtotal
    const free = L.freeNotes(r.items);   // top-added notes (and any note with no item above it) stand alone on the document
    const subtotal = split.items.reduce((a, i) => a + i.sub, 0);
    const tax = isQbo(r) ? r.tax : subtotal * TAX_RATE; // QuickBooks states its own tax and has no card fee
    const cardFee = cardFeeOf(r);
    // Payment history for the totals (invoices and quotes with live payments; a credit moved off the sale keeps its sign). Never marks or voided rows.
    const payments = (r.kind === 'invoice' || r.kind === 'quote') && !isQbo(r)
      ? L.documentPayments(r) : [];
    const completion = new Date(r.date ? `${r.date}T12:00:00-10:00` : Date.now());
    const billing = r.street || r.city
      ? { billing_address: { lines: r.addrLines || (r.street ? [r.street] : []), city: r.city, region: regionOf(r), postal_code: r.zip, country: '' } }
      : { address: r.addr || '' };
    return {
      po: s(r.po), type: r.kind, txnId: r.txnId, number: r.number || r.txnId, completionAt: completion.toISOString(), documentTime: s(r.time),
      // Received by (Transactions Y) prints on the signature's Print line; a receipt or quote prints the signature box only with signature: true.
      ...(s(r.receivedBy) ? { received_by: s(r.receivedBy), ...(r.kind === 'receipt' || r.kind === 'quote' ? { signature: true } : {}) } : {}),
      ...(r.kind === 'invoice' && r.paid > 0 ? { paid: m2(r.paid) } : {}), // part or full payments print as Amount paid / Balance due
      ...(r.kind === 'quote' && r.deposit > 0 ? { deposit: m2(r.deposit) } : {}), // Subtotal, tax, Deposit paid -$X, Total (what is left)
      ...(payments.length ? { payments } : {}),   // wins over paid / deposit in the renderer: Total, one row per payment, Remaining due
      dueDate: r.kind === 'invoice' ? (r.dueDate || null) : null,
      customer: { name: r.name, company: r.company, phone: r.phone, email: r.email, ...billing },
      lines: r.items.filter(L.documentItem).filter(i => !split.rows.includes(i)).map(i => (i.pn === 'Note'
        ? { kind: 'note', description: i.desc, ...(free.has(i) ? { free: true } : {}) }
        : { kind: 'item', ...L.documentProduct(i), quantity: s(i.qty) || '1', serials: i.serials.filter(x => !s(i.desc).toUpperCase().includes(x)), // QuickBooks already prints S/N in the description
          original_unit_amount: m2(i.off ? i.origEa : i.ea), discount_amount: m2(i.off || 0), unit_amount: m2(i.ea), line_total: m2(i.sub) })),
      totals: { subtotal: m2(subtotal), card_fee: m2(cardFee), tax: m2(tax),
        rounding: m2(cents(r.total) - cents(subtotal) - cents(tax) - cents(cardFee) + cents(split.discount)), total: m2(r.total),
        ...(split.discount > 0 ? { discount_after_tax: m2(split.discount), ...(split.percent ? { discount_after_tax_percent: split.percent } : {}) } : {}) },
      ...(opts && opts.review && (r.kind === 'receipt' || r.kind === 'invoice') ? { review: true } : {}),
      ...(opts && opts.payLink && r.kind === 'invoice' ? { pay_link: true, ...(opts.paymentOptions ? { pay_options: opts.paymentOptions } : {}) } : {}), // has a live pay link: the footer offers it
      // A receipt with a typed serial prints a shop copy with the warranty form, as the register does (Trevor, 2026-11-03).
      ...(r.kind === 'receipt' && r.items.some(i => i.pn !== 'Note' && (i.serials || []).some(x => s(x) && !s(i.desc).toUpperCase().includes(x))) ? { warranty: true } : {}),
    };
  }

  // Take payment: one payment row. Payments add up; the default amount is what is still owed.
  function paymentRowsFor(r, method, today, place, now, amount) {
    return [L.buildPaymentRow({ invoice_number: r.number, txnId: r.txnId, date: today, amount: amount == null ? r.balance : amount, method, place: place || '' }, now)];
  }
  // Ask only about this saved check. Never send invoice details or start a Clover transaction.
  async function cloverCheckStatus(row) {
    const key = [row[0], row[1], row[2], Math.round(Number(row[4]) * 100)];
    const bytes = await root.crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(key)));
    const digest = Array.from(new Uint8Array(bytes), v => v.toString(16).padStart(2, '0')).join('');
    if (root.mpeDesktop) return root.mpeDesktop.cloverCheckStatus?.(digest) || 'unavailable';
    if (root.location.protocol !== 'https:' || new URLSearchParams(root.location.search).has('fixture')) return 'unavailable';
    const response = await root.fetch('http://127.0.0.1:8765/today/clover-check-status', {
      method: 'POST', body: digest, credentials: 'omit', referrerPolicy: 'no-referrer',
      redirect: 'error', signal: AbortSignal.timeout(2500)
    });
    return response.ok && (await response.json()).status;
  }
  // The amount typed in the payment box: a number above 0 and no more than what is owed, or an error to show.
  function checkAmount(text, balance) {
    const v = s(text).replace(/[$,\s]/g, '');
    const n = /^\d*\.?\d{0,2}$/.test(v) && v !== '' && v !== '.' ? Number(v) : NaN;
    if (!(n > 0)) return { error: 'Enter an amount above $0.00.' };
    if (Math.round(n * 100) > Math.round(balance * 100)) return { error: `That is more than the ${money(balance)} owed.` };
    return { amount: n };
  }

  // Ask Helcim about the open invoices that have a link, once; record what it reports. Called only on opening the Invoices list
  // (throttled: state.at, one check per HELCIM_RECHECK_MS per register) and on the Check Helcim button (force). No timer anywhere.
  // Returns { skipped } or { looks: {txnId: sentence}, added: rows written }; a number or amount that does not fit is a "look", never written.
  const STALE_LOOK = 'Helcim payment needs a look';
  // stale(record): the link is out of date (L.payLinkStale). Helcim is still asked, but nothing is written for it: anything it reports is a look.
  async function helcimPickup(h, records, payRows, paylinks, state, now, force, stale = () => false, autoRecord = true) {
    if (!h || !h.helcim) return { skipped: true, looks: {}, added: 0 };
    if (!force && state.at && now - state.at < HELCIM_RECHECK_MS) return { skipped: true, looks: {}, added: 0 };
    const eligible = records.filter(r => r.kind === 'invoice' && (UNPAID.has(r.state) || (r.paymentsLive || []).some(o => o.method === 'helcim_ach')) && !isQbo(r) && (paylinks[r.txnId] || paylinks[r.number]));
    if (!eligible.length) return { looks: {}, added: 0 };
    // Each invoice can consume three of Helcim's 100 calls/minute. Rotate across paid ACH
    // invoices too, always including the invoice whose status was explicitly requested.
    const offset = eligible.length > 30 ? (state.offset || 0) % eligible.length : 0;
    const open = eligible.slice(offset, offset + 30);
    const target = eligible.find(r => r.txnId === state.target);
    if (target && !open.includes(target)) open.unshift(target);
    const idOf = r => (paylinks[r.txnId] || paylinks[r.number]).helcimInvoiceId;
    state.at = now;
    let res;
    try { res = await h.helcim.status([...new Set(open.map(idOf))]); } catch (_) { res = null; }
    if (!res || !res.ok) { state.at = 0; return { looks: {}, added: 0, error: s(res && res.message) || 'Helcim did not answer.' }; }
    // Fresh copy of the sheet right before deciding: another register may have recorded part of this already, and the amount
    // and the balance must come from what is on the Payments tab now, not from the last load.
    // ponytail: two registers checking in the same sub-second can still both write; add a re-read after append if it ever happens.
    let fresh;
    try {
      const freshRows = await h.readPayments();
      const fm = await L.create({ txnRows: await h.readTransactions(), paymentRows: freshRows, today: h.honoluluToday ? h.honoluluToday() : undefined, yKnown: yKnownOf(h) });
      fresh = { rows: freshRows, marks: L.parseMarks(freshRows), byId: new Map(fm.records.map(x => [x.txnId, x])) };
    } catch (_) { state.at = 0; return { looks: {}, added: 0, error: 'Could not read the Payments tab.' }; }
    const rows = [], looks = {}, statuses = {};
    let returned = 0;
    for (const old of open) {
      const r = fresh.byId.get(old.txnId);
      if (!r || (!UNPAID.has(r.state) && !(r.paymentsLive || []).some(o => o.method === 'helcim_ach'))) continue;
      const link = fresh.marks.paylinks[r.txnId] || fresh.marks.paylinks[r.number];
      if (!link || link.helcimInvoiceId !== idOf(old)) { looks[r.txnId] = STALE_LOOK; continue; }
      const id = idOf(old), got = (res.results || {})[id];
      const out = L.helcimPaymentRows(r, got && got.ok ? { ...got, helcimInvoiceId: id } : got || { ok: false }, fresh.rows, h.place || '', now, link);
      statuses[r.txnId] = '';
      if (stale(r) || L.payLinkStale(r, fresh.marks)) { looks[r.txnId] = out.rows.length || out.needsLook ? STALE_LOOK : ''; continue; }
      if (autoRecord) {
        rows.push(...out.rows);
        if (out.returned) returned += out.rows.length;
      }
      statuses[r.txnId] = !autoRecord && out.rows.length && !out.returned ? 'Payment confirmed in Helcim, not recorded' : out.status || '';
      looks[r.txnId] = out.needsLook;
    }
    if (rows.length) { try { await h.appendPaymentRows(rows); } catch (e) { state.at = 0; throw e; } }
    state.offset = (offset + 30 >= eligible.length) ? 0 : offset + 30;
    return { looks, statuses, returned, added: rows.length, checked: open.length, total: eligible.length };
  }

  // UI memory: in memory for tab switches, sessionStorage for a reload. Storage may be missing or throw.
  // closed: groups shut by hand; opened: groups that start shut (Archived quotes) opened by hand. invAllV: Invoices opened on All once
  // (Nov 13), so a computer that saved Open or unpaid before All existed starts on All, then keeps whatever is picked after.
  const DEFAULT_UI = Object.freeze({ section: 'recent', invSub: 'all', invAllV: 1, quoteSub: 'open', salesSub: 'all', missField: 'any', when: '', invoiceWhen: 'sixMonths', src: '', cShow: '', cSort: '', q: '', sel: '', scroll: 0, closed: [], opened: [] });
  function loadUi(storage) {
    try {
      const v = JSON.parse(storage.getItem(STORE_KEY) || 'null');
      if (v && typeof v === 'object') return { ...DEFAULT_UI, ...v, closed: Array.isArray(v.closed) ? v.closed : [], opened: Array.isArray(v.opened) ? v.opened : [], ...(v.invAllV ? {} : { invSub: 'all', invAllV: 1 }) };
    } catch (_) { /* private window or blocked storage */ }
    return { ...DEFAULT_UI, closed: [], opened: [] };
  }
  // Column widths (T4): the list|document and document|panel edges are draggable. Saved per computer as {list, rail} px; junk falls back to the default.
  const COLS_KEY = 'mpe.ledger.cols', COL_LIST = [300, 560], COL_RAIL = [240, 440], COL_MID_MIN = 520;
  const colsDefault = total => total < 1250 ? { list: 280, rail: 250 } : total >= 1700 ? { list: 340, rail: 340 } : { list: 320, rail: 296 };
  const colsClamp = (saved, total, first) => {
    const d = colsDefault(total), n = (v, f) => (typeof v === 'number' && isFinite(v) ? Math.round(v) : f);
    const out = { list: n(saved && saved.list, d.list), rail: n(saved && saved.rail, d.rail) };
    const fit = (k, lim, room) => { out[k] = Math.max(lim[0], Math.min(lim[1], out[k], room)); };
    // the dragged edge is bounded only by the other's minimum, so it wins; the other then gives way
    if (first === 'rail') { fit('rail', COL_RAIL, total - COL_MID_MIN - COL_LIST[0]); fit('list', COL_LIST, total - COL_MID_MIN - out.rail); }
    else { fit('list', COL_LIST, total - COL_MID_MIN - COL_RAIL[0]); fit('rail', COL_RAIL, total - COL_MID_MIN - out.list); }
    return out;
  };
  const colsLoad = () => { try { const v = JSON.parse(root.localStorage.getItem(COLS_KEY) || 'null'); return v && typeof v === 'object' ? v : {}; } catch (_) { return {}; } };
  const colsSave = v => { try { root.localStorage.setItem(COLS_KEY, JSON.stringify(v)); } catch (_) { /* blocked storage: the widths just don't stick */ } };
  function saveUi(storage, ui) { try { storage.setItem(STORE_KEY, JSON.stringify(ui)); return true; } catch (_) { return false; } }

  // The one line that replaces Mark paid / Undo on a QuickBooks record.
  const qboNote = r => (!isQbo(r) ? '' : r.kind !== 'invoice' ? 'From QuickBooks' :
    r.voidUncertain ? 'Void not confirmed. Check this invoice in QuickBooks before taking payment.' :
    r.voidWaiting ? (Date.now() - Date.parse(r.voidRequest.at) >= QBO_RECHECK_MS ?
      'Void request expired without confirmation. Check QuickBooks before taking payment.' :
      'Waiting for QuickBooks to confirm the void. This can take up to 10 minutes.') :
    r.voidRefused ? `QuickBooks did not void this invoice. ${r.voidRefused}` : r.qboRefused ? `QuickBooks did not take the payment: ${r.qboRefused}. Undo it and check the invoice.` : r.qboPending ? 'Sending to QuickBooks. The Mac does it within a minute or two.' : r.state === 'paid' ? 'Paid in QuickBooks' : r.state === 'void' ? 'Void in QuickBooks' : 'Open in QuickBooks');

  // "QuickBooks as of Sat 2:04 AM" (Honolulu) from the file's own generatedAt; stale after 4 days (96 hours).
  const QBO_STALE_HOURS = 96;
  const QBO_STALE_MS = QBO_STALE_HOURS * 3600 * 1000;
  const HNL = new Intl.DateTimeFormat('en-US', { timeZone: 'Pacific/Honolulu', weekday: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
  function qboAsOf(generatedAt, now) {
    const t = Date.parse(generatedAt);
    if (!Number.isFinite(t)) return null;
    const p = {}; for (const x of HNL.formatToParts(t)) p[x.type] = x.value;
    return { text: `QuickBooks as of ${p.weekday} ${p.hour}:${p.minute} ${p.dayPeriod}`, stale: now - t > QBO_STALE_MS };
  }
  // What the History header shows about QuickBooks: { text, stale, control: 'button' | 'mac' | '', label, busy, error }.
  function qboBar({ loading, loaded, generatedAt, canRefresh, refreshing, failed }, now) {
    if (loading) return { text: '', stale: false, control: '', label: '', busy: false, error: '' };
    const info = loaded && qboAsOf(generatedAt, now);
    return { text: info ? info.text : 'QuickBooks history not loaded', stale: !!(info && info.stale),
      control: canRefresh ? 'button' : 'mac', busy: !!refreshing,
      label: refreshing ? 'Refreshing… (takes a few minutes)' : canRefresh ? 'Refresh from QuickBooks' : 'Refresh on the Mac',
      error: failed && !refreshing ? 'Refresh did not finish. Try again later.' : '' };
  }
  // 'done' (file changed, reload ran) or 'failed'. 'busy' means main is already refreshing (e.g. the page was reloaded): stay
  // "refreshing" and re-read every 20 s for up to 8 minutes until the file's generatedAt differs from the one showing now.
  async function runQboRefresh(h, reload, { generated = () => '', sleep = ms => new Promise(ok => setTimeout(ok, ms)), pollMs = 20000, giveUpMs = 8 * 60000 } = {}) {
    let r;
    const start = generated();
    try { r = await h.refreshQbo(); } catch (_) { return 'failed'; }
    if (r && r.reason === 'busy') {
      for (let waited = 0; waited < giveUpMs; waited += pollMs) {
        await sleep(pollMs);
        await reload();
        if (generated() !== start) return 'done';
      }
      return 'failed';
    }
    if (!r || !r.ok) return 'failed';
    await reload();
    return 'done';
  }
  // One-record refresh (a QuickBooks record's panel, Mac app): the plain-words result, and the list with that one record replaced
  // (or dropped when QuickBooks no longer has it). Nothing else in the list moves.
  const QBO_ONE_TEXT = { updated: 'Updated from QuickBooks', gone: 'Not found in QuickBooks', busy: 'QuickBooks is busy, try again in a minute', failed: 'Could not reach QuickBooks. Try again.' };
  const qboOneOutcome = r => (r && r.ok && r.notFound ? 'gone' : r && r.ok && r.record ? 'updated' : r && r.reason === 'busy' ? 'busy' : 'failed');
  const qboMergeOne = (list, customers, kind, id, record) => (list || []).filter(x => !(x.kind === kind && x.txnId === 'qbo:' + id))
    .concat(record ? L.qboRecords({ customers, records: [record] }) : []);
  // The QuickBooks loader (state in st). A call while a read is in flight asks for one more read after it, so a refresh that
  // finishes mid-read never leaves the old file showing; the returned promise settles when that extra read is done.
  function qboLoader(st, host, hooks, now = Date.now) {
    async function load() {
      const h = host();
      if (!h || !h.readQboHistory || st.phase !== 'ready') return undefined;
      if (st.qboBusy) { st.qboAgain = true; return st.qboRun; }
      if (st.qboAt && now() - st.qboAt < QBO_RECHECK_MS) return undefined;
      st.qboBusy = true;
      st.qboRun = (async () => {
        if (!st.qbo) hooks.loading(true);
        try {
          const res = await h.readQboHistory(st.qboVersion);
          st.qboAt = now();
          if (res && !res.unchanged && res.data) {
            st.qboCustomers = Array.isArray(res.data.customers) ? res.data.customers : [];
            st.qboVersion = res.modifiedTime || '';
            st.qboGenerated = res.data.generatedAt || '';
            hooks.apply(res.data);
          }
        } catch (_) {
          if (!st.qbo && !st.qboWarned) { st.qboWarned = true; hooks.failed(); }
        }
        st.qboBusy = false;
        st.qboTried = true;
        hooks.loading(false);
        hooks.done();
        if (st.qboAgain) { st.qboAgain = false; st.qboAt = 0; await load(); }
      })();
      return st.qboRun;
    }
    return load;
  }

  // ---- Customer fields typed on a saved document (F01) ----
  const CUST_KEYS = ['company', 'name', 'phone', 'email', 'street', 'city', 'region', 'zip'];
  const isPlaceholderBuyer = L.isPlaceholderBuyer; // the register's stand-in: nobody's customer (D10); one check shared with ledger-data.js (X11)
  const savedField = (r, key) => (isPlaceholderBuyer(r) && key === 'name' ? '' : s(key === 'region' ? regionOf(r) : r[key]));
  // Only the fields whose typed value differs from the saved one (case aside). A field cleared on purpose is ''.
  function customerPatch(r, typed) {
    const patch = {};
    for (const key of CUST_KEYS) if (key in typed && s(typed[key]).toUpperCase() !== savedField(r, key).toUpperCase()) patch[key] = s(typed[key]);
    return patch;
  }
  // D3 (Trevor): filling only blanks is a fill (the "also update this customer's info" box starts ticked); changing a filled value is an
  // overwrite (starts unticked). The placeholder buyer counts as blank (D10).
  function customerChange(r, typed) {
    const patch = customerPatch(r, typed);
    const keys = Object.keys(patch);
    if (!keys.length) return 'none';
    return keys.some(key => savedField(r, key)) ? 'overwrite' : 'fill';
  }
  // The toast for an edit's one result. A failure is a plain sentence that says whether anything was saved.
  function editOutcomeText(r, res) {
    if (!res || typeof res !== 'object') return 'The edit closed before it finished. Check History before trying again.';
    if (!res.ok) return s(res.message) || 'That did not go through. Nothing changed. Try again.';
    if (res.cancelled) return 'Edit cancelled. Nothing was changed.';
    if (res.unchanged) return 'Nothing was changed.';
    const num = s(res.number) && res.number !== r.number ? ` Number changed to ${res.number}.` : '';
    if (res.pending) return `Saved on this computer. It will go to the sheet when this register is back online.${num}`;
    const pdf = res.pdf === 'website' ? ' The PDF copy updates when it is next printed at a counter PC.'
      : res.pdf === 'queued' ? ' The PDF copy is waiting to upload.' : res.pdf === 'unavailable' ? ' The PDF copy could not be refreshed yet.' : '';
    return `Saved. ${r.number} is updated.${num}${pdf}`;
  }
  // ---- QuickBooks buyers saved onto register sales. Only a press of "Save to this sale" or "Save N buyers" writes; loading never does.
  const digitsOf = v => s(v).replace(/\D/g, '');
  const qboSavable = r => !!(r && r.qboBuyer && r.qboBuyer.fill && s(r.txnId) && r.state !== 'void' && r.state !== 'cancelled');
  // The bulk list: sure matches on a register receipt that is not waiting to share, whose own phone is blank or the buyer's.
  function qboBulkList(records, pending, parked) {
    return (records || []).filter(r => qboSavable(r) && r.qboBuyer.sure && r.kind === 'receipt' && s(r.number) && !(pending && pending.has(r.txnId)) && !(parked && parked.has(r.txnId))
      && (!digitsOf(r.phone) || digitsOf(r.phone) === digitsOf(r.qboBuyer.fill.phone)) && (!s(r.email) || s(r.email).toLowerCase() === s(r.qboBuyer.fill.email).toLowerCase())
      && qboChanges(r)); // a sale that already holds everything QuickBooks has is not listed again
  }
  // Fill blanks only: what the sale will hold is its own value where it has one, else QuickBooks'. The address is one unit (never a QuickBooks
  // city on the sale's own street). name and company always go (even '', that clears the placeholder buyer).
  const QBO_ADDR = ['street', 'city', 'region', 'zip'];
  const qboOwn = r => ({ phone: s(r.phone), email: s(r.email), street: s(r.street), city: s(r.city), region: s(regionOf(r)), zip: s(r.zip) });
  function qboMerged(r, fill) {
    const own = qboOwn(r), keep = QBO_ADDR.some(k => own[k]), m = { phone: own.phone || s(fill.phone), email: own.email || s(fill.email) };
    for (const k of QBO_ADDR) m[k] = keep ? own[k] : s(fill[k]);
    return m;
  }
  const qboChanges = r => { const p = qboPatch(r, r.qboBuyer.fill); return Object.keys(p).length > 3 || p.name !== s(r.name) || p.company !== s(r.company); };
  function qboPatch(r, fill) {
    const own = qboOwn(r), m = qboMerged(r, fill), patch = { name: s(fill.name), company: s(fill.company) };
    for (const k of Object.keys(m)) if (m[k] !== own[k]) patch[k] = m[k];
    return { ...patch, updateInfo: false };
  }
  // One result: saved | pending (saved here only: stop) | signedout (stop) | register (stop) | skipped (refused, sheet untouched) | check (look in History).
  function qboOutcome(res) {
    if (!res || typeof res !== 'object') return 'check';
    if (res.ok) return res.pending ? 'pending' : 'saved';
    const c = s(res.code);
    return c === 'not_signed_in' || c === 'offline' ? 'signedout' : c === 'not_empty' ? 'register' : ['error', 'timeout', 'closed'].includes(c) ? 'check' : 'skipped';
  }
  // The toast: 7 seconds, or with m.stay until its Dismiss. An ordinary toast shown over a stay message gives the stay message back when its time is up.
  function makeToast(t, setT, clearT, onHide) {
    let timer, stay = null;
    const hide = () => { t.classList.remove('show'); if (onHide) onHide(); };
    function paint(m) {
      t.innerHTML = `<span>${esc(m.text)}</span>` + (m.undo ? '<button type="button">Undo</button>' : m.stay ? '<button type="button">Dismiss</button>' : '');
      if (m.undo || m.stay) t.querySelector('button').onclick = () => { if (m.stay) stay = null; hide(); if (m.undo) m.undo(); };
      t.classList.add('show');
    }
    return msg => {
      const m = typeof msg === 'string' ? { text: msg } : msg;
      clearT(timer); paint(m);
      if (m.stay) stay = m; else timer = setT(() => (stay ? paint(stay) : hide()), 7000);
    };
  }
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  // A ledger-data.js from before the weekly check (this file is not version-tagged, that one is): no week, nothing missing, never a throw.
  const qboMissingOf = (records, data = L) => (typeof data.qboMissing === 'function' ? data.qboMissing(records) : []);
  const qboWeekOf = (records, data = L) => (typeof data.qboWeek === 'function' ? data.qboWeek(records) : null);
  // The weekly check, from L.qboWeek: "3 of 14 units sold Nov 1 to Nov 7 are not in QuickBooks." Nothing when there is no week.
  function qboWeekText(w) {
    if (!w) return '';
    const span = `sold ${fmtD(w.from)} to ${fmtD(w.to)}`;
    if (!w.missing) return w.sold === 1 ? `The 1 unit ${span} is in QuickBooks.` : `All ${w.sold} units ${span} are in QuickBooks.`;
    return `${w.missing} of ${plural(w.sold, 'unit', 'units')} ${span} ${w.missing === 1 ? 'is' : 'are'} not in QuickBooks.`;
  }
  // The footer link: the Sales list it opens (the source choice Units not in QuickBooks, Last 30 days), counted from that very list.
  const QBO_MISSING_UI = Object.freeze({ section: 'sales', salesSub: 'all', src: 'missing', when: '30', q: '' });
  const qboMissingRows = (records, today) => buildView(records, QBO_MISSING_UI, today).groups.flatMap(g => g.rows);
  const qboMissingLabel = n => (n ? `${plural(n, 'unit', 'units')} not in QuickBooks` : '');
  function qboEndText({ saved, skipped, check, stop, number, numbers }) {
    const got = `Saved ${plural(saved, 'buyer', 'buyers')}.`;
    if (stop === 'read') return 'Could not read the sheet just now, so nothing was saved. Try again.';
    if (stop === 'rows') return `${got} Stopped at ${number}: the sheet changed while it was saving. Tell Claude before pressing again.`;
    if (stop === 'check') return `${got} The sheet could not be checked after a save, so the rest were not saved. Check History, then press the button again.`;
    if (stop === 'pending') return `Saved ${saved}. The sheet is not answering, so the rest are waiting. Try again in a few minutes.`;
    if (stop === 'signedout') return `${got} Not signed in to Google, so the rest were not saved. Sign in, then press the button again.`;
    if (stop === 'error') return `${got} Something went wrong, so the rest were not saved. Press the button again.`;
    if (stop === 'register') return `${got} The register has a sale open, so the rest were not saved. Finish or clear it, then press the button again.`;
    return got + (skipped ? ` ${skipped} could not be saved${numbers && numbers.length ? ` (${numbers.join(', ')})` : ''}; open ${skipped === 1 ? 'it' : 'them'} and use Save to this sale.` : '') + (check ? ` ${check} may not have finished. Check History.` : '');
  }
  // The header button: null when there is nothing to press (hidden).
  const qboSaveBar = (n, run, can) => (!can || (!run && !n) ? null : { label: run ? `Saving ${run.at} of ${run.n}…` : `Save ${plural(n, 'buyer', 'buyers')}`, busy: !!run });
  // A sale's block in the Transactions rows: its row count when exactly one TXN row carries its id, else 0.
  function txnBlock(rows, id) {
    const at = (rows || []).reduce((a, row, i) => (String(row[0]).toLowerCase() === 'txn' && String(row[1]) === id ? a.concat(i) : a), []);
    return at.length === 1 ? L.transactionBlockEnd(rows, at[0], id) - at[0] : 0;
  }
  // One sale at a time through the register's one silent edit, a short pause between, stopping on the first stop result. B1: the sheet is
  // re-read after EVERY answer; the sale must still have one TXN row and the same block size, else the register's write may have landed on other
  // rows (a sale inserted by another computer): stop 'rows' (t.number names the sale). A read that fails stops as 'check'. The read after one
  // sale is the "before" of the next.
  async function runQboSave(h, list, { sleep = ms => new Promise(ok => setTimeout(ok, ms)), gapMs = 1000, progress = () => {}, totals } = {}) {
    const t = totals || { saved: 0, skipped: 0, check: 0, stop: '' }; // a caller that passes totals keeps the running counts if this throws
    let rows;
    try { rows = await h.readTransactions(); } catch (_) { t.stop = 'read'; return t; }
    for (let i = 0; i < list.length && !t.stop; i++) {
      const r = list[i];
      progress(i + 1, list.length);
      if (i) await sleep(gapMs);
      const n0 = txnBlock(rows, r.txnId);
      if (!n0) { t.skipped++; (t.numbers = t.numbers || []).push(r.number); continue; } // not (once) on the sheet: nothing is written
      let res;
      try { res = await h.editSession(r, qboPatch(r, r.qboBuyer.fill), { cardFee: cardFeeOf(r) > 0, storeCredit: r.creditUsed || 0 }); }
      catch (e) { res = { ok: false, code: s(e && e.code) || 'error' }; }
      const o = qboOutcome(res);
      if (o === 'saved' || o === 'skipped' || o === 'check') t[o]++; else t.stop = o;
      if (o === 'skipped') (t.numbers = t.numbers || []).push(r.number);
      try { rows = await h.readTransactions(); } catch (_) { t.stop = 'check'; return t; }
      if (txnBlock(rows, r.txnId) !== n0) { t.stop = 'rows'; t.number = r.number; }
    }
    return t;
  }
  // The row to select when the selected one left a list: the next one down that is still there, else the one above, else ''.
  function nextSelection(was, sel, now) {
    const i = was.indexOf(sel), alive = id => now.includes(id);
    return i < 0 ? '' : was.slice(i + 1).find(alive) || was.slice(0, i).reverse().find(alive) || '';
  }
  // The customer form in the panel during an edit (D14). Its state lives in st.edit.cust so a redraw never loses what was typed; the HTML is rebuilt from it.
  const CUST_LABELS = { company: 'Company', name: 'Contact', phone: 'Phone', email: 'Email', street: 'Street', city: 'City', region: 'State', zip: 'Zip' };
  const CUST_IDS = { company: 'dcCompany', name: 'dcName', phone: 'dcPhone', email: 'dcEmail', street: 'dcStreet', city: 'dcCity', region: 'dcState', zip: 'dcZip' };
  const custEditStart = (r, typed, err) => ({ txnId: r.txnId, typed: Object.fromEntries(CUST_KEYS.map(k => [k, typed ? s(typed[k]) : savedField(r, k)])), touched: false, box: false, err: err || '', saving: false });
  // What the form shows: the "also update" box starts ticked for a fill, unticked for an overwrite, until the person touches it (D3).
  // A picked customer on an app that cannot carry its id (session.customerRef false): the box is off with the reason, so it never updates the wrong customer.
  const PICK_LOCK = "Update the counter app to change a picked customer's info";
  function custEditModel(r, e) {
    const change = customerChange(r, e.typed), lock = e.pick && !e.refOk ? PICK_LOCK : '';
    return { change, lock, ticked: !lock && (e.touched ? e.box : change === 'fill'),
      hint: lock || (change === 'overwrite' ? 'You changed a saved detail, so the saved customer stays as it was unless you tick this.' : change === 'fill' ? 'You filled in blanks, so the customer gets them too.' : '') };
  }
  // Customer suggestions under the Company, Contact and Phone boxes during an edit: History's own customer list (buildCustomers),
  // matched the way the Customers search matches (buildCustomerView), newest activity first, active customers only.
  const SUGGEST_KEYS = ['company', 'name', 'phone'], SUGGEST_MAX = 8;
  function custSuggest(list, k, text) {
    const q = k === 'phone' ? digitsOf(text) : s(text);
    if (q.length < (k === 'phone' ? 4 : 3)) return []; // the register's minimums: 3 letters, 4 digits
    const v = buildCustomerView((list || []).filter(c => !c.inactive), { q }, '0000-00-00');
    return v.groups.length ? v.groups[0].rows.slice(0, SUGGEST_MAX) : [];
  }
  // A pick fills every box from that customer and remembers its id (sent as customer.customerRef when the app takes it).
  function custPick(e, c) {
    for (const k of CUST_KEYS) e.typed[k] = s(c[k]);
    e.pick = c.id; e.sug = null; e.err = '';
  }
  // Typing in a box: a new name or company is someone else, so the pick is dropped (a phone or address fix keeps it).
  function custTyped(e, k, value) {
    e.typed[k] = value; e.err = '';
    if (k === 'name' || k === 'company') e.pick = '';
  }
  function sugHtml(e, k) {
    const g = e.sug && e.sug.k === k ? e.sug : null;
    return `<div class="sug" id="dcSug-${k}" role="listbox" aria-label="Customers"${g && g.list.length ? '' : ' hidden'}>${g ? g.list.map((c, i) => {
      const title = c.company || c.name, sub = [c.company && c.name, c.phone, [c.city, c.region].filter(Boolean).join(', ')].filter(Boolean).join(' · ');
      return `<div class="opt${i === g.at ? ' on' : ''}" id="dcOpt-${k}-${i}" role="option" aria-selected="${i === g.at}" data-pick="${i}"><b>${esc(title)}</b>${sub ? `<span>${esc(sub)}</span>` : ''}</div>`;
    }).join('') : ''}</div>`;
  }
  // The customer editor in the right panel during an edit (D14), in the customer card's place. No buttons of its own: the panel's one Save writes it with the items.
  function custEditHtml(r, e, off) {
    const m = custEditModel(r, e), d = off ? ' disabled' : '';
    const f = k => !SUGGEST_KEYS.includes(k) ? `<label>${CUST_LABELS[k]}<input id="${CUST_IDS[k]}" data-cf="${k}" value="${esc(e.typed[k])}" autocomplete="off"${d}></label>`
      : `<div class="cf"><label>${CUST_LABELS[k]}<input id="${CUST_IDS[k]}" data-cf="${k}" value="${esc(e.typed[k])}" autocomplete="off" role="combobox" aria-autocomplete="list" aria-controls="dcSug-${k}" aria-expanded="${!!(e.sug && e.sug.k === k && e.sug.list.length)}"${d}></label>${sugHtml(e, k)}</div>`;
    return `<div class="pc cedit"><h3>Customer</h3>${['company', 'name', 'phone', 'email', 'street'].map(f).join('')}<div class="row2">${['city', 'region', 'zip'].map(f).join('')}</div>
      <label class="chk"><input type="checkbox" id="dcUpdate"${m.ticked ? ' checked' : ''}${off || m.lock ? ' disabled' : ''}${m.lock ? ` title="${esc(m.lock)}"` : ''}> Also update this customer's info</label>
      <div class="hint" id="dcHint">${esc(m.hint)}</div><div class="err" id="dcErr" role="alert">${esc(e.err)}</div></div>`;
  }
  // ---- Item edit in the middle column (F03) ----
  const LOCK = 'Finish or cancel the edit first';
  // One embedded edit session, History's side (D14). h.editEmbed starts it; state from the register is kept only when it is v:1, this
  // session and a higher seq (an older or foreign one is dropped). The customer is typed in History's panel (f.cust, the inline
  // editor's state) and goes to the register with the one save; rect / save / cancel go back through the host. Nothing here writes
  // the sheet: the register's one save path does. opts: { cardFee, confirm(text) -> bool, changed(f), ended(result, f) }.
  // Without one.saveCustomer (app 0.3.66) Save sends the items only and f.followUp carries the customer for the silent session.
  // Keep both dates in the same draft as the lines. Only Save writes History marks.
  function dateDraft(r, today) {
    const d = { date: r.date, due: r.dueDate, auto: !r.dueIsCustom, today };
    d.changed = () => d.date !== r.date || (canEditDue(r) && (d.auto !== !r.dueIsCustom || (!d.auto && d.due !== r.dueDate)));
    d.check = () => {
      const sale = checkDate(r, d.date, today);
      if (sale.error) return sale;
      if (canEditDue(r) && d.auto) d.due = addDays(d.date, L.NET_DAYS);
      const due = canEditDue(r) ? checkDue({ ...r, date: d.date }, d.due) : {};
      return { sale, error: due.error };
    };
    d.rows = (place, now) => {
      const { sale, error } = d.check();
      if (error) throw new Error(error);
      const rows = sale.same ? [] : dateRows(r, sale.date, place, now);
      if (canEditDue(r) && (d.auto ? r.dueIsCustom : d.due !== r.dueDate || !r.dueIsCustom))
        rows.push(...dueRows(r, d.auto ? '' : d.due, place, now));
      return rows;
    };
    return d;
  }
  function editDatesHtml(f) {
    const d = f.dates;
    if (!d) return '';
    const field = (key, label, min, max) => `<label>${label}<input type="date" data-edit-date="${key}" value="${esc(d[key])}" min="${esc(min)}" max="${esc(max)}"></label>`;
    return '<div class="edit-dates">' + field('date', f.record.kind === 'invoice' ? 'Invoice date' : 'Sale date', L.DATE_MIN, d.today)
      + (canEditDue(f.record) ? field('due', 'Due date', d.date, dueMax(d.date)) + '<button type="button" class="btn quiet sm" data-edit-net>Net 30</button>' : '') + '</div>';
  }
  function editFlow(h, r, opts = {}) {
    const f = { txnId: r.txnId, record: r, state: null, seq: -Infinity, rectSeq: 0, done: false, deferred: false, everReady: false, cust: custEditStart(r), followUp: null };
    const one = h.editEmbed(r, { cardFee: !!opts.cardFee, storeCredit: opts.storeCredit || 0,
      ...(opts.paperEdit ? { paperEdit: opts.paperEdit } : {}) }, { onState: m => f.accept(m), onClose: () => f.cancel() });
    f.sessionId = one.sessionId;
    f.cust.refOk = !!one.customerRef; // the app takes customer.customerRef (session flag); older apps never get one
    f.accept = m => {
      if (f.done || !m || typeof m !== 'object' || m.v !== 1 || m.sessionId !== f.sessionId || !(Number(m.seq) > f.seq)) return false;
      f.seq = Number(m.seq); f.state = m; f.asked = false; // a newer state answers the last Save (saving, or refused with a problem)
      if (m.ready) f.everReady = true;
      if (opts.changed) opts.changed(f);
      return true;
    };
    // The panel's "Also update this customer's info" box (D3). The Jana stand-in is already a blank buyer in f.cust (savedField, D10).
    f.boxModel = () => custEditModel(r, f.cust);
    f.custChanged = () => customerChange(r, f.cust.typed) !== 'none';
    if (opts.today && !opts.paperEdit && canEditDate(r)) f.dates = dateDraft(r, opts.today);
    f.onlyDates = () => !!f.dates?.changed() && !f.state?.dirty && !f.custChanged();
    f.changed = () => !!(f.state && f.state.dirty) || f.custChanged() || !!f.dates?.changed();
    f.canSave = () => { const st = f.state; return !!(st && st.ready && (st.canSave || f.onlyDates()) && !st.saving && !f.asked && !f.done && f.changed() && !(f.dates?.changed() && f.dates.check().error)); };
    f.draft = () => { // what is typed in the panel, shown live in the edit page's preview; only the keys that differ from the saved record. Never a save.
      if (f.done || !one.draftCustomer) return;
      one.command(msg({ cmd: 'draft', customer: customerPatch(r, f.cust.typed) }));
    };
    f.scan = one.scan; // website only: a scan typed in History's panel goes to the sale lines
    const msg = extra => ({ v: 1, sessionId: f.sessionId, ...extra });
    f.rect = b => one.rect(b ? msg({ seq: ++f.rectSeq, rect: { x: b.x, y: b.y, width: b.width, height: b.height } }) : msg({ seq: ++f.rectSeq, hidden: true }));
    f.save = () => {
      if (!f.canSave()) return false;
      f.asked = true;
      f.dateOnlySave = f.onlyDates();
      if (f.dateOnlySave) { one.command(msg({ cmd: 'cancel' })); return true; }
      const b = f.boxModel(), patch = customerPatch(r, f.cust.typed), updateInfo = b.change !== 'none' && b.ticked;
      const ref = f.cust.pick && f.cust.refOk ? { customerRef: f.cust.pick } : {}; // q:<id> / k:<key> as History has it; never an empty value
      if (one.saveCustomer) { one.command(msg({ cmd: 'save', updateInfo, customer: { ...patch, ...ref } })); return true; }
      f.followUp = Object.keys(patch).length ? { typed: { ...f.cust.typed }, updateInfo } : null;
      if (f.state.dirty) one.command(msg({ cmd: 'save', updateInfo: false }));
      else { f.viaCancel = true; one.command(msg({ cmd: 'cancel' })); } // customer only: close the screen, the silent session saves it
      return true;
    };
    // Cancel (and Cmd/Ctrl+W in the app): asks first when the items or the customer changed. The register answers with { cancelled: true }.
    f.cancel = () => {
      if (f.done || (f.state && f.state.saving)) return false;
      if (f.changed() && !(opts.confirm && opts.confirm('Throw away these changes?'))) return false;
      f.followUp = null; f.viaCancel = false; f.dateOnlySave = false;
      one.command(msg({ cmd: 'cancel' }));
      return true;
    };
    f.defer = () => { if (f.done) return false; f.deferred = true; return true; }; // an automatic reload waits for the end
    f.result = one.result.then(res => { f.done = true; if (opts.ended) opts.ended(res, f); return res; });
    return f;
  }
  // App 0.3.66 only: the items are saved; now the customer goes through the silent session, on the freshly loaded record.
  // Returns the customer's result, or null when it must not run (the items were kept on this computer only, or nothing to save).
  const followUpRuns = (f, res) => !!(f && f.followUp && res && res.ok && !res.pending && (!res.cancelled || f.viaCancel));
  function followUpText(r, first, out) {
    if (out && out.ok) return first ? `${first} Customer details saved.` : editOutcomeText(r, out);
    const why = s(out && out.message) || 'It did not go through.';
    return `${first ? first + ' ' : ''}The customer details were not saved: ${why} Open Edit again to add them.`;
  }
  // ---- The panel (draft D, Trevor Nov 5) and the edit that turns it into the editor in place.
  const lnHtml = (label, value, cls = '') => `<div class="ln${cls}"><span>${esc(label)}</span><span class="num">${esc(value)}</span></div>`;
  const editTone = line => (!line ? '' : line.kind === 'refund' || line.kind === 'depositExceeds' ? ' late' : line.kind === 'credit' ? (line.needsCustomer ? ' soon' : ' credit') : '');
  // Middle column during an edit: a small title over the framed sale lines.
  function editTitleHtml(f) {
    const r = f.record, buyer = isPlaceholderBuyer(r) ? '' : s(r.company || r.name);
    return `<div class="etag"><span class="ed">Editing</span><span>Now editing <b>${esc(r.number || r.txnId)}</b>${buyer ? ` · ${esc(buyer)}` : ''}</span></div>`;
  }
  // The panel's money and buttons during an edit, in the spots the view's money and buttons use: Old total, New total, the money line
  // (L.editMoney with the customer typed in the panel), warnings (R5, R6), then Save changes and Cancel edit. payLink: the invoice
  // has a pay link. credit: store credit is on (host.creditReady()); off, an overpayment reads "Store credit due $X" (no automatic credit).
  function editRailHtml(f, { payLink, credit } = {}) {
    const r = f.record, st = f.state;
    const btns = (save, cancel, label) => `<button type="button" class="btn primary big" data-act="editSave"${save ? '' : ' disabled'}>${ICON.save}<span>${label}</span></button>`
      + `<div class="b3"><button type="button" class="box wide" data-act="editCancel"${cancel ? '' : ' disabled'}>Cancel edit</button></div>`;
    if (!st || !st.ready) return `<div class="money"><div class="ln"><span>Opening the sale screen…</span></div></div>${btns(false, true, 'Save changes')}`;
    const was = Number.isSafeInteger(st.originalTotalCents) ? st.originalTotalCents : Math.round(Number(r.total) * 100);
    const now = Number.isSafeInteger(st.totalCents) ? st.totalCents : null;
    let line = now == null ? null : L.editMoney(r, now, was, f.cust ? f.cust.typed : undefined);
    if (line && line.kind === 'credit' && !credit) line = { kind: 'refund', cents: line.cents, text: 'Store credit due ' + money(line.cents / 100) };
    const warn = [];
    if (payLink) warn.push('This invoice has a pay link. If the total changes, it needs a new link after you save.');
    if (r.kind === 'quote' && r.convertedTo) warn.push(`Already turned into sale ${r.convertedTo}. That sale is not changed.`);
    const dateError = f.dates?.changed() && f.dates.check().error;
    const why = dateError ? `<div class="eprob" role="alert">${esc(dateError)}</div>` : st.problem ? `<div class="eprob" role="alert">${esc(st.problem)}</div>` : !f.changed() && !f.dates ? '<div class="ehint">Change the lines or the customer, then Save.</div>' : '';
    return `<div class="money">${lnHtml('Old total', money(was / 100))}${now == null ? '' : lnHtml('New total', money(now / 100), ' tot')}`
      + (line && line.text && line.kind !== 'newTotal' ? `<div class="ln"><span class="emoney${editTone(line)}">${esc(line.text)}</span></div>` : '') + '</div>'
      + warn.map(w => `<div class="ewarn">${esc(w)}</div>`).join('') + why
      + btns(f.canSave(), !st.saving, st.saving ? 'Saving…' : 'Save changes');
  }
  // Top of the panel: what it is and when.
  const docLineHtml = r => `<div class="docno">${esc(KIND_LABEL[r.kind])} ${esc(r.number || r.txnId)}${r.date ? ` · ${esc(fmtDY(r.date))}` : ''}${isQbo(r) ? ' · QuickBooks' : ''}</div>`;
  // The customer card: name bold, then contact, phone, email, address (empty lines skipped). Edit turns this card into the boxes.
  // A matched, unsaved sale shows the buyer's details from QuickBooks and, when it can be saved, the one "Save to this sale" button (save: '' | 'on' | 'off').
  function custCardHtml(r, credit, save) {
    const f = r.qboBuyer && r.qboBuyer.fill;
    const name = r.qboBuyer ? 'QuickBooks buyer: ' + r.qboBuyer.name : s(r.company || r.name);
    const addrOf = (street, city, region, zip) => [street, [city, region, zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    const m = f && qboMerged(r, f); // what the sale holds after Save: its own detail wherever it has one
    const lines = f ? [f.company && f.name ? f.name : '', m.phone, m.email, addrOf(m.street, m.city, m.region, m.zip)].filter(Boolean)
      : [!r.qboBuyer && r.company && r.name ? r.name : '', r.phone, r.email, addrOf(r.street, r.city, regionOf(r), r.zip)].filter(Boolean);
    return `<div class="pc"><h3>Customer</h3>${name ? `<b class="cn${r.qboBuyer ? ' muted' : ''}">${esc(name)}</b>` : `<span class="cn muted">${lines.length ? 'No name' : 'No customer on this sale'}</span>`}`
      + lines.map(x => `<div class="cs">${esc(x)}</div>`).join('') + (credit ? `<div class="ccredit">${creditPill(credit)}</div>` : '')
      + (save ? `<button type="button" class="btn sm cqs" data-act="qboSave"${save === 'off' ? ' disabled' : ''}>Save to this sale</button>` : '') + '</div>';
  }
  // People on a company (report dde9e85d): one line per person or inbox, newest first, and the Add person form. Adding one appends
  // ONE Customers row (the customer's own fields, that person's name / phone / email), the same save as Edit.
  // del: the person whose Remove was pressed { id, i } (asks once, inline). Removing appends one row whose Contact is
  // '(removed) <name>' (L.personGone): the list drops them, and a later sale with that name adds them back.
  function peopleHtml(c, add, busy, del) {
    const people = c.people || [], v = add && add.id === c.id ? add : null, d = del && del.id === c.id ? del.i : -1;
    const rm = (p, i) => !c.company ? '' : i === d
      ? `<span class="pprm"><button class="btn sm" data-act="personDel" data-i="${i}"${busy ? ' disabled' : ''}>${busy ? 'Removing…' : 'Remove'}</button><button class="btn quiet sm" data-act="personKeep"${busy ? ' disabled' : ''}>Keep</button></span>`
      : `<span class="pprm"><button class="btn quiet sm" data-act="personAsk" data-i="${i}" title="Remove ${esc(p.name || 'this inbox')}">Remove</button></span>`;
    const row = (p, i) => `<div class="pp"><span class="ppn${p.name ? '' : ' muted'}">${esc(p.name || 'Inbox (no name)')}</span><span class="num">${esc(p.phone || '')}</span><span>${esc(p.email || '')}</span>${rm(p, i)}</div>`;
    const list = people.length > 1 ? `<h3>People (${people.length})</h3><div class="ppl">${people.map(row).join('')}</div>` : '';
    if (!c.company) return list;
    if (!v) return list + `<button class="btn quiet sm ppadd" data-act="personAdd">+ Add person or inbox</button>`;
    return list + `<div class="ppform"><input id="ppName" placeholder="Name (blank for an inbox like accounts payable)" value="${esc(v.name)}"${busy ? ' disabled' : ''}>`
      + `<input id="ppPhone" placeholder="Phone" value="${esc(v.phone)}"${busy ? ' disabled' : ''}><input id="ppEmail" placeholder="Email" value="${esc(v.email)}"${busy ? ' disabled' : ''}>`
      + `<button class="btn quiet sm" data-act="personCancel"${busy ? ' disabled' : ''}>Cancel</button><button class="btn primary sm" data-act="personSave"${busy ? ' disabled' : ''}>${busy ? 'Saving…' : 'Add'}</button>`
      + (v.err ? `<div class="err" role="alert">${esc(v.err)}</div>` : '') + '</div>';
  }
  // Customer memo (shop only, Customers column K). It sits at the top of the customer card and is typed in place: click it (or
  // "Add memo"), Enter saves, Shift+Enter is a new line, Escape cancels. ed = the open editor { id, text, err } or null. An app that
  // cannot read column K (ready false) shows no memo at all.
  const memoFirstLine = memo => s(s(memo).split('\n')[0]);
  function memoHtml(c, ed, ready, busy) {
    if (!ready) return '';
    if (ed && ed.id === c.id) {
      return `<div class="cmemo editing"><label class="cmemo-l" for="cMemoText">Memo · shop only, never printed or emailed</label>`
        + `<textarea id="cMemoText" rows="${Math.min(8, Math.max(2, s(ed.text).split('\n').length))}"${busy ? ' disabled' : ''}${ed.err ? ' aria-invalid="true" aria-describedby="cMemoErr"' : ''}>${esc(ed.text)}</textarea>`
        + `<div class="cmemo-f"><span class="cmemo-h">Enter saves · Shift+Enter new line · Esc cancels</span>`
        + `<button class="btn quiet sm" data-act="memoCancel"${busy ? ' disabled' : ''}>Cancel</button><button class="btn primary sm" data-act="memoSave"${busy ? ' disabled' : ''}>${busy ? 'Saving…' : 'Save'}</button></div>`
        + (ed.err ? `<div class="err" id="cMemoErr" role="alert">${esc(ed.err)}</div>` : '') + '</div>';
    }
    return c.memo
      ? `<button class="cmemo" data-act="memoEdit" title="Click to change the memo"><span class="cmemo-l">Memo · shop only</span><span class="cmemo-t">${esc(c.memo)}</span></button>`
      : `<button class="cmemo add" data-act="memoEdit"><svg class="i sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>Add memo<span class="cmemo-h">shop only</span></button>`;
  }
  // Keys in the memo box: Enter saves (not while an input method is composing), Shift+Enter is a new line, Escape cancels.
  const memoKey = e => (e.key === 'Escape' ? 'cancel' : e.key === 'Enter' && !e.shiftKey && !e.isComposing ? 'save' : '');
  // A memo-only save: the customer's 8 current fields unchanged (so the key and ref stay the same) plus the memo.
  const memoFields = (c, text) => ({ company: c.company, name: c.name, phone: c.phone, email: c.email, street: c.street, city: c.city, region: c.region, zip: c.zip, memo: s(text) });
  // The list row's name, with the memo's first line beside it (gray, one line, cut off with "…" by CSS).
  const custNameHtml = (c, ready) => (ready && memoFirstLine(c.memo)
    ? `<span class="nm has-memo"><span class="nmn">${esc(c.company || c.name)}</span><span class="nmemo">${esc(memoFirstLine(c.memo))}</span></span>`
    : `<span class="nm">${esc(c.company || c.name)}</span>`);
  // Column J for a Customers row (see buildCustomerRow): the QuickBooks id, else the customer's own 'k:' id when the edit moves its key.
  const customerRef = (c, f) => c.qboId || (c.id.startsWith('k:') && L.customerKey(f.phone, f.company, f.name) !== c.id.slice(2) ? c.id : '');
  // Top of the panel, right under the doc line (Trevor, Nov 13): the big amount (left to pay on an owing invoice, else the total) and one
  // dark status line (red dot only when overdue), then on a register invoice the Change due date control (due: dueEditHtml's editor state).
  function railTopHtml(r, today, due, dateEd) {
    const t = statusOf(r, today), owing = r.kind === 'invoice' && UNPAID.has(r.state), gone = r.state === 'void' || r.state === 'cancelled';
    const unit = owing ? 'left to pay' : r.kind === 'invoice' && r.state === 'paid' ? 'paid' : `${KIND_LABEL[r.kind].toLowerCase()} total`;
    const n = r.daysLate, status = r.state === 'overdue' ? `${n} day${n === 1 ? '' : 's'} overdue · due ${fmtD(r.dueDate)}`
      : r.state === 'dueSoon' ? `${t.text} · ${fmtD(r.dueDate)}` : r.state === 'unpaid' ? `${t.text} · ${fmtD(r.dueDate)}` : s(t.pill).replace(/^Quote · (.)/, (_, c) => c.toUpperCase());
    return `<div class="money"><div class="amt num${gone ? ' gone' : ''}">${money(owing ? r.balance : r.total)}<span>${esc(unit)}</span></div>`
      + (status ? `<div class="od">${r.state === 'overdue' ? '<i aria-hidden="true"></i>' : ''}${esc(status)}</div>` : '') + (canEditDue(r) ? dueEditHtml(r, due) : '') + (canEditDate(r) ? dateEditHtml(r, dateEd, today) : '') + '</div>';
  }
  // The rest of the money, below the customer card: the total and each payment, deposit, store credit line, then notes
  // ([{ text, tone: ''|'warn'|'late'|'ok' }], the quiet status lines). Nothing to show: ''.
  function railMoneyHtml(r, today, notes = []) {
    const owing = r.kind === 'invoice' && UNPAID.has(r.state), gone = r.state === 'void' || r.state === 'cancelled';
    const lines = [], pays = (r.kind === 'receipt' ? [] : r.paymentsLive || []).slice().sort((a, b) => lt(s(a.recorded_at), s(b.recorded_at)));
    if (pays.length || (r.kind === 'receipt' && r.creditUsed > 0) || (owing && r.paid > 0)) lines.push(lnHtml(`${KIND_LABEL[r.kind]} total`, money(r.total)));
    for (const p of pays) {
      const dep = r.kind === 'quote' || (p.txnId && p.txnId !== r.txnId), how = (METHOD_LABEL[p.method] || p.method || '').toLowerCase();
      lines.push(p.method === 'credit_given' ? lnHtml('Moved to store credit', '+' + money(p.amount)) : lnHtml(`${dep ? 'Deposit' : 'Paid'} ${fmtD(p.date)}${how ? ' · ' + how : ''}`, '−' + money(p.amount)));
    }
    if (!pays.length && owing && r.paid > 0) lines.push(lnHtml('Paid', '−' + money(r.paid)));
    if (r.kind === 'receipt' && r.creditUsed > 0) lines.push(lnHtml('Store credit used', '−' + money(r.creditUsed)));
    if (r.kind === 'quote' && r.deposit > 0 && !r.convertedTo && !gone) lines.push(lnHtml('Left to collect', money(cents(r.total - r.deposit)), ' tot'));
    const body = lines.join('') + notes.map(x => `<div class="nt${x.tone ? ' ' + x.tone : ''}"><i aria-hidden="true"></i>${esc(x.text)}</div>`).join('');
    return body ? `<div class="money">${body}</div>` : '';
  }
  // Change due date (Trevor, Nov 13): register invoices that are not void or cancelled. One 'due' mark on the Payments tab; the
  // transaction date itself is never edited (Unit Stock timing). ed: { txnId, value, err } while the editor is open, else null.
  const canEditDue = r => r.kind === 'invoice' && !isQbo(r) && !isGone(r);
  function dueEditHtml(r, ed) {
    if (!ed || ed.txnId !== r.txnId) return '<button type="button" class="btn quiet due-ch" data-act="dueOpen">Change due date</button>';
    const busy = ed.busy ? ' disabled' : '';
    return `<div class="due-ed"><label for="dueIn">Due date</label><input type="date" id="dueIn" value="${esc(ed.value)}" min="${esc(r.date)}" max="${esc(dueMax(r.date))}"${busy}${ed.err ? ' aria-invalid="true" aria-describedby="dueErr"' : ''}>`
      + `<div class="due-f"><button type="button" class="btn primary sm" data-act="dueSave"${busy}>${ed.busy ? 'Saving…' : 'Save'}</button>`
      + (r.dueIsCustom ? `<button type="button" class="btn sm" data-act="dueAuto"${busy}>Back to 30 days</button>` : '')
      + `<button type="button" class="btn quiet sm" data-act="dueCancel"${busy}>Cancel</button></div>`
      + (ed.err ? `<div class="err" id="dueErr" role="alert">${esc(ed.err)}</div>` : '') + '</div>';
  }
  // Change date (Trevor, Nov 13: "set date when something was picked up"): receipts and invoices made on the register that are not void or
  // cancelled. One 'date' mark on the Payments tab; the sheet's date cell and the txn id are never touched. The sale moves to that day
  // everywhere (list, print, owed, the automatic due date = date + 30) and Unit Stock judges it at that day. ed: { txnId, value, err } while open.
  const canEditDate = r => (r.kind === 'invoice' || r.kind === 'receipt') && !isQbo(r) && !isGone(r);
  function dateEditHtml(r, ed, today) {
    if (!ed || ed.txnId !== r.txnId) return '<button type="button" class="btn quiet due-ch" data-act="dateOpen">Change date</button>';
    const busy = ed.busy ? ' disabled' : '';
    return `<div class="due-ed"><label for="dateIn">Sale date</label><input type="date" id="dateIn" value="${esc(ed.value)}" min="${L.DATE_MIN}" max="${esc(today || '')}"${busy}${ed.err ? ' aria-invalid="true" aria-describedby="dateErr"' : ''}>`
      + `<div class="due-h">Moves this sale to that day everywhere, Unit Stock too.${r.kind === 'invoice' ? ' The due date follows unless you set it by hand.' : ''}</div>`
      + `<div class="due-f"><button type="button" class="btn primary sm" data-act="dateSave"${busy}>${ed.busy ? 'Saving…' : 'Save'}</button>`
      + (r.dateIsCustom ? `<button type="button" class="btn sm" data-act="dateAuto"${busy}>Back to ${esc(fmtD(r.sheetDate))}</button>` : '')
      + `<button type="button" class="btn quiet sm" data-act="dateCancel"${busy}>Cancel</button></div>`
      + (ed.err ? `<div class="err" id="dateErr" role="alert">${esc(ed.err)}</div>` : '') + '</div>';
  }
  // The typed sale date: { date } to save ('' = back to the sheet's own date), { same: true } (nothing written) or { error } to show.
  function checkDate(r, text, today) {
    const v = s(text);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || addDays(v, 0) !== v) return { error: 'Pick a real date.' };
    if (v < L.DATE_MIN) return { error: `The date cannot be before ${fmtD(L.DATE_MIN)}.` };
    if (v > today) return { error: 'The date cannot be in the future.' };
    if (v === r.date) return { same: true };
    return { date: v === r.sheetDate ? '' : v };
  }
  const dateRows = (r, date, place, now) => [L.buildMarkRow({ kind: 'date', invoice_number: r.number, txnId: r.txnId, note: date, place: place || '' }, now)];
  const dueMax = date => (date ? String(Number(date.slice(0, 4)) + 5) + date.slice(4) : '');
  // The typed due date: { date } to save, { same: true } (unchanged: nothing written) or { error } to show.
  function checkDue(r, text) {
    const v = s(text), d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    if (!d || new Date(Date.UTC(+d[1], d[2] - 1, +d[3])).toISOString().slice(0, 10) !== v) return { error: 'Pick a real date.' };
    if (r.date && v < r.date) return { error: `The due date cannot be before the invoice date, ${fmtD(r.date)}.` };
    if (r.date && v > dueMax(r.date)) return { error: 'Pick a date within 5 years of the invoice date.' };
    return v === r.dueDate ? { same: true } : { date: v };
  }
  // The sentence added after a due date change for the Drive PDF: nothing when there is no PDF yet, else updated / will update / not updated.
  const driveNote = res => (res && res.ok ? (res.skipped ? '' : res.queued ? ' The Drive PDF will update when Google answers.' : ' The Drive PDF now shows the new date.') : ' The Drive PDF was not updated.');
  // The one Payments row for a due date change: date '' = back to automatic (invoice date + 30). Column J reads 'due'.
  const dueRows = (r, date, place, now) => [L.buildMarkRow({ kind: 'due', invoice_number: r.number, txnId: r.txnId, note: date, place: place || '' }, now)];
  // Order note (Trevor, Nov 13: "only saved per order", never printed): one quiet line under the panel's buttons, above the timeline, on
  // every register record (cancelled and void too), never on a QuickBooks record. Saved as one 'note' mark (ledger-data.js ORDER NOTE).
  // ed: the open editor { txnId, text, err, busy } or null. A record with no note of its own that was made from one with a note shows that
  // note read-only ("From Q11004: ..."). Worded apart from the customer Memo on purpose.
  function orderNoteHtml(r, ed) {
    if (isQbo(r)) return '';
    if (ed) {
      const busy = ed.busy ? ' disabled' : '';
      return `<div class="onote editing"><label class="onote-l" for="oNoteText">Order note · shop only, never printed or emailed</label>`
        + `<textarea id="oNoteText" maxlength="2000" rows="${Math.min(8, Math.max(3, s(ed.text).split('\n').length))}"${busy}${ed.err ? ' aria-invalid="true" aria-describedby="oNoteErr"' : ''}>${esc(ed.text)}</textarea>`
        + `<div class="onote-f"><span class="onote-h">Ctrl+Enter saves</span>`
        + `<button type="button" class="btn quiet sm" data-act="noteCancel"${busy}>Cancel</button><button type="button" class="btn primary sm" data-act="noteSave"${busy}>${ed.busy ? 'Saving…' : 'Save'}</button></div>`
        + (ed.err ? `<div class="err" id="oNoteErr" role="alert">${esc(ed.err)}</div>` : '') + '</div>';
    }
    const from = !r.orderNote && r.orderNoteFrom ? `<div class="onote-from"><span class="onote-l">From ${esc(r.orderNoteFrom.number)}</span><span class="onote-t">${esc(r.orderNoteFrom.text)}</span></div>` : '';
    return '<div class="onote-w">' + from + (r.orderNote
      ? `<button type="button" class="onote" data-act="noteOpen" title="Click to change the order note"><span class="onote-l">Order note · shop only</span><span class="onote-t">${esc(r.orderNote)}</span></button>`
      : `<button type="button" class="onote add" data-act="noteOpen"><svg class="i sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>Add order note<span class="onote-h">shop only</span></button>`) + '</div>';
  }
  // Keys in the order note box: Ctrl/Cmd+Enter saves (Enter alone is a new line), Escape cancels.
  const noteKey = e => (e.key === 'Escape' ? 'cancel' : e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing ? 'save' : '');
  // The typed note: { same: true } (nothing to write, clearing an empty note included) or { text } to save.
  const checkNote = (r, text) => { const v = L.orderNoteText(text); return v === (r.orderNote || '') ? { same: true } : { text: v }; };
  const noteRows = (r, text, place, now) => [L.buildMarkRow({ kind: 'note', invoice_number: r.number, txnId: r.txnId, note: text, place: place || '' }, now)];
  // A QuickBooks record's panel: the Mac (host.refreshQbo) gets the whole-file refresh; other computers get where to do it.
  const qboRefreshHtml = (canRefresh, refreshing, one = false) => (one
    ? `<div class="rq qr"><button type="button" class="btn sm" data-act="qboRefreshOne"${refreshing ? ' disabled' : ''}>${refreshing ? 'Refreshing…' : 'Refresh from QuickBooks'}</button><span>Updates just this record, takes about a second.</span></div>`
    : canRefresh
    ? `<div class="rq qr"><button type="button" class="btn sm" data-act="qboRefresh"${refreshing ? ' disabled' : ''}>${refreshing ? 'Refreshing… (takes a few minutes)' : 'Refresh from QuickBooks'}</button><span>Updates every QuickBooks record, takes a few minutes.</span></div>`
    : '<div class="rq qr"><span>Refresh from QuickBooks on the Mac. This computer shows the change by itself within about 10 minutes.</span></div>');
  // The buttons: one big button for the record's next step (owing invoice: Take payment; open quote: Convert to invoice), then two rows of
  // three boxes in fixed spots (one the record cannot use stays in place, disabled, its reason as the title), then More.
  const RAIL_BOXES = [['reprint', 'Print'], ['email', 'Email'], ['edit', 'Edit'], ['pdf', 'Download'], ['retype', 'Change type'], ['cancel', 'Cancel']];
  const RAIL_WHY = { edit: 'Edit: not for cancelled, void or QuickBooks sales', reprint: 'Print: not available', pdf: 'Download: not available here',
    email: 'Email: not for cancelled or void sales', retype: 'Change type: not for cancelled, void, internal, converted or QuickBooks records',
    cancel: 'Cancel: not for void, internal, converted or QuickBooks records' };
  function railActsHtml(acts, busy) {
    const big = acts.find(a => a.primary), off = busy ? ' disabled' : '';
    const pick = ([k, label]) => acts.find(a => a.act === k || (k === 'cancel' && (a.act === 'uncancel' || a.act === 'qboVoid'))) || { act: k, label, disabled: true, why: RAIL_WHY[k] };
    const box = a => `<button type="button" class="box${a.act === 'cancel' || a.act === 'qboVoid' ? ' del' : ''}" data-act="${a.act}"${a.disabled || busy ? ' disabled' : ''}${a.why ? ` title="${esc(a.why)}"` : ''}>${ICON[a.act === 'qboVoid' ? 'cancel' : a.act] || ''}<span>${busy === a.act ? 'Saving…' : esc(a.label)}</span></button>`;
    return (big ? `<button type="button" class="btn primary big" data-act="${big.act}"${off}>${ICON[big.act] || ''}<span>${busy === big.act ? 'Saving…' : esc(big.label.replace(/ · .*$/, ''))}</span></button>` : '')
      + `<div class="b3">${RAIL_BOXES.map(x => box(pick(x))).join('')}</div>`
      + `<button type="button" class="btn quiet mbtn" data-act="railMore" aria-haspopup="menu"${off}>More${ICON.down}</button>`;
  }
  // The one menu for a record: right-click a row, or More in the panel. Every action (Cancel sale reads "Remove (cancel sale)"), the
  // extras ([act, label]: credit, pay link status), then the type choices. Add pay link lives only in the email window now.
  function menuItems(r, acts, types, extra = []) {
    const items = acts.filter(a => !a.disabled && a.act !== 'retype' && a.act !== 'payLink').map(a => [a.act, a.act === 'cancel' && r.kind !== 'quote' ? 'Remove (cancel sale)' : a.label]).concat(extra);
    return types.length ? items.concat([['hint', 'Change type']], types) : items;
  }
  // The shop-wide Review QR switch (POS/shop-settings.js), a quiet line under the panel's buttons. status 'old_app': an app that refuses
  // the Settings tab shows the value it has and cannot change it.
  function reviewSwitchHtml(on, status, oldText) {
    const old = status === 'old_app';
    return `<div class="rq"><button type="button" class="rq-sw" role="switch" aria-checked="${on}" data-act="reviewQr"${old ? ` disabled title="${esc(oldText)}"` : ''}>`
      + `<i aria-hidden="true"></i>Review QR</button><span>${esc(old ? oldText : 'on receipts and invoices, every register')}</span></div>`;
  }
  const timelineHtml = hist => `<div class="tl"><h3>Timeline</h3><ol>${hist.map(e => `<li>${esc(e.t)}<span>${esc([fmtD(e.d), e.at].filter(Boolean).join(' · '))}</span>${e.before != null ? `<a class="rec" href="#" data-before="${e.before}">See it before this edit</a>` : ''}</li>`).join('')}</ol></div>`;
  // History's pay link option for the email window: invoices with a link, or that can get one. startMessage reuses the
  // host's own email builder: messages.token is the starting message prepared with PAY_TOKEN as the link, so a new url is swapped in.
  const PAY_TOKEN = 'MPE-PAY-LINK-TOKEN';
  function emailPayLink(r, url, canAdd, messages, add) {
    if (r.kind !== 'invoice' || (!url && !canAdd)) return undefined;
    return { url: url || '', canAdd: !url && !!canAdd, add, startMessage: u => (u && messages.token ? String(messages.token).split(PAY_TOKEN).join(u) : String(messages.plain || '')) };
  }
  // ---- Store credit (Part C, D17, D18). Balances come from the Payments tab every time (L.creditBalances); nothing stores one.
  // The words for a customer's balance in cents: '' (none), "Credit $40.00", or "Credit overdrawn −$5.00" (never hidden).
  const creditText = c => (c > 0 ? `Credit ${money(c / 100)}` : c < 0 ? `Credit overdrawn −${money(-c / 100)}` : '');
  const creditPill = c => (c ? `<span class="pill ${c < 0 ? 'late' : 'credit'}">${esc(creditText(c))}</span>` : '');
  // Give credit: one credit_given row with no sale on it. key: the picked customer (L.creditKey); reason is required.
  function giveCreditRows(key, amountText, reason, today, place, now) {
    if (!s(key)) return { error: 'Pick a customer first.' };
    const c = checkAmount(amountText, Infinity);
    if (c.error) return c;
    if (!s(reason)) return { error: 'Type a short reason, for example "Returned part".' };
    return { rows: [L.buildPaymentRow({ invoice_number: '', txnId: '', date: today, amount: c.amount, method: 'credit_given', note: s(reason).slice(0, 200), place: place || '', customer: key }, now)] };
  }
  // Take payment by store credit on an invoice. Reads the Payments tab (and the sale) fresh and caps with L.creditCap: when the cap is
  // now lower than asked, nothing is written and the sentence says how much is left. Returns { ok, cents } or { ok: false, cap, message }.
  async function takeCredit(h, r, amountCents, key, ctx, now) {
    const freshRows = await h.readPayments();
    const fm = await L.create({ txnRows: await h.readTransactions(), paymentRows: freshRows, today: h.honoluluToday ? h.honoluluToday() : undefined, yKnown: yKnownOf(h) });
    const fresh = fm.records.find(x => x.txnId === r.txnId);
    if (!fresh || !UNPAID.has(fresh.state)) return { ok: false, cap: 0, message: `${r.number} is not owing any more. Nothing was taken.` };
    const cap = L.creditCap(freshRows, key, Math.round(fresh.balance * 100), fm.records, ctx);
    if (!(amountCents > 0) || amountCents > cap) return { ok: false, cap, message: cap > 0 ? `Only ${money(cap / 100)} of store credit can be used now. Nothing was taken. Try again with that amount.` : 'This customer has no store credit left. Nothing was taken.' };
    const row = L.creditUseRow({ txnId: fresh.txnId, number: fresh.number, kind: fresh.kind }, amountCents, key, now, h.place || '');
    await h.appendPaymentRows([row]);
    return { ok: true, cents: amountCents, id: row[0] };
  }
  // D18: a sale that shows Refund due and has a customer moves the extra to store credit by itself. Runs on every History load, so a
  // credit row that failed after a save, or a customer added later, is picked up; the fixed ids (credit_<txnId>) make two Histories safe.
  // Only a sale whose newest 'edit' mark (payRows: the Payments tab) is on or after `from` moves: an older Refund due may already be
  // refunded in cash, so it keeps showing "Refund due $X".
  async function moveCredits(h, records, ctx, now, payRows, from = CREDIT_FROM) {
    const log = L.parseMarks(payRows || []).editLog, cut = Date.parse(from);
    const edited = m => Math.max(-Infinity, ...((log[m.record.txnId] || []).map(e => Date.parse(e.at)).filter(Number.isFinite))) >= cut;
    const rows = L.pendingCreditMoves(records, ctx).filter(edited).map(m => L.autoCreditRow(m.record, m.cents, m.key, now, h.place || '')).filter(Boolean);
    if (rows.length) await h.appendPaymentRows(rows);
    return rows.length;
  }
  // The customer's newest live Give credit row (no sale on it), for its Undo; null when there is none.
  function lastGiven(payRows, key, ctx) {
    const live = L.livePayments(L.parsePayments(payRows));
    return live.filter(p => p.method === 'credit_given' && !p.txnId && L.resolveCredit(p.customer, ctx) === key).sort((a, b) => lt(b.recorded_at, a.recorded_at))[0] || null;
  }
  function helcimLookupText(result) {
    if (!result?.ok) return result?.message || 'Could not check this request in Helcim.';
    const lines = [result.invoiceNumber + ' · ' + money(result.amount), 'Helcim status: ' + result.status];
    const labels = { pending: 'pending', processing: 'processing', cleared: 'cleared', returned: 'returned', declined: 'declined', cancelled: 'cancelled' };
    for (const tx of result.achTxns || []) lines.push('ACH ' + (labels[tx.state] || 'unconfirmed') + ' · ' + money(tx.amount));
    for (const tx of result.cardTxns || []) lines.push('Card approved · ' + money(tx.amount));
    if (result.achError) lines.push('ACH unconfirmed. ' + result.achError);
    if (result.status === 'PAID' && !result.achTxns?.length && !result.cardTxns?.length) lines.push('Payment method and clearance unconfirmed.');
    return lines.join('\n');
  }

  const pure = { helcimLookupText, fmtDList, qboOneOutcome, qboMergeOne, QBO_ONE_TEXT, colsDefault, colsClamp, COLS_KEY, LOCK, STALE_LOOK, editTitleHtml, editRailHtml, docLineHtml, custCardHtml, peopleHtml, memoHtml, memoKey, memoFields, memoFirstLine, custNameHtml, customerRef, railTopHtml, railMoneyHtml, canEditDue, dueEditHtml, checkDue, dueRows, canEditDate, dateEditHtml, checkDate, dateRows, driveNote, orderNoteHtml, noteKey, checkNote, noteRows, qboRefreshHtml, HIDE_CANCELLED_MS, ARCHIVE_DAYS, cancelGone, nextHideAt, keepSelection, groupOpen, openRows, menuItems, reviewSwitchHtml, timelineHtml, emailPayLink, PAY_TOKEN, CREDIT_FROM, creditDue, creditText, creditPill, giveCreditRows, takeCredit, moveCredits, lastGiven, editFlow, followUpRuns, followUpText, railActsHtml, SALES_SUBS, MISSING_FIELDS, documentUnchanged, nextSelection, custEditStart, custEditModel, custEditHtml, custSuggest, custPick, custTyped, PICK_LOCK, CUST_KEYS, customerPatch, customerChange, editOutcomeText, qboSavable, qboBulkList, qboPatch, qboOutcome, qboEndText, makeToast, qboMissingOf, qboWeekOf, qboWeekText, qboMissingRows, qboMissingLabel, QBO_MISSING_UI, txnBlock, qboSaveBar, runQboSave, qboAsOf, qboBar, runQboRefresh, qboLoader, qboNote, byNewest, TAX_RATE, SECTIONS, INVOICE_SUBS, QUOTE_SUBS, METHOD_LABEL, decorate, statusOf, buildView, subCounts, actionsFor, FILTERS, checkAmount, filterRecords,
    buildCustomerView, customerSource, customerBalance, newInvoiceTxn, historyFor, requestFromRecord, factsFromRequest: L.factsFromRequest, documentPages: L.documentPages, paymentRowsFor, canReusePayLink, addPayLink, helcimPickup, HELCIM_RECHECK_MS, loadUi, saveUi, placeOf, money, fmtD };

  // ------------------------------------------------------------------ page
  // A saved document shows without waiting for the next sheet read. The register writes localStorage 'mpe_print_history' on every save,
  // which fires 'storage' in this page. After a short pause the model is rebuilt from the last sheet rows plus this computer's unsent
  // documents (host.readTransactionsLocal: no Sheets call), keeping payments, marks and customers from the last full load. It waits while
  // an edit or a load is running or History is hidden (no timer then: it runs once when shown or when the load ends), and drops its
  // result if a load started meanwhile (that load reads storage itself).
  function localRefresh({ st, host, create, adopt, draw, hidden, snapshot = () => root.localStorage.getItem('mpe_print_history'), setTimer = setTimeout, clearTimer = clearTimeout, ms = 300 }) {
    // A missed storage event must still reveal a new sale. Compare the raw value before parsing or merging QuickBooks.
    function readSnapshot() { try { return snapshot(); } catch (_) { return undefined; } }
    let dirty = false, timer = 0, seen = readSnapshot();
    async function flush(force) {
      const h = host();
      const current = force || dirty ? readSnapshot() : undefined;
      if (force && (current === undefined || current !== seen)) dirty = true;
      if (!dirty || !h || !h.readTransactionsLocal || st.phase !== 'ready' || st.edit || st.loadOn || hidden()) return;
      dirty = false;
      const seq = st.loadSeq;
      let model;
      try {
        const tx = h.readTransactionsLocal();
        if (!tx) return;
        model = await create(tx);
      } catch (_) { return; } // the next full load shows it
      if (st.loadSeq !== seq || st.phase !== 'ready' || st.edit) { dirty = true; return; }
      adopt(model);
      seen = current;
      draw();
    }
    return {
      flush,
      hold() { clearTimer(timer); timer = 0; },
      onStorage(e) {
        if (!e || e.key !== 'mpe_print_history') return;
        dirty = true;
        clearTimer(timer); timer = 0;
        if (!hidden()) timer = setTimer(() => { timer = 0; flush(); }, ms);
      },
    };
  }
  // Visibility and the desktop shown message can arrive during the same swipe.
  function returnRefresh({ st, hidden, local, load, resume, setTimer = setTimeout, clearTimer = clearTimeout }) {
    let timer;
    function cancel() { clearTimer(timer); timer = null; }
    function show() {
      cancel();
      timer = setTimer(async () => {
        timer = null;
        if (hidden() || st.loadOn || (st.edit && st.edit.defer())) return;
        await local.flush(true);
        if (hidden() || st.loadOn || st.edit) return;
        if (!st.loadedAt || Date.now() - st.loadedAt >= 60000) return load();
        resume();
      }, 350);
    }
    return { show, cancel };
  }
  function boot() {
    const doc = root.document;
    const $ = id => doc.getElementById(id);
    const store = (() => { try { return root.sessionStorage; } catch (_) { return null; } })();
    const ui = store ? loadUi(store) : { ...DEFAULT_UI, closed: [], opened: [] };
    const st = { phase: 'loading', model: null, records: [], payRows: [], custRows: [], qboCustomers: [], cust: null, custRev: 0, recLimit: 100, backTo: '', marks: { drafts: {}, edits: {} }, local: { drafts: {} },
      today: '', busy: '', edit: null, template: null, docKey: '', pages: null, docErr: '',
      qbo: null, qboVersion: '', qboAt: 0, qboBusy: false, qboWarned: false, qboAgain: false, helcimOk: false, helcimAt: { at: 0 }, helcimBusy: false, helcimWhen: 0, looks: {}, hcStatuses: {}, qboRun: null, qboTried: false, qboGenerated: '', refreshing: false, refreshFailed: false, rev: 0, limit: PAGE, view: null, loadOn: 0, loadSeq: 0, noteEdits: {} };
    const host = () => root.MPELedgerHost;
    const memoOn = () => !!(host() && host().memoReady && host().memoReady()); // an app that cannot read Customers column K shows no memo
    const shop = () => host() && host().shopSettings;
    const reviewOn = () => !!shop() && shop().get('review_qr') === 'on';
    const requestOf = r => requestFromRecord(r, { review: reviewOn(), payLink: !!linkFor(r), paymentOptions: linkMark(r)?.paymentOptions });
    // Review QR: shows the new state at once here; the row goes to the Settings tab in the background (other computers within 5 minutes).
    function reviewToggle() {
      const ss = shop();
      if (!ss) return;
      ss.set('review_qr', reviewOn() ? 'off' : 'on').catch(e => { toast(s(e && e.message) || 'Saved on this computer. It is shared when the sheet answers.'); draw(); });
      draw();
    }
    const remember = () => { if (store) saveUi(store, ui); };
    const recById = id => st.records.find(r => r.txnId === id);
    const byId = id => (ui.section === 'customers' ? (st.cust && st.cust.map.get(id)) : recById(id)); // the selected row of the section on screen
    // Customers are grouped once per change of records or Customers-tab rows, not per keystroke.
    function customers() {
      const key = st.rev + ':' + st.custRev;
      if (!st.cust || st.cust.key !== key) {
        const list = L.buildCustomers({ qbo: st.qboCustomers, sheetRows: st.custRows, records: st.records });
        st.cust = { key, list, map: new Map(list.map(c => [c.id, c])) };
      }
      return st.cust;
    }
    // Store credit: ctx is the { qbo, sheetRows } object buildCustomers groups by (kept while those two stay the same); credits() is
    // { creditKey: cents } from the Payments tab, or null when this app cannot read column K (creditReady false: no credit anywhere).
    function ctx() {
      if (!st.ctx || st.ctx.qbo !== st.qboCustomers || st.ctx.sheetRows !== st.custRows) st.ctx = { qbo: st.qboCustomers, sheetRows: st.custRows };
      return st.ctx;
    }
    function credits() {
      const h = host();
      if (!(h && h.creditReady && h.creditReady())) return null;
      const c = ctx();
      if (!st.bal || st.bal.p !== st.payRows || st.bal.r !== st.records || st.bal.c !== c) st.bal = { p: st.payRows, r: st.records, c, map: L.creditBalances(st.payRows, st.records, c) };
      return st.bal.map;
    }
    const creditOf = key => { const b = credits(); return b && key ? b[key] || 0 : 0; };

    // The model from sheet rows plus what the last full load kept (payments, marks, customers). Shared by load() and the local refresh.
    const createModel = tx => L.create({ txnRows: tx || [], paymentRows: st.payRows, drafts: st.marks.drafts, today: st.today, yKnown: yKnownOf(host()) });
    function adopt(model) {
      st.model = model;
      if (st.qbo) model.addQbo(st.qbo, st.today); // QuickBooks copy already downloaded: merge before the first draw
      setRecords(model.records);
    }
    // One load at a time is counted so a local refresh never races it; when the last one ends a waiting local refresh runs.
    async function load(noMove, savedCheck) {
      st.loadOn++; st.loadSeq++;
      const task = st.reading = loadRun(noMove, savedCheck);
      try { return await task; } finally { st.loadOn--; if (st.reading === task) st.reading = null; local.flush(); }
    }
    async function loadRun(noMove, savedCheck) {
      const h = host();
      if (!h) { st.phase = 'nohost'; return draw(); }
      if (h.shopSettings && !st.shopStarted) { // background only: page load, every 5 minutes, window shown again; never on a print
        st.shopStarted = true;
        h.shopSettings.subscribe(() => { if (st.phase === 'ready' && !st.edit) draw(); });
        h.shopSettings.start(root);
      }
      if (!st.model) { st.phase = 'loading'; draw(); }
      let fresh = false;
      try {
        const [tx, pay, mk, cu] = await Promise.all([h.readTransactions(), h.readPayments(), h.readMarks ? h.readMarks() : null,
          h.readCustomers ? h.readCustomers().catch(() => st.custRows) : st.custRows]); // customer rows are extra: a failure keeps the last ones
        st.custRows = cu || []; st.custRev++;
        st.today = (h.honoluluToday && h.honoluluToday()) || L.honoluluToday();
        st.payRows = pay || [];
        st.marks = { drafts: { ...((mk && mk.drafts) || {}), ...st.local.drafts }, edits: { ...((mk && mk.edits) || {}) }, before: (mk && mk.before) || {}, log: (mk && mk.log) || {}, sent: (mk && mk.sent) || {}, paylinks: (mk && mk.paylinks) || {}, editLog: (mk && mk.editLog) || {}, dues: (mk && mk.dues) || {} };
        adopt(await createModel(tx));
        st.loadedHost = h; st.loadedAt = Date.now(); st.phase = 'ready'; fresh = true; st.loadFresh = (st.loadFresh || 0) + 1; // counts loads that really read the sheet
      } catch (e) {
        st.phase = e && e.code === 'not_signed_in' ? 'signedout' : (st.model ? 'ready' : 'error');
        if (st.model && !savedCheck) toast('Could not refresh. Showing what was loaded before.');
      }
      // D18: overpaid sales with a customer move to store credit now (also the retry after a failed credit row). Once per load.
      if (!noMove && fresh && credits()) { // never on the rows of an earlier load (this one failed)
        let moved = 0;
        try { moved = await moveCredits(h, st.records, ctx(), Date.now(), st.payRows); } catch (_) { /* the sale keeps "Refund due $X"; the next load tries again */ }
        if (moved) return load(true);
      }
      draw();
      loadQbo();
      if (st.want && st.phase === 'ready') showSale(st.want);
      if (st.phase === 'ready') { if (ui.section === 'invoices') helcimCheck(false); else helcimReady(); }
      return fresh;
    }
    function setRecords(list) { st.records = decorate(list); st.rev++; st.view = null; }
    const frameHidden = () => { try { return !!(root.frameElement && root.frameElement.hidden); } catch (_) { return false; } }; // the website's History iframe
    const local = localRefresh({ st, host, create: createModel, adopt, draw: () => draw(), hidden: () => doc.visibilityState === 'hidden' || frameHidden() });

    // QuickBooks history arrives after the sheet is on screen. Failure leaves the sheet as it was.
    const loadQbo = qboLoader(st, host, {
      apply: data => { st.qbo = L.qboRecords(data); setRecords(st.model.addQbo(st.qbo, st.today)); },
      loading: on => { $('qbNote').hidden = !on; if (on) $('qbNote').textContent = 'Loading QuickBooks history…'; },
      failed: () => toast('QuickBooks history could not load. Showing the sales sheet only.'),
      done: () => { if (st.phase === 'ready') { draw(); if (st.want) showSale(st.want, true); } },
    });

    // A visible invoice waiting for confirmation follows the existing Drive refresh cycle.
    function watchVoid(r) {
      clearTimeout(st.voidTimer);
      if (!r?.voidWaiting || doc.hidden || frameHidden()) return;
      const delay = Math.max(1000, (st.qboAt || Date.now()) + QBO_RECHECK_MS - Date.now());
      st.voidTimer = setTimeout(() => {
        if (doc.hidden || frameHidden() || ui.sel !== r.txnId || st.edit) return;
        st.qboAt = 0;
        loadQbo();
      }, delay);
    }

    // Read local settings again on opening Invoices or an invoice email so changes apply immediately.
    const linkMark = r => (st.marks.paylinks || {})[r.txnId] || (st.marks.paylinks || {})[r.number];
    const rawLink = r => linkMark(r)?.url || '';
    const staleLink = r => !!rawLink(r) && L.payLinkStale(r, st.marks);
    const linkFor = r => (!st.helcimOk || !canReusePayLink(r, linkMark(r), st.hcSettings) || staleLink(r) ? '' : rawLink(r)); // a stale link (R5) is never emailed; Add pay link offers a new one
    const helcimState = r => ({ connected: st.helcimOk, link: linkFor(r) });
    async function helcimReady() {
      const h = host();
      let info;
      try { info = await h?.helcim?.ready(); } catch (_) { info = null; }
      if (h !== host()) return false;
      const changed = st.helcimOk !== !!info?.connected;
      st.helcimOk = !!info?.connected;
      st.hcSettings = info?.settings;
      if (changed && st.phase === 'ready') draw();
      return st.helcimOk;
    }
    // On opening the Invoices list (force = false, at most once per 10 minutes) and on Check Helcim (force): record what Helcim reports.
    async function helcimCheck(force) {
      if ((ui.section !== 'invoices' && !force) || st.helcimBusy || !(await helcimReady()) || st.helcimBusy) return;
      st.helcimBusy = true; drawHelcimBar();
      try {
        st.helcimAt.target = force ? ui.sel : '';
        const out = await helcimPickup(host(), st.records, st.payRows, st.marks.paylinks || {}, st.helcimAt, Date.now(), force, staleLink, st.hcSettings?.autoRecord !== false);
        if (!out.skipped) {
          st.helcimWhen = out.error ? 0 : Date.now();
          st.helcimCount = out.total > out.checked ? ' (' + out.checked + ' of ' + out.total + ')' : '';
          Object.assign(st.looks, out.looks);
          Object.assign(st.hcStatuses, out.statuses);
          if (out.error) toast('Helcim could not be checked. ' + out.error);
          else if (out.added) { st.helcimBusy = false; await load(); toast(out.returned ? 'ACH returned. Check the invoice balance.' : 'Helcim payment recorded.'); }
          else if (force) toast(Object.values(out.looks).find(Boolean) || Object.values(out.statuses).find(Boolean) || 'Helcim checked. Nothing new.');
        }
      } catch (_) { toast('Helcim could not be checked. Nothing was recorded.'); }
      st.helcimBusy = false; draw();
    }
    function drawHelcimBar() {
      const el = $('hcBar');
      el.hidden = !(st.helcimOk && ui.section === 'invoices');
      if (el.hidden) return;
      const min = st.helcimWhen ? Math.floor((Date.now() - st.helcimWhen) / 60000) : -1;
      el.innerHTML = `<button class="btn quiet" data-act="hcCheck"${st.helcimBusy ? ' disabled' : ''}>${st.helcimBusy ? 'Checking Helcim…' : 'Check Helcim'}</button>`
        + (host()?.helcim?.lookup ? '<button class="btn quiet" data-act="hcLookup">Look up request</button>' : '')
        + (min >= 0 && !st.helcimBusy ? `<span>${min < 1 ? 'Checked just now' : `Checked ${min} min ago`}${st.helcimCount || ''}</span>` : '');
    }
    // The "QuickBooks as of" line, amber when stale, with the Mac's Refresh button or "Refresh on the Mac" on the others.
    function drawQbo() {
      const h = host(), el = $('qbAsOf');
      const m = qboBar({ loading: !st.qboTried && !!(h && h.readQboHistory), loaded: !!st.qbo, generatedAt: st.qboGenerated,
        canRefresh: !!(h && h.refreshQbo), refreshing: st.refreshing, failed: st.refreshFailed }, Date.now());
      const sv = qboSaveBar(qboBulk().length, st.qboSaving, !!(h && h.editSession)), miss = m.text ? qboMissingRows(st.records, st.today).length : 0;
      el.hidden = !m.text;
      el.innerHTML = m.text ? `<span class="${m.stale ? 'stale' : ''}">${esc(m.text)}</span>`
        + (m.control === 'button' ? `<button class="btn quiet" data-act="qboRefresh"${m.busy || st.busy || st.refreshingOne ? ' disabled' : ''}>${esc(m.label)}</button>` : `<span>${esc(m.label)}</span>`)
        + (sv ? `<button class="btn quiet qsave" data-act="qboSaveAll" title="Save the QuickBooks customer onto each matched sale"${sv.busy || st.busy ? ' disabled' : ''}>${esc(sv.label)}</button>` : '')
        + (miss ? `<button class="btn quiet qsave" data-act="qboMissing" title="Show the units sold in the last 30 days that are not in QuickBooks">${esc(qboMissingLabel(miss))}</button>` : '')
        + (m.error ? `<span class="stale">${esc(m.error)}</span>` : '') : '';
    }
    async function refreshQbo() {
      const h = host();
      if (st.refreshing || st.refreshingOne || st.busy || !h || !h.refreshQbo) return;
      st.refreshing = true; st.refreshFailed = false; draw(); // the header bar and a QuickBooks record's panel button both show it
      const was = st.qboGenerated;
      const out = await runQboRefresh(h, async () => { st.qboAt = 0; await loadQbo(); }, { generated: () => st.qboGenerated });
      st.refreshing = false; st.refreshFailed = out === 'failed'; draw();
      // Only this press, only when it brought a new file and nothing else is going on: fill the buyers by itself, then the weekly check.
      if (out !== 'done') return;
      const week = () => qboWeekText(qboWeekOf(st.records));
      if (st.qboGenerated !== was && !st.busy && !st.edit && h.editSession && qboBulk().length) return saveQboBuyers(week);
      notify(week());
    }
    // One QuickBooks record (the panel's button): no waiting for the file, no buyer auto-save. The server patched the shared file too.
    async function refreshQboOne(r) {
      const h = host();
      if (!r || !isQbo(r) || st.refreshing || st.refreshingOne || st.busy || !h || !h.refreshQboOne) return;
      const id = String(r.txnId).replace(/^qbo:/, '');
      st.refreshingOne = true; draw();
      let res; try { res = await h.refreshQboOne(r.kind, id); } catch (_) { res = null; }
      st.refreshingOne = false;
      const out = qboOneOutcome(res);
      if (out === 'updated' || out === 'gone') {
        st.qbo = qboMergeOne(st.qbo, st.qboCustomers, r.kind, id, out === 'updated' ? res.record : null);
        setRecords(st.model.addQbo(st.qbo, st.today));
        if (out === 'gone' && ui.sel === r.txnId) ui.sel = '';
      }
      draw(); toast(QBO_ONE_TEXT[out]);
    }
    const qboBulk = () => qboBulkList(st.records, pendingIds(), parkedIds());
    // "Save N buyers": one load first (fresh rows), the sales one by one, one load at the end.
    async function saveQboBuyers(extra = () => '') {
      const h = host();
      if (st.busy || !h || !h.editSession) return;
      st.busy = 'qboSave'; st.qboSaving = { at: 0, n: qboBulk().length }; draw();
      const t = { saved: 0, skipped: 0, check: 0, stop: '' };
      try {
        const was = st.loadFresh;
        await load();
        if (st.loadFresh === was) { st.busy = ''; st.qboSaving = null; draw(); notify('Could not read the sheet just now, so nothing was saved. Try again.' + (extra() && ' ' + extra())); return; } // the rows may be old: write nothing
        await runQboSave(h, qboBulk(), { totals: t, progress: (at, n) => { st.qboSaving = { at, n }; drawQbo(); } });
      } catch (_) { t.stop = 'error'; }
      st.busy = ''; st.qboSaving = null;
      notify(qboEndText(t) + (extra() && ' ' + extra()), t.stop === 'rows');
      return load();
    }
    // "Save to this sale": the same one save, for one sale.
    function saveQboBuyer(r) {
      const h = host();
      if (!qboSavable(r) || !h || !h.editSession) return;
      run('qboSave', async () => editOutcomeText(r, await h.editSession(r, qboPatch(r, r.qboBuyer.fill), { cardFee: cardFeeOf(r) > 0, storeCredit: r.creditUsed || 0 })));
    }

    function draw() {
      const list = $('list');
      if (st.phase !== 'ready') {
        const msg = {
          loading: 'Loading sales…',
          nohost: 'Waiting for the register to connect…',
          signedout: 'Not signed in to Google. Sign in on the register, then come back here.',
          error: 'Could not load the sales sheet.',
        }[st.phase];
        $('main').hidden = true; $('state').hidden = false;
        $('state').innerHTML = `<p>${msg}</p>${st.phase === 'error' || st.phase === 'signedout' ? '<button class="btn" data-act="retry">Try again</button>' : ''}`;
        return;
      }
      $('main').hidden = false; $('state').hidden = true;
      drawQbo(); drawHelcimBar();
      const counts = ui.section === 'invoices' || ui.section === 'quotes' ? subCounts(st.records, st.today) : ui.section === 'sales' ? { missing: L.missingInfo(st.records, 'any').length } : {};
      $('sections').innerHTML = SECTIONS.map(([k, label]) => `<button data-section="${k}" aria-pressed="${ui.section === k}">${label}</button>`).join('');
      const subs = ui.section === 'invoices' ? [['invSub', INVOICE_SUBS]] : ui.section === 'quotes' ? [['quoteSub', QUOTE_SUBS]]
        : ui.section === 'sales' ? [['salesSub', SALES_SUBS]].concat(ui.salesSub === 'missing' ? [['missField', MISSING_FIELDS]] : []) : [];
      // One row of drop-downs under the search box on every section: what to show (Invoices, Quotes, Sales), date and source, or the
      // customer filter and sort. Fixed height, never wraps.
      const subSel = subs.map(([key, list]) => { const def = list[0][0], cur = list.some(x => x[0] === ui[key]) ? ui[key] : def;
        return `<select data-filter="${key}" aria-label="${key === 'missField' ? 'Missing' : 'Show'}" class="${cur !== def ? 'on' : ''}">${list.map(([k, label]) =>
        `<option value="${k}"${cur === k ? ' selected' : ''}>${esc(label)}${counts[k] != null && ['unpaid', 'overdue', 'open', 'missing'].includes(k) ? ` (${counts[k]})` : ''}</option>`).join('')}</select>`; }).join('');
      const inCust = ui.section === 'customers';
      $('q').placeholder = SEARCH_HINT[ui.section] || SEARCH_HINT.recent;
      $('searchHint').textContent = inCust ? 'Name, company, phone or email' : 'Name, company, phone, part #, serial #, invoice or quote number';
      $('q').setAttribute('aria-label', $('q').placeholder);
      const fkeys = inCust ? ['cShow', 'cSort'] : [ui.section === 'invoices' ? 'invoiceWhen' : 'when', 'src'];
      $('filters').innerHTML = subSel + fkeys.map(k => `<select data-filter="${k}" aria-label="${k === 'cSort' ? 'Sort' : 'Filter'}" class="${ui[k] ? 'on' : ''}">${(FILTERS[k === 'invoiceWhen' ? 'when' : k]).map(([v, label]) => `<option value="${v}"${ui[k] === v ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select>`).join('');
      const now = Date.now(), view = currentView(now);
      const rows = view.rows, shown = openRows(view, ui);
      // In Missing info a filled-in sale leaves the list: the selection moves to the next row down, else the one above, else nothing.
      const missing = ui.section === 'sales' && ui.salesSub === 'missing', was = missing && st.missRows && st.missRows.includes(ui.sel) ? st.missRows.indexOf(ui.sel) : -1;
      if (was >= 0 && !rows.some(r => r.txnId === ui.sel)) ui.sel = nextSelection(st.missRows, ui.sel, rows.map(r => r.txnId)) || (rows[0] ? rows[0].txnId : '');
      st.missRows = missing ? rows.map(r => r.txnId) : null;
      // A record that leaves the view (just paid) stays selected; a cancelled one that was on screen and timed out moves to the first row.
      ui.sel = keepSelection(ui.sel, byId(ui.sel), shown, st.selShown, now);
      st.selShown = shown.some(r => r.txnId === ui.sel) ? ui.sel : '';
      hideTimer(now);
      const at = shown.findIndex(r => r.txnId === ui.sel);
      if (at >= st.limit) st.limit = at + 1; // arrow keys walk past the drawn rows
      let room = st.limit;
      const keep = list.scrollTop;
      list.innerHTML = view.groups.length ? view.groups.map(g => {
        const open = !g.label || groupOpen(g, view, ui); // Archived quotes start shut, open in search
        const body = g.rows.slice(0, open ? Math.max(0, room) : PAGE).map(inCust ? custRowHtml : rowHtml).join(''); // a shut group's rows use none of the page
        if (open) room -= g.rows.length;
        if (!g.label) return `<div class="flat">${body}</div>`;
        return `<details data-g="${g.key}"${g.collapsed ? ' data-c="1"' : ''} ${open ? 'open' : ''}><summary class="${g.tone === 'late' ? 'red' : ''}">${ICON.right}${esc(g.label)} ${view.search ? '' : `<span class="ct">${g.count}</span>`}<span class="tot num">${g.total == null ? '' : money(g.total)}</span></summary>${body}</details>`;
      }).join('') + (shown.length > st.limit ? `<button class="btn more" data-act="more">Show ${Math.min(PAGE, shown.length - st.limit)} more of ${(shown.length - st.limit).toLocaleString('en-US')} left</button>` : '')
        : `<div class="empty">${esc(view.empty)}${view.search ? '<br><button class="btn" style="margin-top:10px" data-act="clearSearch">Clear search</button>' : ''}</div>`;
      list.scrollTop = st.firstDraw ? keep : ui.scroll;
      st.firstDraw = true;
      list.querySelectorAll('details').forEach(el => el.addEventListener('toggle', () => {
        const k = el.dataset.g;
        if (el.dataset.c) { if (!s(ui.q)) { ui.opened = ui.opened.filter(x => x !== k); if (el.open) ui.opened.push(k); } }
        else { ui.closed = ui.closed.filter(x => x !== k); if (!el.open) ui.closed.push(k); }
        remember();
      }));
      if (inCust) drawCustomer(byId(ui.sel)); else drawRecord(byId(ui.sel));
      // D15: while an edit is open the left list collapses to a thin edge and takes no input; the panel holds the customer editor.
      const editing = !!st.edit;
      $('main').classList.toggle('editing', editing);
      doc.querySelector('.left').inert = editing;
      drawEdit(); // after the collapse or the expand: the slot moved, so the rect goes again
      remember();
    }

    // buildView is pure: rebuilt only when the records or the section / sub-tab / search change, or a cancelled record times out
    // (the key counts the cancels older than HIDE_CANCELLED_MS), not on every selection. Show more survives a time-out rebuild.
    const cancelTimes = () => { if (st.cxRev !== st.rev) { st.cxRev = st.rev; st.cx = st.records.filter(r => r.state === 'cancelled').map(r => Date.parse(r.cancelledTs)).filter(Number.isFinite); } return st.cx; };
    function currentView(now = Date.now()) {
      const inCust = ui.section === 'customers';
      const base = [st.rev, inCust ? st.custRev : '', ui.section, ui.invSub, ui.quoteSub, ui.salesSub, ui.missField, ui.when, ui.invoiceWhen, ui.src, ui.cShow, ui.cSort, s(ui.q), st.today].join('\u0001');
      const key = base + '\u0001' + (inCust ? '' : cancelTimes().filter(t => t <= now - HIDE_CANCELLED_MS).length);
      if (!st.view || st.view.key !== key) {
        const v = inCust ? buildCustomerView(customers().list, ui, st.today) : buildView(st.records, ui, st.today, now);
        if (!st.view || st.view.base !== base) st.limit = PAGE;
        st.view = { key, base, ...v, rows: v.groups.flatMap(g => g.rows) };
      }
      return st.view;
    }
    // One timer to the next cancelled record's time-out, replaced on every draw; none while the window is hidden (showing it reloads).
    function hideTimer(now) {
      clearTimeout(st.hideT); st.hideT = 0;
      const at = doc.visibilityState === 'hidden' ? 0 : nextHideAt(cancelTimes(), now);
      st.hideAt = at;
      if (at) st.hideT = setTimeout(() => { st.hideT = 0; if (st.phase === 'ready' && !st.edit) draw(); }, at - now + 50);
    }

    const sentOf = r => (st.marks.sent || {})[r.txnId] || (st.marks.sent || {})[r.number]; // the emailed date: the panel's "Emailed ..." and the list's Sent tag
    // Row: who (or the top item), total; then date and time, and the type with its status for invoices.
    function rowHtml(r) {
      const paid = r.kind === 'invoice' && r.state === 'paid'; // fully paid: a check mark replaces the Sent tag (report 8262d05c)
      const converted = r.kind === 'quote' && r.convertedTo
        ? `<span class="converted" role="img" aria-label="Converted to ${esc(r.convertedTo)}" title="Converted to ${esc(r.convertedTo)}"><svg width="1em" height="1em" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 2v4a4 4 0 0 0 4 4h8m-4-4 4 4-4 4"/></svg></span>` : '';
      const owing = r.kind === 'invoice' && UNPAID.has(r.state); // the due status takes the time's place on the date line (Trevor, Nov 6)
      const hc = st.helcimOk && r.kind === 'invoice' && (st.looks[r.txnId] ? (st.looks[r.txnId] === 'ACH returned' ? 'ACH returned' : 'Needs a look') : st.hcStatuses[r.txnId]);
      const when = [fmtDList(r.date, st.today), hc || (owing ? '' : fmtT(r.time))].filter(Boolean).join(' · ');
      // Type spot (Trevor, Nov 2): only Cancelled, Repair, Invoice or Quote, in that order; a sale shows nothing. Labor makes it Repair.
      const repair = (r.items || []).some(i => /labor/i.test(i.pn) || /labor/i.test(i.desc));
      const kind = r.state === 'cancelled' ? '<b class="k-cancel">Cancelled</b>' : repair ? '<b class="k-repair">Repair</b>' : r.kind === 'receipt' ? '' : `<b class="k-doc">${esc(KIND_LABEL[r.kind])}</b>`;
      return `<button class="row${r.state === 'void' || r.state === 'cancelled' ? ' is-void' : ''}" role="option" data-id="${esc(r.txnId)}" aria-selected="${r.txnId === ui.sel}">
        <span class="nm${r.qboBuyer || !(r.company || r.name) ? ' noname' : ''}">${esc(r.qboBuyer ? 'QuickBooks buyer: ' + r.qboBuyer.name : who(r))}</span><span class="amt num">${money(UNPAID.has(r.state) ? r.balance : r.total)}</span>
        <span class="sub num">${esc(when)}${owing ? `<span class="due-count${r.state === 'overdue' ? ' late' : ''}">${esc(statusOf(r, st.today).text)}</span>` : ''}</span><span class="when">${paid ? '<span class="paid" role="img" aria-label="Paid" title="Paid">\u2713</span>' : sentOf(r) ? '<span class="sent" title="Emailed">Sent</span>' : ''}${converted}${kind}</span></button>`;
    }

    // Customer row: name, what is owed, then contact and last activity.
    function custRowHtml(c) {
      const sub = [c.company ? c.name : '', c.phone].filter(Boolean).join(' · ');
      const last = c.last ? 'Last ' + (c.last.slice(0, 4) === st.today.slice(0, 4) ? fmtD(c.last) : fmtDY(c.last)) : 'No sales yet';
      const n = c.count ? ` · ${c.count} record${c.count === 1 ? '' : 's'}` : '';
      const cr = creditOf(c.id); // a buildCustomers id is the customer's credit key
      return `<button class="row" role="option" data-id="${esc(c.id)}" aria-selected="${c.id === ui.sel}">
        ${custNameHtml(c, memoOn())}<span class="amt num">${c.balance > 0 ? money(c.balance) : ''}</span>
        <span class="sub num">${cr ? `<b class="cr${cr < 0 ? ' late' : ''}">${esc(creditText(cr))}</b>${sub ? ' · ' : ''}` : ''}${esc(sub)}</span><span class="when muted">${esc(last + n)}${c.inactive ? ' · Inactive' : ''}</span></button>`;
    }

    // Customer view: contact block and the 2026 balance in the middle, then every record newest first; actions on the right.
    function drawCustomer(c) {
      st.docKey = ''; // a document still being drawn must not land here
      $('note').innerHTML = '';
      if (st.memoEdit && (!c || st.memoEdit.id !== c.id)) st.memoEdit = null; // another customer: the open memo box closes
      if (st.personAdd && (!c || st.personAdd.id !== c.id)) st.personAdd = null;
      if (st.personDel && (!c || st.personDel.id !== c.id)) st.personDel = null;
      if (!c) { $('paper').innerHTML = '<div class="empty">Pick a customer on the left.</div>'; $('rail').innerHTML = ''; return; }
      const bal = customerBalance(c), cr = creditOf(c.id), on = !!credits(), given = on ? lastGiven(st.payRows, c.id, ctx()) : null;
      const line = (label, value) => (value ? `<dt>${label}</dt><dd>${esc(value)}</dd>` : '');
      const all = byNewest(c.records);
      const shown = all.slice(0, st.recLimit);
      const recs = shown.map(r => {
        const t = statusOf(r, st.today);
        return `<button class="crec" data-open="${esc(r.txnId)}"><span class="num">${esc(r.number || r.txnId)}</span><span>${esc(KIND_LABEL[r.kind])}${isQbo(r) ? ' · QuickBooks' : ''}</span>
          <span class="num">${esc(fmtDY(r.date))}</span><span class="${r.kind === 'invoice' ? t.tone : 'muted'}">${esc(r.kind === 'invoice' ? t.text : '')}</span>
          <span class="amt num">${money(UNPAID.has(r.state) ? r.balance : r.total)}</span></button>`;
      }).join('');
      const was = doc.activeElement && doc.activeElement.id === 'cMemoText' ? doc.activeElement : null; // a background redraw keeps the caret
      const caret = was ? [was.selectionStart, was.selectionEnd] : null;
      $('paper').innerHTML = `<div class="cust">
        <h2>${esc(c.company || c.name)}</h2>
        ${memoHtml(c, st.memoEdit, memoOn(), st.busy === 'memo')}
        <dl class="cinfo">${(c.people || []).length > 1 ? '' : line('Contact', c.company ? c.name : '') + line('Phone', c.phone) + line('Email', c.email)}${line('Address', c.addr)}</dl>
        ${peopleHtml(c, st.personAdd, st.busy === 'person', st.personDel)}
        <div class="cbal"><span class="pill ${bal.tone}">${esc(bal.text)}</span>${creditPill(cr)}<span class="muted">Counts invoices from 2026 on. Older open invoices are not added in.</span></div>
        <h3>${all.length ? `Records (${all.length})` : 'Records'}</h3>
        ${all.length ? `<div class="crecs">${recs}</div>` : '<div class="empty">No sales or quotes on file for this customer.</div>'}
        ${all.length > shown.length ? `<button class="btn more" data-act="cMore">Show all ${all.length}</button>` : ''}</div>`;
      const ta = $('cMemoText'), ed = st.memoEdit;
      if (ta && ed) { // the typed text exactly (the HTML copy is trimmed); the caret goes to the end when the box opens or a save is refused
        ta.value = ed.text;
        if (ed.focus || caret) {
          const at = ed.focus || !caret ? [ta.value.length, ta.value.length] : caret;
          ed.focus = false; ta.focus(); try { ta.setSelectionRange(at[0], at[1]); } catch (_) {}
        }
      }
      $('rail').innerHTML = `
        <div><h3>Customer</h3><div class="big">${esc(c.company || c.name)}</div><div class="state"><span class="pill ${bal.tone}">${esc(bal.text)}</span>${creditPill(cr)}</div></div>
        <div class="acts"><button class="btn primary" data-act="cNew">${ICON.newInvoice}<span>New invoice for this customer</span></button>
          <button class="btn" data-act="cEdit">${ICON.edit}<span>Edit</span></button>
          ${on ? `<button class="btn" data-act="giveCredit">${ICON.giveCredit}<span>Give credit</span></button>` : ''}
          ${given ? `<button class="btn quiet" data-act="undoCredit" data-id="${esc(given.payment_id)}">${ICON.undoPay}<span>Undo credit given ${esc(money(given.amount))} · ${esc(given.note)}</span></button>` : ''}</div>
        <div><h3>Where this came from</h3><div class="muted">${esc(customerSource(c))}</div></div>`;
    }

    function drawRecord(r) {
      if (st.edit) return drawEditRail();
      watchVoid(r);
      if (!r) { $('note').innerHTML = ''; $('paper').innerHTML = '<div class="empty">Pick a sale on the left.</div>'; $('rail').innerHTML = ''; st.docKey = ''; return; }
      const back = st.backTo && st.cust && st.cust.map.get(st.backTo);
      $('note').innerHTML = (back ? `<div class="note-plain"><a class="rec" href="#" data-act="backCust">&larr; Back to ${esc(back.company || back.name)}</a></div>` : '') + (r.state === 'void' && isQbo(r)
        ? '<div class="note-void"><b>VOID.</b> This invoice is void in QuickBooks and does not count as owed.</div>'
        : r.state === 'void'
        ? `<div class="note-void"><b>VOID.</b> This invoice was corrected and does not count as owed. The replacement is <a class="rec" href="#" data-go="${esc(r.replacedBy)}">${esc(r.replacedBy)}</a>.</div>`
        : r.state === 'cancelled' ? `<div class="note-void">Cancelled ${esc(fmtD(r.cancelledAt))}. ${r.kind === 'quote' ? 'This quote is deleted. You can restore it.' : 'Its items went back into stock and it does not count as owed.'}</div>`
        : r.replaces ? `<div class="note-plain">Replaces <a class="rec" href="#" data-go="${esc(r.replaces)}">${esc(r.replaces)}</a>, which is now void. Both PDFs are kept.</div>` : '');
      const snap = st.before && st.before.txnId === r.txnId && ((st.marks.before || {})[r.txnId] || [])[st.before.i];
      const old = snap && L.derive(L.parseTransactions(snap.rows), [], st.today)[0];
      if (old) $('note').innerHTML += `<div class="note-plain">The copy before the edit on ${esc(fmtD(snap.date))}. <a class="rec" href="#" data-act="beforeOff">Back to the current copy</a></div>`;
      else st.before = null;
      if (!st.edit) drawDocument(old || r);
      const draft = st.marks.drafts[r.txnId] || st.marks.drafts[r.number];
      const sent = sentOf(r);
      const stale = (r.kind === 'invoice' || r.kind === 'quote') && !isQbo(r) ? L.emailedChangedSince(r, st.marks) : '';
      const acts = actionsFor(r, !!(host() && host().downloadPdf), helcimState(r)).filter(a => a.act !== 'retype' || typeChoices(r).length);
      const qn = qboNote(r), look = r.kind === 'invoice' && st.helcimOk ? st.looks[r.txnId] : '';
      const key = credits() && !r.qboBuyer ? L.creditKey(r, ctx()) : ''; // the customer on this sale, for its credit tag and Give credit
      // What used to be pills: quiet lines under the money, a dot only for what needs attention.
      const notes = [awaitingPickup(r) && { text: 'Presold, awaiting pickup', tone: 'warn' }, creditDue(r) && { text: creditDue(r), tone: 'late' },
        r.movedText && { text: r.movedText, tone: 'ok' }, pendingIds().has(r.txnId) ? { text: 'Saved on this computer, not shared yet' } : parkedIds().has(r.txnId) && { text: 'Last change needs a look', tone: 'late' },
        qn && { text: qn, tone: r.qboRefused || r.voidRefused ? 'late' : r.voidWaiting ? 'warn' : '' }, stale ? { text: `Emailed ${fmtD(stale)}, changed since`, tone: 'warn' } : sent ? { text: `Emailed ${fmtD(sent)}` } : draft && { text: `Draft made ${fmtD(draft)}` },
        st.helcimOk && r.kind === 'invoice' && rawLink(r) && UNPAID.has(r.state) && !staleLink(r) && !linkFor(r) &&
          { text: !L.payLinkBalanceMatches(r, linkMark(r)) ? 'The old pay link no longer matches the balance. Check it in Helcim.' : 'Check payment methods in Helcim before adding a new link', tone: 'warn' },
        r.kind === 'invoice' && staleLink(r) && { text: 'Pay link needs a new link: the total changed', tone: 'warn' },
        st.helcimOk && !look && st.hcStatuses[r.txnId] && { text: st.hcStatuses[r.txnId] },
        look && { text: look === STALE_LOOK ? STALE_LOOK : 'Needs a look: ' + look, tone: 'late' }].filter(Boolean);
      if (st.dueEdit && st.dueEdit.txnId !== r.txnId) st.dueEdit = null; // another record: the due date box closes
      if (st.dateEdit && st.dateEdit.txnId !== r.txnId) st.dateEdit = null;
      const ded = st.dateEdit, dtyping = doc.activeElement && doc.activeElement.id === 'dateIn';
      const ed = st.dueEdit, typing = doc.activeElement && doc.activeElement.id === 'dueIn';
      const ned = st.noteEdits[r.txnId] || null, nta = doc.activeElement && doc.activeElement.id === 'oNoteText' ? doc.activeElement : null; // a redraw keeps the caret
      const ncaret = nta ? [nta.selectionStart, nta.selectionEnd] : null;
      // Total and due date first (Trevor, Nov 13), then the customer card, the other money lines and notes, the buttons, the timeline.
      $('rail').innerHTML = docLineHtml(r) + railTopHtml(r, st.today, ed, ded) + custCardHtml(r, key ? creditOf(key) : 0, qboSavable(r) && host() && host().editSession ? (st.busy ? 'off' : 'on') : '') + railMoneyHtml(r, st.today, notes)
        + `<div class="acts">${railActsHtml(acts, st.busy)}${shop() ? reviewSwitchHtml(reviewOn(), shop().status(), root.MPEShopSettings.OLD_APP_TEXT) : ''}${isQbo(r) ? qboRefreshHtml(!!(host() && host().refreshQbo), st.refreshing || st.refreshingOne, !!(host() && host().refreshQboOne)) : ''}</div>` + orderNoteHtml(r, ned) + timelineHtml(historyFor(r, st.payRows, st.marks, st.records));
      const nt = $('oNoteText');
      if (nt && ned) { // the typed text exactly (the HTML copy loses a leading new line); the caret goes to the end when the box opens or a save is refused
        nt.value = ned.text;
        if (ned.focus || ncaret) { const at = ned.focus || !ncaret ? [nt.value.length, nt.value.length] : ncaret; ned.focus = false; nt.focus(); try { nt.setSelectionRange(at[0], at[1]); } catch (_) {} }
      }
      const noteBtn = st.noteBack && !ned && $('rail').querySelector('[data-act="noteOpen"]'); // the note box just closed: focus returns to it
      if (noteBtn) { st.noteBack = false; noteBtn.focus(); }
      const di = $('dueIn');
      if (di && ed && (ed.focus || typing)) { ed.focus = false; di.focus(); }
      const dni = $('dateIn');
      if (dni && ded && (ded.focus || dtyping)) { ded.focus = false; dni.focus(); }
      const dateBtn = st.dateBack && !ded && $('rail').querySelector('[data-act="dateOpen"]');
      if (dateBtn) { st.dateBack = false; dateBtn.focus(); }
      const openBtn = st.dueBack && !ed && $('rail').querySelector('[data-act="dueOpen"]'); // the editor just closed: focus returns to its button
      if (openBtn) { st.dueBack = false; openBtn.focus(); }
    }
    // Change due date: open (focus in the date box), save (one 'due' mark, then reload), back to 30 days, cancel. Nothing unchanged is written.
    function dueOpen(r) { if (canEditDue(r)) { st.dueEdit = { txnId: r.txnId, value: r.dueDate || '', err: '', focus: true }; draw(); } }
    function dueCancel() { if (st.dueEdit && !st.dueEdit.busy) { st.dueEdit = null; st.dueBack = true; draw(); } }
    // Replace the invoice's Drive PDF with the same document and the new due date. Only an app that can (host.saveDrivePdf, app 0.3.80+)
    // and only a PDF that already exists; a failure never undoes the saved date. Returns the sentence to add ('' = nothing to say).
    async function driveCopy(r, patch) {
      const h = host();
      if (typeof h.saveDrivePdf !== 'function' || r.kind !== 'invoice') return '';
      try { return driveNote(await h.saveDrivePdf(requestFromRecord({ ...r, ...patch }))); } catch (_) { return driveNote(null); }
    }
    // A register Edit re-files the invoice's Drive PDF with the SHEET's date and date + 30. After it, a record whose date or due date History
    // changed gets its own PDF back (the saved sale was just reloaded). Nothing for other records or an Edit that did not save.
    async function refileDrive(r, res) {
      if (r.kind !== 'invoice' || !(r.dateIsCustom || r.dueIsCustom) || !(res && res.ok && !res.pending)) return;
      const fresh = recById(r.txnId);
      if (fresh && (fresh.dateIsCustom || fresh.dueIsCustom)) { const note = await driveCopy(fresh, {}); if (/not updated/.test(note)) toast(`Saved.${note}`); }
    }
    // Change date: open, save (one 'date' mark, then reload; the invoice's Drive PDF is replaced with the new date and due date), back to
    // the sheet's date, cancel. Nothing unchanged is written.
    function dateOpen(r) { if (canEditDate(r)) { st.dateEdit = { txnId: r.txnId, value: r.date || '', err: '', focus: true }; draw(); } }
    function dateCancel() { if (st.dateEdit && !st.dateEdit.busy) { st.dateEdit = null; st.dateBack = true; draw(); } }
    function dateSave(r, auto) {
      const ed = st.dateEdit;
      if (!ed || ed.txnId !== r.txnId) return;
      if (ed.busy || st.busy) return toast('Wait for the current action to finish.');
      const c = auto ? { date: '' } : checkDate(r, ($('dateIn') || {}).value ?? ed.value, st.today);
      if (c.error) { ed.err = c.error; ed.focus = true; return draw(); }
      if (c.same) { st.dateEdit = null; st.dateBack = true; return draw(); }
      ed.busy = true;
      run('date', async () => {
        let kept = false; // as dueSave: only a row the host marked `queued` was saved here
        try { await host().appendPaymentRows(dateRows(r, c.date, host().place, Date.now())); }
        catch (e) { if (e && e.queued) kept = true; else throw e; }
        finally { ed.busy = false; }
        st.dateEdit = null; st.dateBack = true;
        const day = c.date || r.sheetDate;
        const drive = await driveCopy(r, { date: day, dueDate: r.dueIsCustom ? r.dueDate : addDays(day, L.NET_DAYS) });
        if (kept) return SAVED_HERE + drive;
        return (c.date ? `Date changed to ${fmtD(day)}.` : `Date back to ${fmtD(day)}.`) + drive;
      });
    }
    function dueSave(r, auto) {
      const ed = st.dueEdit;
      if (!ed || ed.txnId !== r.txnId) return;
      if (ed.busy || st.busy) return toast('Wait for the current action to finish.');
      const c = auto ? { date: '' } : checkDue(r, ($('dueIn') || {}).value ?? ed.value);
      if (c.error) { ed.err = c.error; ed.focus = true; return draw(); }
      if (c.same) { st.dueEdit = null; st.dueBack = true; return draw(); }
      ed.busy = true;
      run('due', async () => {
        let kept = false; // the host queues the row on this computer before it sends, so only a row the host marked `queued` was saved here; any other failure saved nothing
        try { await host().appendPaymentRows(dueRows(r, c.date, host().place, Date.now())); }
        catch (e) { if (e && e.queued) kept = true; else throw e; }
        finally { ed.busy = false; }
        st.dueEdit = null; st.dueBack = true;
        const drive = await driveCopy(r, { dueDate: c.date || r.dueAuto }); // the Drive PDF shows the new date too (Trevor, Nov 13)
        if (kept) return SAVED_HERE + drive;
        return (auto ? `Due date back to 30 days: ${fmtD(r.dueAuto)}.` : `Due date changed to ${fmtD(c.date)}.`) + drive;
      });
    }
    // Order note: open (an unsaved draft for this record is kept, also while another row is shown), save (one 'note' mark, then reload;
    // nothing when unchanged), cancel. A save that never queued (signed out, offline before the read) keeps the box open with the typed text and says why; a failure after the host queued it is saved on this computer.
    function noteOpen(r) { if (isQbo(r)) return; if (!st.noteEdits[r.txnId]) st.noteEdits[r.txnId] = { txnId: r.txnId, text: r.orderNote || '', err: '' }; st.noteEdits[r.txnId].focus = true; draw(); }
    function noteCancel(r) { const ed = st.noteEdits[r.txnId]; if (!ed || ed.busy) return; delete st.noteEdits[r.txnId]; st.noteBack = true; draw(); }
    function noteSave(r) {
      const ed = st.noteEdits[r.txnId];
      if (!ed) return;
      if (ed.busy || st.busy) return toast('Wait for the current action to finish.');
      const c = checkNote(r, ed.text);
      if (c.same) { delete st.noteEdits[r.txnId]; st.noteBack = true; return draw(); }
      ed.err = ''; ed.busy = true;
      run('note', async () => {
        let kept = false; // only a failure marked `queued` by the host means the row is kept on this computer
        try { await host().appendPaymentRows(noteRows(r, c.text, host().place, Date.now())); }
        catch (e) {
          if (e && e.queued) kept = true;
          else { ed.err = e && e.code === 'not_signed_in' ? 'Not signed in to Google. The note was not saved.' : 'The note was not saved. Check the internet connection and try again.'; ed.focus = true; return ''; }
        } finally { ed.busy = false; }
        if (st.noteEdits[r.txnId] === ed) delete st.noteEdits[r.txnId];
        st.noteBack = true;
        if (kept) return SAVED_HERE;
        return c.text ? 'Order note saved.' : 'Order note cleared.';
      });
    }
    // During an edit the panel keeps its shape (D14, D13): the customer card turns into the boxes, Save and Cancel take the buttons'
    // spots (#editRail, redrawn by drawEdit), the timeline stays. A redraw keeps the caret.
    function drawEditRail() {
      const f = st.edit, ae = doc.activeElement, held = ae && ae.dataset && ae.dataset.cf && $('rail').contains(ae) ? { k: ae.dataset.cf, a: ae.selectionStart, b: ae.selectionEnd } : null;
      $('rail').innerHTML = docLineHtml(f.record) + editDatesHtml(f) + custEditHtml(f.record, f.cust, editBusy(f)) + '<div id="editRail" class="acts"></div>' + timelineHtml(historyFor(f.record, st.payRows, st.marks, st.records));
      if (held) { const el = $(CUST_IDS[held.k]); if (el && !el.disabled) { el.focus(); try { el.setSelectionRange(held.a, held.b); } catch (_) {} } }
    }
    const editBusy = f => !!(f.asked || (f.state && f.state.saving));

    // The document, filled from document-template.html exactly as the app prints it, scaled to the middle column.
    async function renderPages(request) {
      const h = host();
      if (h.renderDocument) return h.renderDocument(request);
      if (!st.template) st.template = await readText('document-template.html');
      return L.documentPages(request, root.MPEDocumentRenderer, st.template, h.documentSettings);
    }
    async function drawDocument(r) {
      const request = requestOf(r);
      const key = JSON.stringify(request);
      if (key === st.docKey) return;
      st.docKey = key; st.request = request;
      const paper = $('paper');
      paper.innerHTML = '<div class="empty">Loading the document…</div>';
      try {
        const pages = await renderPages(request);
        if (st.docKey !== key) return;
        st.pages = pages;
        paper.innerHTML = '<div class="fit"><iframe title="Document" sandbox="allow-same-origin" tabindex="-1"></iframe></div>';
        const frame = paper.querySelector('iframe');
        frame.addEventListener('load', fitDocument, { once: true });
        frame.addEventListener('load', () => frame.contentWindow && frame.contentWindow.addEventListener('wheel', optionWheel, { passive: true }), { once: true });
        // A click on the document puts the keyboard inside its frame, where the page's shortcuts (Ctrl+. report, Cmd/Ctrl+Z) never
        // heard the key. Pass Ctrl/Cmd keys up to the page; plain keys and copy stay with the document.
        frame.addEventListener('load', () => frame.contentDocument && frame.contentDocument.addEventListener('keydown', e => {
          if (!(e.ctrlKey || e.metaKey)) return;
          const up = new root.KeyboardEvent('keydown', { key: e.key, code: e.code, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, altKey: e.altKey, bubbles: true, cancelable: true });
          if (!doc.body.dispatchEvent(up)) e.preventDefault();
        }), { once: true });
        frame.srcdoc = pages[0];
      } catch (e) {
        // The reason rides along in small text so a failure on one computer can be diagnosed from a photo of the screen.
        if (st.docKey === key) paper.innerHTML = `<div class="empty">Could not show this document. Reprint still works from the register.<div class="muted" style="font-size:11px;margin-top:6px">${esc(String((e && e.message) || e))}</div></div>`;
      }
    }
    // XHR, not fetch: fetch refuses file: pages (the local ?fixture=1 copy); over https both work.
    function readText(url) {
      return new Promise((ok, fail) => {
        const x = new root.XMLHttpRequest();
        x.open('GET', url);
        x.onload = () => (x.status === 200 || (x.status === 0 && x.responseText) ? ok(x.responseText) : fail(new Error('template')));
        x.onerror = () => fail(new Error('template'));
        x.send();
      });
    }
    function fitDocument() {
      const frame = $('paper').querySelector('iframe');
      if (!frame || !frame.contentDocument) return;
      const page = 816, avail = $('paper').clientWidth - 36;
      const scale = Math.min(1, avail / page);
      const h = frame.contentDocument.documentElement.scrollHeight;
      frame.style.width = page + 'px'; frame.style.height = h + 'px';
      frame.style.transform = `scale(${scale})`;
      frame.parentElement.style.width = page * scale + 'px'; frame.parentElement.style.height = h * scale + 'px';
    }

    // ---- actions
    const SAVED_HERE = 'Saved on this computer. It is shared when the sheet answers.';
    // Cmd/Ctrl+Z takes back the newest action whose toast offered Undo (or a plain `reverse`), Shift+Cmd/Ctrl+Z puts it back. Only History's own reverses
    // are used (cancel/restore, retype, payment undo, give-credit undo): each re-checks the fresh sheet and may refuse. An action with no reverse adds no step.
    const hist = { done: [], undone: [] };
    let keyDir = '';   // 'undo' | 'redo' while a key (or the toast's Undo button) is calling a reverse: run() reads it once, on entry
    function callReverse(fn, dir) { keyDir = dir; try { fn(); } finally { keyDir = ''; } }
    function offer(msg, dir) {
      const back = msg && typeof msg === 'object' && (msg.undo || msg.reverse);
      if (!back) return msg;
      if (dir === 'undo') hist.undone.push(back); else { hist.done.push(back); if (!dir) hist.undone.length = 0; }
      return msg.undo ? { ...msg, undo: () => callReverse(back, dir === 'undo' ? 'redo' : 'undo') } : msg;
    }
    function stepHistory(redo) {
      if (st.busy) return;
      const fn = (redo ? hist.undone : hist.done).pop();
      if (!fn) { toast(redo ? 'Nothing to redo' : 'Nothing to undo'); return; }
      callReverse(fn, redo ? 'redo' : 'undo');
    }
    async function run(name, fn, okMsg) {
      const dir = keyDir; keyDir = '';
      if (st.busy) return;
      stopCheck();
      st.busy = name; draw();
      try {
        const msg = await fn();
        st.busy = '';
        if (!msg?.checkRow) await load();
        if (msg || okMsg) {
          hist.done.length = hist.undone.length = 0;
          toast(offer(msg, dir) || okMsg, true);
        }
        if (msg?.checkRow) {
          // A failed refresh after a successful save must never invite a second payment.
          const span = $('toast').querySelector('span');
          if (!await load(false, true).catch(() => false) && span?.isConnected) {
            span.dataset.refreshFailed = '1';
            span.textContent += ' History refresh failed.';
          }
        }
      }
      catch (e) { st.busy = ''; draw(); toast(e && e.code === 'not_signed_in' ? 'Not signed in to Google. Nothing was saved.' : 'That did not go through. Nothing changed. Try again.'); }
    }
    // Take payment: amount (what is owed, typed over for a part payment) and how it was paid.
    function takePayment(r) {
      const d = $('payDlg');
      const dep = r.kind === 'quote', left = dep ? cents(r.total - (r.deposit || 0)) : r.balance;
      $('payTitle').textContent = `${dep ? 'Take deposit' : 'Take payment'} on ${r.number}`;
      $('payOwed').textContent = dep ? `Quote total ${money(r.total)}${r.deposit > 0 ? `, ${money(r.deposit)} deposit paid` : ''}`
        : r.paid > 0 ? `${money(r.balance)} left of ${money(r.total)}` : `${money(r.balance)} owed`;
      $('payAmt').value = dep ? '' : m2(r.balance);
      $('payErr').textContent = '';
      // Store credit (invoices only): the customer's credit, at most what is owed. Untouched, the amount box means "all of it"; a smaller
      // typed amount uses that much. The sheet is read again when it is written (takeCredit).
      const key = !dep && !isQbo(r) && credits() ? L.creditKey(r, ctx()) : '', avail = key ? Math.min(Math.max(0, creditOf(key)), Math.round(r.balance * 100)) : 0, typedAt = $('payAmt').value;
      $('payCredit').hidden = !(avail > 0);
      $('payCredit').textContent = `Store credit · ${money(avail / 100)}`;
      d.returnValue = '';
      d.onsubmit = e => {
        if (!e.submitter || !METHOD_LABEL[e.submitter.value]) return;
        const credit = e.submitter.value === 'credit_used';
        let c = credit && $('payAmt').value === typedAt ? { amount: avail / 100 } : checkAmount($('payAmt').value, left);
        if (credit && !c.error && Math.round(c.amount * 100) > avail) c = { error: `Store credit covers up to ${money(avail / 100)}.` };
        if (c.error) { e.preventDefault(); $('payErr').textContent = c.error; $('payAmt').focus(); return; }
        d.amount = c.amount;
      };
      d.onclose = () => { if (d.returnValue === 'credit_used') useCredit(r, key, d.amount); else if (METHOD_LABEL[d.returnValue]) markPaid(r, d.returnValue, d.amount); };
      $('payDlg').querySelector('.hint').textContent = dep ? 'The deposit counts toward the sale made from this quote.' : 'Type a smaller amount for a part payment. The rest stays owed.';
      if (d.showModal) d.showModal(); else d.setAttribute('open', '');
      $('payAmt').select();
    }
    function markPaid(r, method, amount) {
      run('pay', async () => {
        if (isQbo(r)) {
          const fresh = await freshQboInvoice(r);
          if (!fresh || fresh.voidWaiting || !UNPAID.has(fresh.state) || fresh.balance < amount || fresh.number !== r.number)
            return 'Could not verify the open balance. Check the invoice before taking payment.';
        }
        const rows = paymentRowsFor(r, method, st.today, host().place, Date.now(), amount), payId = rows[0][0];
        await host().appendPaymentRows(rows);
        const left = cents(r.balance - amount);
        if (r.kind === 'quote') return { text: `${money(amount)} deposit taken on ${r.number} by ${METHOD_LABEL[method].toLowerCase()}.`, undo: () => undoPaid(r.txnId, payId) };
        return { checkRow: method === 'check' ? rows[0] : null,
          text: left > 0 ? `${money(amount)} taken on ${r.number} by ${METHOD_LABEL[method].toLowerCase()}. ${money(left)} still owed.`
          : `${r.number} paid in full by ${METHOD_LABEL[method].toLowerCase()}.`, undo: () => undoPaid(r.txnId, payId) };
      });
    }
    // Store credit on an invoice: written only if the fresh Payments tab still holds that much (takeCredit).
    function useCredit(r, key, amount) {
      run('pay', async () => {
        const out = await takeCredit(host(), r, Math.round(amount * 100), key, ctx(), Date.now());
        if (!out.ok) return out.message;
        const left = cents(r.balance - amount);
        return { text: `${money(amount)} of store credit used on ${r.number}.${left > 0 ? ` ${money(left)} still owed.` : ''}`, undo: () => undoPaid(r.txnId, out.id) };
      });
    }
    // Undo voids the newest live payment, read fresh (load). Store credit: an automatic move already spent is refused with a plain sentence.
    // payId (from the toast's Undo or Cmd+Z): only that exact payment is voided; if another register has since taken a newer one, nothing is undone.
    function undoPaid(id, payId) {
      run('undoPay', async () => {
        await load(true);
        const r = recById(id);
        let rows;
        try { rows = r ? L.undoRows(r, Date.now(), host().place || '', { paymentRows: st.payRows, records: st.records, ctx: ctx() }) : []; }
        catch (e) { return s(e && e.message) || 'That did not go through. Nothing changed.'; }
        if (!rows.length) return `${id} has no payment to undo.`;
        if (payId && rows[0][9] !== payId) return 'Another payment came in after that one, so Undo left it alone. Use Undo payment on the invoice.';
        await host().appendPaymentRows(rows);
        if (rows[0][5] === 'credit_given') return `The move to store credit on ${r.number} is undone.`;
        return r.kind === 'quote' ? `Last deposit on ${r.number} undone.` : `${r.number} is unpaid again.`;
      });
    }
    // Give credit: amount and a short reason (required) for the picked customer. One credit_given row; its toast offers Undo.
    function giveCredit(key, name) {
      const d = $('creditDlg'), have = creditOf(key);
      $('crTitle').textContent = `Give store credit to ${name}`;
      $('crHave').textContent = have ? `${creditText(have)} on file now.` : 'No store credit on file yet.';
      $('crAmt').value = ''; $('crWhy').value = ''; $('crErr').textContent = '';
      d.returnValue = ''; d.rows = null;
      d.onsubmit = e => {
        if (!e.submitter || e.submitter.value !== 'give') return;
        const out = giveCreditRows(key, $('crAmt').value, $('crWhy').value, st.today, host().place, Date.now());
        if (out.error) { e.preventDefault(); $('crErr').textContent = out.error; (/reason/.test(out.error) ? $('crWhy') : $('crAmt')).focus(); return; }
        d.rows = out.rows;
      };
      d.onclose = () => {
        const rows = d.returnValue === 'give' && d.rows; d.rows = null;
        if (rows) run('giveCredit', async () => { await host().appendPaymentRows(rows); return { text: `${money(rows[0][4])} store credit given to ${name}.`, undo: () => undoGiven(rows[0][0], name) }; });
      };
      if (d.showModal) d.showModal(); else d.setAttribute('open', '');
      $('crAmt').focus();
    }
    // Undo one Give credit row, read fresh; refused with L.undoCredit's sentence when some of it is already used.
    function undoGiven(id, name) {
      run('undoCredit', async () => {
        await load(true);
        const p = L.livePayments(L.parsePayments(st.payRows)).find(x => x.payment_id === id);
        if (!p) return 'That store credit is already undone.';
        let row;
        try { row = L.undoCredit(p, Date.now(), host().place || '', { paymentRows: st.payRows, records: st.records, ctx: ctx() }); }
        catch (e) { return s(e && e.message) || 'That did not go through. Nothing changed.'; }
        await host().appendPaymentRows([row]);
        return `Store credit of ${money(p.amount)}${name ? ` for ${name}` : ''} undone.`;
      });
    }
    // Email: the shared email window (email-window.js). It sends only when a person presses Send. An invoice that has a pay link, or
    // can get one (the same rule as actionsFor's payLink), passes the window its pay link option: Add pay link lives only there.
    function emailWindow(r) {
      run('email', async () => {
        if (r.kind === 'invoice' && !isQbo(r)) await helcimReady();
        const request = requestOf(r);
        const url = r.kind === 'invoice' ? linkFor(r) : '', canAdd = actionsFor(r, false, helcimState(r)).some(a => a.act === 'payLink');
        const settings = st.hcSettings;
        const hostedOptions = settings && { ach: settings.ach, card: settings.card, feeSaver: settings.feeSaver };
        const options = url ? linkMark(r)?.paymentOptions : hostedOptions;
        let current = url, included = !!url;
        const prep = await host().emailPrepare(r, request, url);
        const setIncluded = async (on, paymentOptions, linkUrl = current) => {
          const updated = { ...request, pay_link: on, pay_options: on ? paymentOptions : undefined };
          const next = await host().emailPrepare(r, updated, on ? linkUrl : '');
          if (!next.pages?.[0]) next.pages = (await renderPages(updated)).slice(0, 1);
          if (!next.pages?.[0]) throw new Error('Could not rebuild the invoice.');
          prep.pages = next.pages;
          included = on;
          return { message: next.message, pages: next.pages };
        };
        const verifyBalance = () => K.verifyPayLinkInvoice(host(), r, current, settings);
        // A fast close and reopen must see this link, even if the History read is slow.
        const confirmLink = async url => {
          if (!await load(true) || rawLink(r) !== url)
            throw new Error('The new link could not be confirmed in History. Reopen Email before sending.');
          current = url;
        };
        const add = async paymentOptions => {
          const { live } = await verifyBalance();
          const out = await addPayLink(host(), live, paymentOptions, request.totals);
          if (!out.ok) return { error: out.message };
          await confirmLink(out.url);
          return { url: current, ...await setIncluded(true, paymentOptions) };
        };
        const replace = host().helcim?.canReplaceLink ? async (methods, confirmId, cancelOld) => {
          const out = await K.replacePayLink(host(), r, current, settings, methods, confirmId, cancelOld, request.totals);
          if (!out.url) return out;
          const draft = await setIncluded(true, methods, out.url);
          await confirmLink(out.url);
          return { ...out, ...draft };
        } : null;
        const tok = !url && canAdd && !options ? await host().emailPrepare(r, request, PAY_TOKEN) : null;
        const payLink = emailPayLink(r, url, canAdd, { plain: prep.message, token: tok && tok.message }, add);
        if (payLink) Object.assign(payLink, { invoiceMethodsConfirmed: settings?.invoiceMethodsConfirmed, replace, onLinkProgress: host().helcim?.onLinkProgress, canPaymentRequest: host().helcim?.canPaymentRequest === true, canCancelAndReplace: host().helcim?.canCancelAndReplace === true, number: r.number, revision: url && linkMark(r)?.revision || 1, balance: r.balance < r.total ? r.balance : null, options, hostedOptions, autoInclude: !!settings?.autoInclude, setIncluded });
        st.busy = ''; draw();
        const out = await root.MPEEmailWindow.open({ ...prep, pages: prep.pages || (st.pages || []).slice(0, 1), key: r.txnId, heading: `Email ${KIND_LABEL[r.kind].toLowerCase()} ${r.number}`,
          cannotSend: prep.canSend ? '' : 'This app needs its update before it can send. The update installs by itself when the register is idle.',
          payLink,
          people: emailPeople((customers().list.find(c => c.records.includes(r)) || {}).people),
          send: async f => {
            if (included) {
              if (!(await helcimReady()) || st.hcSettings?.ach !== settings?.ach || st.hcSettings?.card !== settings?.card)
                throw new Error('Helcim settings changed. Close and open Email again.');
              await K.checkHostedLink(host(), await verifyBalance());
            } else await documentUnchanged(host(), r);
            return host().sendEmail(r, prep, f);
          } });
        return out && out.sent ? `Sent to ${out.to}.` : '';
      });
    }
    // The customer's people with an email, one entry per address (a comma-typed pair splits), for the To picks in the email window.
    const emailPeople = people => (people || []).flatMap(p => s(p.email).split(/[,;\s]+/).filter(e => e.includes('@')).map(email => ({ name: p.name, email })));
    // Saved on this computer and not on the sheet yet, or parked for a look: shown as a pill on the record.
    const pendingIds = () => { const h = host(); return h && h.pendingTxnIds ? h.pendingTxnIds() : new Set(); };
    const parkedIds = () => { const h = host(); return h && h.parkedTxnIds ? h.parkedTxnIds() : new Set(); };
    function syncCustEdit() { // update the box, hint and error in place, so typing never loses the caret
      const f = st.edit; if (!f) return;
      const m = custEditModel(f.record, f.cust);
      const box = $('dcUpdate');
      box.checked = m.ticked; box.disabled = editBusy(f) || !!m.lock; box.title = m.lock; $('dcHint').textContent = m.hint; $('dcErr').textContent = f.cust.err;
    }
    function openSale(kind, r, what) {
      run(kind, async () => { await host().openInNewSale({ kind, txn: { ...withDeposit(r), cardFee: cardFeeOf(r) > 0, storeCredit: r.creditUsed || 0 } }); return `${what} opened in a new sale tab. The sale in progress is unchanged.`; });
    }
    // App 0.3.66 (no customer on the embedded save): the items are on the sheet, so the silent session saves the customer on the
    // freshly loaded record, the same way the old customer editor did. A failure says so plainly; the items stay saved.
    async function saveCustomerAfter(r, res, f) {
      const first = f.viaCancel ? '' : editOutcomeText(r, res);
      st.busy = 'docEdit';
      let out = null, fresh = r;
      try {
        await load();
        fresh = recById(r.txnId) || r;
        const h = host();
        out = h && h.editSession ? await h.editSession(fresh, { ...customerPatch(fresh, f.followUp.typed), updateInfo: !!f.followUp.updateInfo }, { cardFee: cardFeeOf(fresh) > 0, storeCredit: fresh.creditUsed || 0 }) : null;
      } catch (_) { out = null; }
      st.busy = '';
      toast(followUpText(fresh, first, out));
      return load();
    }
    // ---- The one Edit (D14): the register's sale lines sit in #editSlot (inside the green frame) under the Now editing title; the panel turns into the editor.
    function startEmbed(r, ready, paperEdit) {
      const h = host();
      if (st.edit || st.busy || !h || !h.editEmbed) return;
      st.before = null;
      st.edit = editFlow(h, r, { cardFee: cardFeeOf(r) > 0, storeCredit: r.creditUsed || 0, paperEdit, today: st.today,
        confirm: text => root.confirm(text), changed: f => { drawEdit(); if (f.everReady) ready?.(); },
        ended: res => { ready?.(); return endEmbed(r, res); } });
      st.edit.fromPaper = !!paperEdit;
      if (paperEdit && root.parent !== root) root.parent.postMessage({ type: 'paper-edit-started' }, root.location.origin);
      draw();
    }
    async function saveEditDates(r, res, f) {
      const dates = f.dates;
      let note = '';
      st.busy = 'dates';
      try {
        if (res.pending) note = 'Dates were not saved. Reopen Edit once the sale is shared.';
        else {
          try { await host().appendPaymentRows(dates.rows(host().place, Date.now())); }
          catch (e) { if (!e?.queued) throw e; note = SAVED_HERE; }
          hist.done.length = hist.undone.length = 0;
        }
      } catch (_) { note = 'Dates were not saved. Reopen Edit to retry.'; }
      finally { st.busy = ''; }
      const follow = followUpRuns(f, res);
      if (follow) await saveCustomerAfter(r, res, f);
      else await load();
      if (!note || note === SAVED_HERE) {
        const fresh = recById(r.txnId);
        const pdf = fresh ? await driveCopy(fresh, { date: dates.date, dueDate: dates.due }) : '';
        if (!follow || note || /not updated/.test(pdf)) toast((f.dateOnlySave ? '' : editOutcomeText(r, res) + ' ') + (note || 'Dates saved.') + pdf);
        return;
      }
      const message = f?.followUp && res?.ok && res.pending ? `${editOutcomeText(r, res)} The customer details were not saved yet. Open Edit again once it is shared.` : editOutcomeText(r, res);
      if (!follow || note) toast((f?.dateOnlySave ? '' : message + ' ') + note);
      await refileDrive(r, res);
    }
    // The one result: back to the same row (section, sub-tab, search and scroll as they were), a toast, then one fresh load.
    function endEmbed(r, res) {
      const f = st.edit;
      st.edit = null;
      ui.sel = r.txnId;
      if (f?.fromPaper) {
        doc.body.classList.remove('paper-opening');
        if (root.parent !== root) {
          root.parent.postMessage({ type: 'paper-edit-finished', ok: !!res?.ok, pending: !!res?.pending, printFailed: res?.code === 'print_failed' }, root.location.origin);
        }
      }
      if (f?.dates?.changed() && res?.ok && (!res.cancelled || f.dateOnlySave)) return saveEditDates(r, res, f);
      if (followUpRuns(f, res)) return saveCustomerAfter(r, res, f).then(() => refileDrive(r, res));
      toast(f && f.followUp && res && res.ok && res.pending ? `${editOutcomeText(r, res)} The customer details were not saved yet. Open Edit again once it is shared.` : editOutcomeText(r, res));
      return load().then(() => refileDrive(r, res));
    }
    function drawEdit() {
      const f = st.edit, on = !!f;
      $('editBar').hidden = !on; $('editFrame').hidden = !on; $('editSlot').hidden = !on; $('paper').hidden = on; $('note').hidden = on;
      if (on) {
        $('editBar').innerHTML = editTitleHtml(f);
        if ($('editRail')) $('editRail').innerHTML = editRailHtml(f, { payLink: f.record.kind === 'invoice' && !!rawLink(f.record), credit: !!credits() });
        const busy = editBusy(f); // while saving the panel's fields wait too
        const d = f.dates;
        if (d) {
          const due = $('rail').querySelector('[data-edit-date="due"]');
          if (due && d.date && !checkDate(f.record, d.date, d.today).error) {
            d.check();
            due.min = d.date; due.max = dueMax(d.date);
            if (d.auto && due.value !== d.due) due.value = d.due;
          }
          $('rail').querySelectorAll('.edit-dates input, .edit-dates button').forEach(el => { el.disabled = busy; });
        }
        $('rail').querySelectorAll('.cedit input').forEach(el => { el.disabled = busy || (el.id === 'dcUpdate' && !!f.boxModel().lock); });
      } else $('editBar').innerHTML = '';
      sendRect();
    }
    // Where the sale screen goes: the slot's box in this page's CSS px, a higher seq every time (the app keeps only the newest).
    function sendRect() {
      const f = st.edit;
      if (!f || f.done) return;
      // A scanned document uses the whole register. Manual History edits keep the middle column.
      const el = $('editSlot'), b = el.hidden ? null : f.fromPaper
        ? { left: 0, top: 0, width: root.innerWidth, height: root.innerHeight } : el.getBoundingClientRect();
      f.rect(b && b.width > 0 && b.height > 0 ? { x: b.left, y: b.top, width: b.width, height: b.height } : null);
    }
    // An automatic reload (tab shown again, the host arriving, refresh) waits while an edit is open; the edit's end runs one load().
    const autoLoad = async () => { if (st.edit && st.edit.defer()) return; await local.flush(true); load(); };
    function act(k, el) {
      const r = byId(ui.sel);
      if (k === 'editSave') { if (st.edit && st.edit.save()) drawEdit(); return; }
      if (k === 'editCancel') return st.edit && st.edit.cancel();
      if (st.edit) return toast(LOCK);
      if (k === 'reviewQr') return reviewToggle();
      if (k === 'retry') return load();
      if (k === 'qboRefresh') return refreshQbo();
      if (k === 'qboSaveAll') return saveQboBuyers();
      if (k === 'qboMissing') { st.backTo = ''; Object.assign(ui, QBO_MISSING_UI, { sel: '', scroll: 0 }); $('q').value = ''; $('list').scrollTop = 0; return draw(); }
      if (k === 'qboRefreshOne') return refreshQboOne(r);
      if (k === 'hcLookup') {
        const dlg = $('hcLookupDlg'), field = $('hcNumber'), result = $('hcResult'), find = $('hcFind');
        field.value = result.textContent = '';
        find.disabled = field.disabled = false;
        $('hcClose').onclick = () => dlg.close();
        field.oninput = () => { result.textContent = ''; };
        const form = field.form;
        form.onsubmit = async e => {
          e.preventDefault();
          const number = field.value.trim();
          if (!/^[A-Za-z0-9_-]{1,40}$/.test(number)) { result.textContent = 'Enter the Helcim invoice number.'; return; }
          if (find.disabled) return;
          find.disabled = field.disabled = true;
          result.textContent = 'Checking Helcim…';
          let response;
          try { response = await host().helcim.lookup(number); } catch (_) { response = null; }
          if (!dlg.open || form.onsubmit !== submit) return;
          result.textContent = helcimLookupText(response);
          find.disabled = field.disabled = false;
          field.focus();
        };
        const submit = form.onsubmit;
        dlg.showModal();
        return field.focus();
      }
      if (k === 'hcCheck') return helcimCheck(true);
      if (k === 'clearSearch') { ui.q = ''; $('q').value = ''; return draw(); }
      if (k === 'clearFilters') { ui.when = ui.src = ui.cShow = ui.cSort = ''; ui.invoiceWhen = ''; ui.sel = ''; return draw(); }
      if (k === 'more') { st.limit += PAGE; return draw(); }
      if (k === 'beforeOff') { st.before = null; return draw(); }
      if (k === 'cMore') { st.recLimit = Infinity; return draw(); }
      if (k === 'backCust') { ui.section = 'customers'; ui.q = ''; $('q').value = ''; ui.sel = st.backTo; st.backTo = ''; return draw(); }
      if (ui.section === 'customers') {
        if (k === 'cNew' && r) return openSale('newInvoice', newInvoiceTxn(r), `A new invoice for ${r.company || r.name}`);
        if (k === 'cEdit' && r) return editCustomer(r);
        if (k === 'memoEdit' && r) return memoOpen(r);
        if (k === 'memoSave') return memoSave();
        if (k === 'memoCancel') return memoCancel();
        if (k === 'personAdd' && r) { st.personAdd = { id: r.id, name: '', phone: '', email: '', err: '' }; draw(); const n = $('ppName'); if (n) n.focus(); return; }
        if (k === 'personCancel') { st.personAdd = null; return draw(); }
        if (k === 'personSave' && r) return personSave(r);
        if (k === 'personAsk' && r && el) { st.personDel = { id: r.id, i: +el.dataset.i }; return draw(); }
        if (k === 'personKeep') { st.personDel = null; return draw(); }
        if (k === 'personDel' && r && el) return personDel(r, +el.dataset.i);
        if (k === 'giveCredit' && r && credits()) return giveCredit(r.id, r.company || r.name);
        if (k === 'undoCredit' && r && el) return undoGiven(el.dataset.id, r.company || r.name);
        return;
      }
      if (!r) return;
      if (k === 'qboSave') return saveQboBuyer(r);
      if (k === 'pay') return takePayment(r);
      if (k === 'giveCredit') { const key = credits() ? L.creditKey(r, ctx()) : ''; return key && giveCredit(key, r.company || r.name); }
      if (k === 'undoPay') return undoPaid(r.txnId);
      if (k === 'railMore') return openMenu(el.getBoundingClientRect(), railMenu(r), k2 => k2.startsWith('type:') ? changeType(r, k2.slice(5)) : act(k2));
      if (k === 'undoCredit') { const key = credits() ? L.creditKey(r, ctx()) : '', g = key && lastGiven(st.payRows, key, ctx()); return g && undoGiven(g.payment_id, r.company || r.name); }
      if (k === 'pdf') return run('pdf', async () => { await host().downloadPdf(r, st.request || requestOf(r)); return `${r.number} PDF downloaded.`; });
      if (k === 'reprint') return run('reprint', async () => { const out = await host().reprint(r, st.request || requestOf(r)); return out?.printed === false ? 'Not printed.' : `${r.number} sent to print.`; });
      if (k === 'email') return emailWindow(r);
      if (k === 'toSale') return r.deposit > 0
        ? run('quote', async () => { await host().openInNewSale({ kind: 'quote', txn: withDeposit(r) }); return `Quote ${r.number} opened in a new sale tab. Deposit ${money(r.deposit)} already paid: collect ${money(cents(r.total - r.deposit))}.`; })
        : openSale('quote', r, `Quote ${r.number}`);
      if (k === 'copy') return openSale('copy', r, `A copy of ${r.number}`);
      if (k === 'newInvoice') return openSale('newInvoice', r, `A new invoice for ${who(r)}`);
      if (k === 'edit') return host().editEmbed ? startEmbed(r) : openSale('edit', r, `${r.number}`); // no popup (Trevor, Nov 1): the copy before the edit is kept
      if (k === 'retype') return typeMenu(r, el);
      if (k === 'qboVoid') return confirmQboVoid(r);
      if (k === 'cancel') return confirmCancel(r);
      if (k === 'uncancel') return setCancel(r, 'uncancel');
      if (k === 'dateOpen') return dateOpen(r);
      if (k === 'dateCancel') return dateCancel();
      if (k === 'dateSave') return dateSave(r, false);
      if (k === 'dateAuto') return dateSave(r, true);
      if (k === 'dueOpen') return dueOpen(r);
      if (k === 'dueCancel') return dueCancel();
      if (k === 'dueSave') return dueSave(r, false);
      if (k === 'dueAuto') return dueSave(r, true);
      if (k === 'noteOpen') return noteOpen(r);
      if (k === 'noteCancel') return noteCancel(r);
      if (k === 'noteSave') return noteSave(r);
    }
    // Edit: the contact fields in a small form. Saving adds ONE row to the Customers tab (the newest row for a customer wins), kept
    // on this computer until the sheet shows it exactly.
    const EDIT_FIELDS = [['company', 'ceCompany'], ['name', 'ceName'], ['phone', 'cePhone'], ['email', 'ceEmail'], ['street', 'ceStreet'], ['city', 'ceCity'], ['region', 'ceState'], ['zip', 'ceZip']];
    function editCustomer(c) {
      const d = $('custEdit');
      for (const [key, id] of EDIT_FIELDS) $(id).value = c[key] || '';
      const memo = memoOn();
      $('ceMemoBox').hidden = !memo; $('ceMemo').value = c.memo || '';
      $('ceErr').textContent = '';
      d.returnValue = '';
      d.onsubmit = e => {
        if (e.submitter && e.submitter.value === 'save' && !s($('ceCompany').value) && !s($('ceName').value)) {
          e.preventDefault(); $('ceErr').textContent = 'Enter a company or a contact name.';
        }
      };
      d.onclose = () => {
        if (d.returnValue !== 'save') return;
        const f = Object.fromEntries(EDIT_FIELDS.map(([key, id]) => [key, $(id).value]));
        if (memo) f.memo = $('ceMemo').value;
        saveCustomer(c, f);
      };
      if (d.showModal) d.showModal(); else d.setAttribute('open', '');
      $('ceCompany').focus();
    }
    // ed: the open memo box (a memo-only save from the card). A refused memo save keeps the box open with the typed text and says why.
    function saveCustomer(c, f, ed) {
      run(ed ? 'memo' : 'cSave', async () => {
        try { await host().appendCustomerRows([L.buildCustomerRow(f, customerRef(c, f), Date.now())]); }
        catch (e) {
          const missing = e && e.code === 'customers_missing' ? 'The Customers tab is not on the sheet yet. Nothing was saved.' : '';
          if (!ed) { if (missing) return missing; throw e; }
          ed.err = missing || (e && e.code === 'not_signed_in' ? 'Not signed in to Google. Nothing was saved.' : 'That did not go through. Nothing changed. Try again.');
          ed.focus = true;
          return '';
        }
        if (ed && st.memoEdit === ed) st.memoEdit = null;
        ui.sel = c.id;
        return ed ? (s(f.memo) ? 'Memo saved.' : 'Memo cleared.') : `Saved. ${s(f.company) || s(f.name)} is updated.`;
      });
    }
    function personSave(c) {
      const v = st.personAdd; if (!v || st.busy) return;
      Object.assign(v, { name: s($('ppName').value), phone: s($('ppPhone').value), email: s($('ppEmail').value), err: '' });
      if (!v.phone && !v.email) { v.err = 'Enter a phone or an email.'; return draw(); }
      const f = { ...memoFields(c, c.memo), name: v.name, phone: v.phone, email: v.email };
      if (!memoOn()) delete f.memo;
      run('person', async () => {
        try { await host().appendCustomerRows([L.buildCustomerRow(f, customerRef(c, f), Date.now())]); }
        catch (e) { v.err = e && e.code === 'not_signed_in' ? 'Not signed in to Google. Nothing was saved.' : 'That did not go through. Nothing changed. Try again.'; return ''; }
        st.personAdd = null; ui.sel = c.id;
        return `Added ${v.name || v.email || v.phone} to ${c.company}.`;
      });
    }
    function personDel(c, i) {
      const p = (c.people || [])[i]; if (!p || st.busy) return;
      const f = { ...memoFields(c, c.memo), name: (L.PERSON_GONE + ' ' + p.name).trim(), phone: p.phone, email: p.email };
      if (!memoOn()) delete f.memo;
      run('person', async () => {
        st.personDel = null;
        await host().appendCustomerRows([L.buildCustomerRow(f, customerRef(c, f), Date.now())]);
        ui.sel = c.id;
        return `Removed ${p.name || p.email || p.phone} from ${c.company}.`;
      });
    }
    // The memo box on the customer card (memoHtml): open, save (only when the text changed), cancel.
    function memoOpen(c) { if (!memoOn() || !c) return; st.memoEdit = { id: c.id, text: c.memo || '', err: '', focus: true }; draw(); }
    function memoCancel() { if (!st.memoEdit || st.busy) return; st.memoEdit = null; draw(); }
    function memoSave() {
      const ed = st.memoEdit, c = ed && byId(ed.id);
      if (!c || st.busy) return;
      if (s(ed.text) === s(c.memo)) { st.memoEdit = null; return draw(); } // nothing changed: nothing written
      ed.err = '';
      saveCustomer(c, memoFields(c, ed.text), ed);
    }
    // The Bridge holds a request only. Keep the balance until the QuickBooks export says void.
    function confirmQboVoid(r) {
      if (!canVoidQbo(r)) return;
      const d = $('confirm'), details = voidDetails(r), customer = who(r), number = r.number;
      $('confirmText').innerHTML = `<b>Void QuickBooks invoice #${esc(number)}?</b><br>${esc(customer)} · ${money(r.total)}<br>This cannot be undone.`;
      $('confirmNo').textContent = 'Keep invoice';
      $('confirmOk').textContent = 'Void in QuickBooks';
      d.returnValue = '';
      d.onclose = () => {
        if (d.returnValue !== 'ok') return;
        run('qboVoid', async () => {
          const fresh = await freshQboInvoice(r);
          if (!fresh || !canVoidQbo(fresh) || voidDetails(fresh) !== details || who(fresh) !== customer || fresh.number !== number)
            return 'Could not verify this unpaid invoice. Check it again before voiding.';
          const row = L.buildMarkRow({ id: 'qbo_void_' + root.crypto.randomUUID(), kind: 'qbo_void',
            txnId: fresh.txnId, invoice_number: number, note: details, place: host().place || 'POS' });
          try { await host().appendPaymentRows([row]); }
          catch (e) { if (!e.queued) throw e; return 'Void request saved on this computer. Waiting to share it.'; }
          return `Void requested for #${number}.`;
        });
      };
      d.showModal();
    }
    // Recheck the shared Payments rows after confirmation, including requests from other computers.
    async function freshQboInvoice(r) {
      const fresh = await load(true) && recById(r.txnId);
      return fresh && isQbo(fresh) && fresh.kind === 'invoice' ? fresh : null;
    }
    // Cancel sale: one 'cancel' mark on the Payments tab (ledger-data.js CANCEL). A payment must be undone first.
    function confirmCancel(r) {
      if ((r.paymentsLive || []).length) return toast(r.kind === 'quote' ? 'This quote has a deposit. Undo the deposit first.' : 'This invoice has a payment. Undo the payment first.');
      const quote = r.kind === 'quote';
      const d = $('confirm');
      $('confirmText').innerHTML = quote ? `<b>Delete quote ${esc(r.number)}?</b><br>It moves to Deleted quotes. You can restore it.` : `<b>Cancel sale ${esc(r.number)}?</b><br>The items go back into stock. You can undo this.`;
      $('confirmNo').textContent = quote ? 'Keep quote' : 'Keep sale'; $('confirmOk').textContent = quote ? 'Delete quote' : 'Cancel sale';
      d.returnValue = '';
      d.onclose = () => { if (d.returnValue === 'ok') setCancel(r, 'cancel'); };
      if (d.showModal) d.showModal(); else if (root.confirm(quote ? `Delete quote ${r.number}? You can restore it.` : `Cancel sale ${r.number}? The items go back into stock. You can undo this.`)) setCancel(r, 'cancel');
    }
    function setCancel(r, kind) {
      run(kind, async () => {
        await load();
        const now = recById(r.txnId);
        if (!now) return `${r.number} was not found.`;
        if (isQbo(now) || now.state === 'void' || now.docType === 'internal' || (now.kind === 'quote' && now.convertedTo)) return 'This record cannot be removed.';
        if (kind === 'cancel' && (now.paymentsLive || []).length) return now.kind === 'quote' ? 'This quote has a deposit. Undo the deposit first.' : 'This invoice has a payment. Undo the payment first.';
        if ((now.state === 'cancelled') === (kind === 'cancel')) return kind === 'cancel' ? `${r.number} is already cancelled.` : `${r.number} is not cancelled.`;
        await host().appendPaymentRows([L.buildMarkRow({ kind, txnId: r.txnId, invoice_number: r.number, place: host().place || '' })]);
        return kind === 'cancel' ? { text: now.kind === 'quote' ? `${r.number} deleted.` : `${r.number} cancelled. Its items go back into stock.`, undo: () => setCancel(r, 'uncancel') } : { text: now.kind === 'quote' ? `${r.number} restored.` : `${r.number} is back on the books.`, reverse: () => setCancel(r, 'cancel') };
      });
    }
    // Change to: invoice, receipt or quote, in place (one checked cell on the sheet; stock follows the new type).
    function typeChoices(r) {
      if (isQbo(r) || !host() || !host().setType || r.state === 'void' || r.state === 'cancelled' || r.docType === 'internal' || r.convertedTo || r.replaces) return [];
      return ['receipt', 'invoice', 'quote'].filter(k => k !== r.kind).map(k => ['type:' + k, `Change to ${k === 'receipt' ? 'sale (receipt)' : k}`]);
    }
    function changeType(r, to) {
      if ((r.paymentsLive || []).length && !(r.kind === 'quote' && to === 'invoice')) return toast(r.kind === 'quote' ? 'This quote has a deposit. Change it to an invoice, or undo the deposit first.' : 'This invoice has a payment. Undo the payment first.');
      const from = r.kind;
      run('retype', async () => {
        await host().setType(r, to);
        return { text: `${r.number} is now ${to === 'receipt' ? 'a sale' : (to === 'invoice' ? 'an ' : 'a ') + to}.`, undo: () => changeType({ ...r, kind: to }, from) };
      });
    }
    function typeMenu(r, el) { openMenu(el.getBoundingClientRect(), typeChoices(r), k => changeType(r, k.slice(5))); }
    // The one record menu (right-click a row, or More in the panel): every action, Give credit / Undo credit for this customer, Check
    // pay link status when it has a link, then Change to.
    function recordMenu(r) {
      const acts = actionsFor(r, !!(host() && host().downloadPdf), helcimState(r));
      const key = credits() && !r.qboBuyer ? L.creditKey(r, ctx()) : '', given = key ? lastGiven(st.payRows, key, ctx()) : null;
      const extra = [key && ['giveCredit', 'Give credit'], given && ['undoCredit', `Undo credit given ${money(given.amount)}`],
        r.kind === 'invoice' && rawLink(r) && st.helcimOk && ['hcCheck', 'Check pay link status']].filter(Boolean);
      return menuItems(r, acts, typeChoices(r), extra);
    }
    // More in the panel: the same menu minus what the panel already shows (the big button, Print, Email, Edit, Download, Cancel).
    const BOXED = new Set(['reprint', 'email', 'edit', 'pdf', 'cancel', 'uncancel', 'qboVoid']);
    function railMenu(r) {
      const big = (actionsFor(r, !!(host() && host().downloadPdf), helcimState(r)).find(a => a.primary) || {}).act;
      return recordMenu(r).filter(([k]) => !BOXED.has(k) && k !== big);
    }
    function rowMenu(r, x, y) {
      if (ui.section === 'customers') return;
      openMenu({ left: x, top: y, bottom: y }, recordMenu(r), k => k.startsWith('type:') ? changeType(r, k.slice(5)) : act(k));
    }
    function confirmEdit(r) {
      const d = $('confirm');
      $('confirmNo').textContent = 'Cancel'; $('confirmOk').textContent = 'Open to edit';
      const paid = r.kind === 'invoice' && (r.paymentsLive || []).length;
      $('confirmText').innerHTML = `<b>Edit ${esc(r.number)} in a new sale tab?</b><br>It keeps number ${esc(r.number)}. Saving there updates this ${esc(KIND_LABEL[r.kind].toLowerCase())}. A copy already printed or emailed stays as it was.`
        + (paid ? `<span class="warn">This invoice is marked paid; the payment stays.</span>` : '');
      d.returnValue = '';
      d.onclose = () => { if (d.returnValue === 'ok') openSale('edit', r, `${r.number}`); };
      if (d.showModal) d.showModal(); else if (root.confirm(`Edit ${r.number} in a new sale tab?`)) openSale('edit', r, r.number);
    }

    // ---- small UI pieces
    const toastRaw = makeToast($('toast'), setTimeout, clearTimeout, () => { hist.done.length = hist.undone.length = 0; });   // the key only ever acts on the Undo button that is on screen
    let checkWatch;
    function stopCheck() {
      clearTimeout(checkWatch?.timer);
      checkWatch = null;
    }
    const toast = (m, keepSteps) => {
      stopCheck();
      if (!keepSteps) hist.done.length = hist.undone.length = 0;
      if (!m?.checkRow) return toastRaw(m);
      toastRaw({ ...m, text: m.text + ' Clover pending. Do not ring this check again.' });
      const watch = checkWatch = { until: Date.now() + 75000 };
      const span = $('toast').querySelector('span');
      const active = () => watch === checkWatch && !pageHidden() && Date.now() < watch.until;
      // The shop sync can take a minute. No repeating timer, no reads while hidden.
      const delays = [5000, 10000, 20000, 30000];
      async function check() {
        if (!active()) return;
        const status = await cloverCheckStatus(m.checkRow).catch(() => 'unavailable');
        if (!active()) return;
        if (status === 'pending' && delays.length) {
          watch.timer = setTimeout(check, delays.shift());
          return;
        }
        stopCheck();
        const result = (status === 'recorded' ? 'Check recorded in Clover.'
          : status === 'review' ? 'Clover needs review. Do not ring this check again.'
          : status === 'pending' ? 'Clover still pending. Do not ring this check again.'
          : 'Clover status unavailable. Do not ring this check again.') + (span.dataset.refreshFailed ? ' History refresh failed.' : '');
        // Preserve the original seven-second Undo window. A later receipt has no new Undo.
        if (span.isConnected && $('toast').classList.contains('show')) span.textContent = m.text + ' ' + result;
        else toastRaw(m.checkRow[1] + ' · ' + result);
      }
      check();
    };
    root.addEventListener('blur', stopCheck);
    doc.addEventListener('visibilitychange', () => { if (doc.hidden) stopCheck(); });
    // A result that must be seen (the QuickBooks save and weekly check): held while this page is hidden, shown when it is next visible.
    // The app hides History with setVisible(false), which may not fire visibilitychange: an unfocused page counts as hidden too, and focus or the app's shown message releases it.
    const pageHidden = () => doc.visibilityState === 'hidden' || frameHidden() || !doc.hasFocus();
    function notify(text, stay) {
      if (!text) return;
      if (pageHidden()) st.held = { text, stay: !!stay }; else toast({ text, stay: !!stay });
    }
    function showHeld() { if (st.held && !pageHidden()) { const m = st.held; st.held = null; toast(m); } }
    function openMenu(b, items, onPick) { // b: a rect ({ left, top, bottom })
      const menu = $('menu');
      if (!items.length) return;
      menu.innerHTML = items.map(i => i[0] === 'hint' ? `<div class="hint">${esc(i[1])}</div>` : `<button type="button" data-k="${i[0]}">${esc(i[1])}</button>`).join('');
      menu.hidden = false;
      menu.style.left = Math.max(8, Math.min(b.left, root.innerWidth - menu.offsetWidth - 8)) + 'px';
      menu.style.top = (b.bottom + 4 + menu.offsetHeight > root.innerHeight ? b.top - menu.offsetHeight - 4 : b.bottom + 4) + 'px';
      const first = menu.querySelector('button'); if (first) first.focus();
      menu.onclick = e => { const btn = e.target.closest('button'); if (btn) { menu.hidden = true; onPick(btn.dataset.k); } };
    }
    function select(id) {
      if (ui.sel !== id) { st.recLimit = 100; st.before = null; }
      ui.sel = id; draw();
      const el = doc.querySelector(`.row[data-id="${CSS.escape(id)}"]`); if (el) el.scrollIntoView({ block: 'nearest' });
    }
    // A record in the customer view opens in the normal record view, with a way back to the customer.
    function openRecord(id) {
      st.backTo = ui.sel; ui.section = 'recent'; ui.q = ''; $('q').value = ''; ui.scroll = 0;
      select(id);
    }
    // Stock changes on the Mac (app only): select one sale by its id. Waits for the first load (and for the QuickBooks copy for a
    // QuickBooks sale), reads the sheet once more when the sale is not listed yet, and writes nothing.
    function showSale(id, reread) {
      if (st.phase !== 'ready' || (id.startsWith('qbo:') && !st.qbo && !reread)) { st.want = id; return; }
      st.want = '';
      if (st.edit) return toast(LOCK);
      if (!recById(id)) return reread ? toast('That sale is not in History.') : load().then(() => showSale(id, true));
      st.backTo = ''; ui.section = 'recent'; ui.q = ''; $('q').value = ''; ui.when = ui.src = ''; ui.closed = []; ui.scroll = 0;
      select(id);
    }
    // Require one exact paper number or legacy key. Never open a similar
    // row. A paper scan may arrive during the initial read or with an edit parked.
    async function openDocument(raw) {
      const code = String(raw).trim().toUpperCase(), renderer = root.MPEDocumentRenderer;
      if (st.edit) return toast(LOCK);
      if (st.openingPaper || st.busy || doc.querySelector('dialog[open]')) return toast('Finish the current action first.');
      if (!renderer?.validDocumentScan(code)) return toast('Scan the whole document barcode again.');
      st.openingPaper = true;
      const fullRegister = !root.mpeDesktop || root.mpeDesktop.editCapabilities?.paperEdit === 1;
      if (fullRegister) doc.body.classList.add('paper-opening');
      try {
        // Share the first load. A deliberate scan on a warm tab refreshes the
        // record, including unsent rows and edits made at the other counter.
        const fresh = await (st.reading || load(true));
        if (!fresh || st.phase !== 'ready') return toast('Could not check this document. Refresh History and scan again.');
        if (code.startsWith('~Q')) await st.qboRun;
        if (frameHidden() || doc.hidden) return;
        if (st.edit || st.busy || doc.querySelector('dialog[open]')) return toast(LOCK);
        const matches = st.records.filter(r => renderer.matchesDocument(code, r));
        if (matches.length !== 1) return toast(matches.length ? 'More than one match. Find the document in History.' : 'Document not in History yet. Check the original register and scan again.');
        const r = matches[0];
        showSale(r.txnId, true);
        if (!actionsFor(r, false).some(a => a.act === 'edit')) return toast('This document is read-only.');
        if (!host()?.editEmbed || ui.sel !== r.txnId) return toast('Open Edit in History after the register updates.');
        // A rapid item scan must never land in the parked sale while the edit is starting.
        // Reuse History's payment rows and due date. Only the editable lines
        // and customer will be rebuilt from the counter when it prints.
        let paperEdit;
        if (fullRegister) {
          const { payments, paid, deposit, dueDate, signature, completionAt, documentTime } = requestOf(r);
          const warning = r.kind === 'invoice' && rawLink(r) ? 'If the total changes, create a new payment link after saving.'
            : r.kind === 'quote' && r.convertedTo ? 'Editing this quote will not change sale ' + r.convertedTo + '.' : '';
          paperEdit = { payments, paid, deposit, dueDate, signature, completionAt, documentTime, warning };
        }
        await new Promise(resolve => startEmbed(r, resolve, paperEdit));
      } catch (_) { toast('Could not open this document. Find it in History.'); }
      finally {
        st.openingPaper = false;
        if (!st.edit?.fromPaper) doc.body.classList.remove('paper-opening');
      }
    }
    function go(number) {
      const r = st.records.find(x => (x.number || x.txnId) === number);
      if (!r) return;
      const view = currentView().rows;
      if (!view.includes(r)) { ui.q = ''; $('q').value = ''; ui.section = 'recent'; }
      select(r.txnId);
    }

    // Option + two-finger swipe slides the green section line across Recent / Invoices / Quotes / Sales / Customers 1:1 with the
    // fingers, then opens the nearest one by clicking its button (the one path, edit lock included) (Trevor, 2026-12-14). Mac
    // only: there the plain swipe steps POS tabs and the app leaves an Option swipe to this page. The sliding is the shared
    // option-swipe.js; the document frame on the right passes its wheels here too (`optionWheel` on its window).
    const onMac = /Mac/.test((root.navigator && root.navigator.platform) || '');
    const sectionBtns = () => [...$('sections').querySelectorAll('[data-section]')];
    const pressSection = k => sectionBtns().forEach(b => b.setAttribute('aria-pressed', String(b.dataset.section === k)));
    const slide = onMac && root.MPEOptionSwipe ? root.MPEOptionSwipe.attach({
      stops: () => { const list = sectionBtns().map(el => ({ key: el.dataset.section, el })); pressSection(''); return list; },
      current: () => ui.section,
      land: k => { const btn = sectionBtns().find(b => b.dataset.section === k); if (btn) btn.click(); },
      look: () => ({ color: root.getComputedStyle(doc.documentElement).getPropertyValue('--green').trim() || '#24683a', bar: true }),
      onEnd: () => pressSection(ui.section), // refused (edit lock) or reversed: the real section shows again
    }) : null;
    function optionWheel(e) { if (slide) slide(e); }
    root.addEventListener('wheel', optionWheel, { passive: true });
    doc.addEventListener('click', e => {
      const t = e.target;
      if (st.edit && !t.closest('[data-act="editSave"],[data-act="editCancel"]')) {
        if (t.closest('[data-go],[data-before],[data-open],[data-section],[data-sub],.row,[data-act]')) { e.preventDefault(); toast(LOCK); }
        return;
      }
      const g = t.closest('[data-go]'); if (g) { e.preventDefault(); return go(g.dataset.go); }
      const bf = t.closest('[data-before]'); if (bf) { e.preventDefault(); st.before = { txnId: ui.sel, i: Number(bf.dataset.before) }; return draw(); }
      const a = t.closest('[data-act]'); if (a && !a.disabled) { e.preventDefault(); return act(a.dataset.act, a); }
      const o = t.closest('[data-open]'); if (o) return openRecord(o.dataset.open);
      const sec = t.closest('[data-section]'); if (sec) { st.backTo = ''; ui.section = sec.dataset.section; ui.q = ''; ui.sel = ''; $('q').value = ''; ui.scroll = 0; $('list').scrollTop = 0; draw(); return helcimCheck(false); }
      const sub = t.closest('[data-sub]'); if (sub) { st.backTo = ''; const [key, v] = sub.dataset.sub.split(':'); ui[key] = v; ui.sel = ''; $('list').scrollTop = 0; return draw(); }
      const row = t.closest('.row[data-id]'); if (row) { st.backTo = ''; return select(row.dataset.id); }
    });
    $('list').addEventListener('contextmenu', e => {
      const row = e.target.closest('.row[data-id]');
      if (!row || ui.section === 'customers') return;
      e.preventDefault();
      if (st.edit) return toast(LOCK);
      st.backTo = '';
      select(row.dataset.id);
      const r = byId(row.dataset.id); if (r) rowMenu(r, e.clientX, e.clientY);
    });
    // The memo box: typing is kept in st.memoEdit (a redraw or a refused save keeps it); Enter saves, Shift+Enter new line, Escape cancels.
    // Its keys stay in the box (arrows never move the list selection).
    const paper = $('paper');
    paper.addEventListener('input', e => { if (e.target.id === 'cMemoText' && st.memoEdit) st.memoEdit.text = e.target.value; });
    paper.addEventListener('keydown', e => {
      if (e.target.id !== 'cMemoText') return;
      e.stopPropagation();
      const k = memoKey(e);
      if (k) { e.preventDefault(); if (k === 'save') memoSave(); else memoCancel(); }
    });
    const rail = $('rail');
    // The panel's customer fields during an edit: typing goes to st.edit.cust; the panel's Save and Cancel follow it.
    // The due date box: what is typed is kept (a background redraw keeps it); Enter saves, Escape cancels.
    rail.addEventListener('click', e => {
      const f = st.edit;
      if (!e.target.closest('[data-edit-net]') || !f?.dates || editBusy(f)) return;
      f.dates.auto = true;
      drawEdit();
    });
    rail.addEventListener('input', e => {
      const key = e.target.dataset.editDate, f = st.edit;
      if (!key || !f?.dates || editBusy(f)) return;
      const d = f.dates;
      d[key] = e.target.value;
      if (key === 'due') d.auto = !!d.date && d.due === addDays(d.date, L.NET_DAYS);
      drawEdit();
    });
    rail.addEventListener('input', e => { if (e.target.id === 'dueIn' && st.dueEdit) st.dueEdit.value = e.target.value; if (e.target.id === 'dateIn' && st.dateEdit) st.dateEdit.value = e.target.value; });
    // The order note box: typing is kept in st.noteEdits (per record, so another row and back keeps it); its keys stay in the box.
    rail.addEventListener('input', e => { const r = e.target.id === 'oNoteText' && byId(ui.sel), ed = r && st.noteEdits[r.txnId]; if (ed) ed.text = e.target.value; });
    rail.addEventListener('keydown', e => {
      if (e.target.id !== 'oNoteText') return;
      e.stopPropagation();
      const k = noteKey(e), r = byId(ui.sel);
      if (k && r) { e.preventDefault(); if (k === 'save') noteSave(r); else noteCancel(r); }
    });
    rail.addEventListener('keydown', e => {
      if (e.target.id === 'dateIn') {
        if (e.key === 'Enter') { e.preventDefault(); const r = byId(ui.sel); if (r) dateSave(r, false); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); dateCancel(); }
        return;
      }
      if (e.target.id !== 'dueIn') return;
      if (e.key === 'Enter') { e.preventDefault(); const r = byId(ui.sel); if (r) dueSave(r, false); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); dueCancel(); }
    });
    let draftTimer = 0;   // the edit page's preview follows the panel's boxes (short pause after typing)
    const queueDraft = () => { clearTimeout(draftTimer); draftTimer = setTimeout(() => { const f = st.edit; if (f) f.draft(); }, 150); };
    rail.addEventListener('input', e => {
      const k = e.target.dataset && e.target.dataset.cf, f = st.edit; if (!k || !f || editBusy(f)) return;
      custTyped(f.cust, k, e.target.value);
      f.cust.sug = SUGGEST_KEYS.includes(k) ? { k, list: custSuggest(customers().list, k, e.target.value), at: -1 } : null;
      drawSug(k); syncCustEdit(); drawEdit(); queueDraft();
    });
    // The suggestion list under the box being typed in: mouse (mousedown keeps the caret) or Up/Down/Enter picks, Escape closes.
    function drawSug(k) {
      const box = $('dcSug-' + k), input = $(CUST_IDS[k]); if (!box || !input) return;
      const tmp = doc.createElement('div'); tmp.innerHTML = sugHtml(st.edit.cust, k);
      box.replaceWith(tmp.firstElementChild);
      const g = st.edit.cust.sug, open = !!(g && g.k === k && g.list.length);
      input.setAttribute('aria-expanded', String(open));
      if (open && g.at >= 0) input.setAttribute('aria-activedescendant', `dcOpt-${k}-${g.at}`); else input.removeAttribute('aria-activedescendant');
    }
    function closeSug() { const f = st.edit; if (f && f.cust.sug) { const k = f.cust.sug.k; f.cust.sug = null; drawSug(k); } }
    function pickSug(i) {
      const f = st.edit, g = f && f.cust.sug, c = g && g.list[i]; if (!c) return;
      const k = g.k;
      custPick(f.cust, c);
      drawEditRail(); syncCustEdit(); drawEdit(); queueDraft();
      const el = $(CUST_IDS[k]); if (el) { el.focus(); try { el.setSelectionRange(el.value.length, el.value.length); } catch (_) {} }
    }
    rail.addEventListener('mousedown', e => { const o = st.edit && e.target.closest && e.target.closest('.sug [data-pick]'); if (o) { e.preventDefault(); pickSug(Number(o.dataset.pick)); } });
    rail.addEventListener('focusout', e => { if (e.target.dataset && SUGGEST_KEYS.includes(e.target.dataset.cf)) closeSug(); });
    rail.addEventListener('change', e => { const f = st.edit; if (f && e.target.id === 'dcUpdate') { f.cust.touched = true; f.cust.box = e.target.checked; syncCustEdit(); } });
    rail.addEventListener('keydown', e => {
      const f = st.edit, k = e.target.dataset && e.target.dataset.cf; if (!f || !k) return;
      const g = f.cust.sug && f.cust.sug.k === k && f.cust.sug.list.length ? f.cust.sug : null;
      if (g && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); g.at = (g.at + (e.key === 'ArrowDown' ? 1 : g.list.length - 1 + (g.at < 0 ? 1 : 0))) % g.list.length; drawSug(k); return; }
      if (g && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSug(); return; }
      if (e.key === 'Enter') { e.preventDefault(); if (g && g.at >= 0) pickSug(g.at); else closeSug(); } // Enter never saves by surprise
    });
    doc.addEventListener('mousedown', e => { const menu = $('menu'); if (!menu.hidden && !menu.contains(e.target) && !e.target.closest('[data-act="pay"]')) menu.hidden = true; });
    doc.addEventListener('keydown', e => {
      if (e.key === 'Escape') { $('menu').hidden = true; return; }
      if (!['ArrowDown', 'ArrowUp'].includes(e.key) || (e.target.tagName === 'INPUT' && e.target.id !== 'q') || st.phase !== 'ready' || st.edit) return;
      const rows = openRows(currentView(), ui);
      const i = rows.findIndex(r => r.txnId === ui.sel);
      const n = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
      if (n) { e.preventDefault(); select(n.txnId); }
    });
    // Scanner typed like a keyboard: keys under SCAN_GAP ms apart, ending in Enter or Tab, are a scan. Its keys are kept out of the
    // page, the text box it landed in (search, or a customer field during an edit) keeps its text, and the code goes on: app, to the
    // last sale tab, or to the open edit's lines (main's scanTarget); website, during an edit, to the edit's lines (other keys are
    // already forwarded to the edit frame by ledger-tab.js, so only a scan typed in a text box is caught here).
    const SCAN_GAP = 35, SCAN_MIN = 4;
    const isText = el => !!el && ((el.tagName === 'INPUT' && !['checkbox', 'radio', 'button'].includes(el.type)) || el.tagName === 'TEXTAREA');
    let burst = '', lastKey = 0, saved = null;
    doc.addEventListener('keydown', e => {
      const h = host(), web = st.edit && st.edit.scan, send = web || (h && h.scan);
      if (!send || e.ctrlKey || e.metaKey || e.altKey || (web && !isText(e.target))) return;
      const now = e.timeStamp || Date.now();
      const fast = now - lastKey < SCAN_GAP;
      lastKey = now;
      if (e.key.length === 1) {
        if (!fast) { burst = ''; saved = isText(e.target) ? { el: e.target, v: e.target.value } : null; }
        burst += e.key;
        if (burst.length >= 3) e.preventDefault(); // three keys each under 35 ms apart is a scanner, never a person
        return;
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && fast && burst.length >= SCAN_MIN) {
        e.preventDefault(); e.stopPropagation();
        if (saved && saved.el.value !== saved.v) { saved.el.value = saved.v; saved.el.dispatchEvent(new root.Event('input', { bubbles: true })); }
        const code = burst; burst = ''; saved = null;
        if (root.MPEDocumentRenderer?.isDocumentScan?.(code)) void openDocument(code);
        else if (st.openingPaper) toast('Wait for Edit and scan that item again.');
        else send(code);
        return;
      }
      if (!fast) burst = '';
    }, true);
    doc.addEventListener('change', e => {
      const f = e.target.closest('[data-filter]');
      if (f) { ui[f.dataset.filter] = f.value; ui.sel = ''; $('list').scrollTop = 0; draw(); }
    });
    // Cmd/Ctrl+Z and Shift+Cmd/Ctrl+Z (see stepHistory). A field the user has just typed in keeps the browser's own typing undo; an open dialog is left alone.
    let typed = null;
    doc.addEventListener('input', e => { typed = e.target; }, true);
    doc.addEventListener('focusout', e => { if (e.target === typed) typed = null; }, true);
    doc.addEventListener('keydown', e => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || String(e.key).toLowerCase() !== 'z' || e.defaultPrevented) return;
      if ((typed && typed === doc.activeElement) || doc.querySelector('dialog[open]') || (!hist.done.length && !hist.undone.length)) return;
      e.preventDefault(); stepHistory(e.shiftKey);
    });
    const q = $('q');
    q.value = ui.q;
    let qTimer = 0; // P15: redraw once typing pauses
    q.addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(() => { ui.q = q.value; ui.sel = ''; $('list').scrollTop = 0; draw(); }, 150); });
    let pending = 0;
    $('list').addEventListener('scroll', () => { if (pending) return; pending = root.requestAnimationFrame(() => { pending = 0; const l = $('list'); ui.scroll = l.scrollTop; remember(); if (l.querySelector('[data-act="more"]') && l.scrollHeight - l.scrollTop - l.clientHeight < l.clientHeight * 2) { st.limit += PAGE; draw(); } }); }); // the list scrolls on without a Show more press (Trevor, 2026-12-18)
    // Column handles: drag, double-click to reset, arrows when focused. `mine` holds only what was changed, so an untouched edge keeps following the screen's default.
    const mine = colsLoad(), main = $('main');
    const applyCols = first => {
      const c = colsClamp(mine, main.clientWidth || root.innerWidth, first);
      main.style.setProperty('--list-w', c.list + 'px'); main.style.setProperty('--rail-w', c.rail + 'px');
      return c;
    };
    const setCol = (k, px) => { mine[k] = px; const c = applyCols(k); mine[k] = c[k]; colsSave(mine); fitDocument(); sendRect(); };
    [['list', 'gripL', 1], ['rail', 'gripR', -1]].forEach(([k, id, dir]) => {
      const g = $(id);
      g.addEventListener('pointerdown', e => {
        if (e.button) return;
        e.preventDefault(); g.classList.add('drag'); doc.body.classList.add('dragging');
        const x0 = e.clientX, w0 = applyCols(k)[k];
        const move = ev => setCol(k, w0 + dir * (ev.clientX - x0));   // on the document, so a fast drag over the page or the PDF never drops the handle
        const end = () => { g.classList.remove('drag'); doc.body.classList.remove('dragging'); doc.removeEventListener('pointermove', move); doc.removeEventListener('pointerup', end); doc.removeEventListener('pointercancel', end); };
        doc.addEventListener('pointermove', move); doc.addEventListener('pointerup', end); doc.addEventListener('pointercancel', end);
      });
      g.addEventListener('dblclick', () => { delete mine[k]; applyCols(k); colsSave(mine); fitDocument(); sendRect(); });
      g.addEventListener('keydown', e => {
        const step = e.key === 'ArrowLeft' ? -20 : e.key === 'ArrowRight' ? 20 : 0;
        if (step) { e.preventDefault(); setCol(k, applyCols(k)[k] + dir * step); }
      });
    });
    applyCols();
    root.addEventListener('resize', () => applyCols());   // registered first, so fitDocument below sees the new widths
    root.addEventListener('resize', () => { fitDocument(); sendRect(); });
    if (root.ResizeObserver) new root.ResizeObserver(sendRect).observe($('editSlot')); // bar height, rail width, window: the slot moves
    // Coming back to the tab: fresh numbers from other computers, same search, row and scroll.
    const returning = returnRefresh({ st, local, load, hidden: () => doc.visibilityState === 'hidden' || frameHidden(),
      resume() {
        const now = Date.now();
        if (st.hideAt && st.hideAt <= now) draw();
        else { hideTimer(now); watchVoid(byId(ui.sel)); }
      },
    });
    doc.addEventListener('visibilitychange', () => {
      if (doc.visibilityState === 'hidden') returning.cancel();
      else if (st.phase === 'ready') returning.show();
    });
    doc.addEventListener('visibilitychange', showHeld);
    root.addEventListener('focus', showHeld);
    root.addEventListener('mpe-ledger-host', showHeld); // the app's "History is shown again"
    doc.addEventListener('visibilitychange', () => { if (doc.visibilityState === 'hidden') { clearTimeout(st.hideT); st.hideT = 0; local.hold(); } }); // no timer while hidden
    root.addEventListener('mpe-ledger-host', () => {
      if (st.phase === 'ready' && st.loadedHost === host()) returning.show();
      else autoLoad(); // first host connection or sign-in retry
    });
    // A document saved on this computer: the register writes mpe_print_history, which fires 'storage' here. No Sheets call.
    root.addEventListener('storage', e => local.onStorage(e));
    root.addEventListener('resize', () => local.flush()); // the website's hidden frame resizes when it is shown again
    root.addEventListener('resize', showHeld);
    api.refresh = autoLoad;
    api.openDocument = openDocument;
    root.addEventListener('mpe-paper-rescan', () => toast('Wait for Edit and scan that item again.'));
    load();
    if (root.mpeDesktop && root.mpeDesktop.onShowSale) root.mpeDesktop.onShowSale(id =>
      root.MPEDocumentRenderer?.isDocumentScan?.(id) ? openDocument(id) : showSale(String(id)));
  }

  const ICON = {
    pdf: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m-4-4 4 4 4-4M5 20h14"/></svg>',
    right: '<svg class="i sm" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>',
    down: '<svg class="i sm" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>',
    payLink: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>',
    pay: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5.5" width="18" height="13" rx="2"/><path d="M3 10h18M7 15h3"/></svg>',
    save: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m4.5 12.5 4.5 4.5 10.5-11"/></svg>',
    retype: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7h12l-3-3M17 17H5l3 3"/></svg>',
    cancel: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="m9 9 6 6m0-6-6 6"/></svg>',
    uncancel: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>',
    check: '<svg class="i sm" viewBox="0 0 24 24" aria-hidden="true"><path d="m4.5 12.5 4.5 4.5 10.5-11"/></svg>',
    reprint: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 9V3.5h10V9"/><rect x="3.5" y="9" width="17" height="8" rx="1.5"/><path d="M7 14h10v6.5H7z"/></svg>',
    email: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5.5" width="18" height="13" rx="1.5"/><path d="m3.5 6.5 8.5 6.5 8.5-6.5"/></svg>',
    edit: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/></svg>',
    undoPay: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>',
    toSale: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4h2.5l2.2 10.5h10.6L20.5 7H7"/><circle cx="9.5" cy="19" r="1.3"/><circle cx="17" cy="19" r="1.3"/></svg>',
    copy: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="1.5"/><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8"/></svg>',
    giveCredit: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 12.5V4.5h8l9 9-8 8z"/><circle cx="8" cy="9" r="1.4"/></svg>',
    newInvoice: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  };
  const api = { ...pure, withDeposit, cardFeeOf, localRefresh, returnRefresh, boot };
  return api;
});
