'use strict';

// Invoices and quotes print through Desktop's Ledger template: the page hands over the sale on screen, and falls back to its
// own layout when Desktop says so or does not have the call. Run: node POS/test_ledger_document_print.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { factsFromRequest } = require('../POSDesktop/src/document-print');

const page = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const start = page.indexOf('function ledgerDocumentRequest(');
const end = page.indexOf('function buildInvoiceSig()');
assert.ok(start > 0 && end > start);

const build = (docType, screen = {}) => {
  const sandbox = {
    _docType: docType, _currentTxnId: screen.txnId || null, _reprintSource: screen.reprint || null,
    document: { getElementById: (id) => (id === 'docPO' && screen.po !== undefined ? { value: screen.po }
      : id === 'docReceivedBy' && screen.receivedBy !== undefined ? { value: screen.receivedBy }
      : id === 'signatureBtn' && screen.signature ? { classList: { contains: (c) => c === 'active' } } : null) },
    tbody: { querySelectorAll: () => (screen.serialTyped ? [{ value: ' ' }, { value: 'SN123' }] : [{ value: '' }]) },   // the typed serial boxes
    regCreditApplied: () => screen.creditCents || 0, regDepositCents: () => screen.depositCents || 0,
    window: { MPELedgerData: require('./ledger-data.js'), ...(screen.desktop ? { mpeDesktop: screen.desktop } : {}) },
    captureOrder: () => screen.order || null, activeDocNumber: () => screen.number || null,
    _currentTxnDate: screen.date || null, _pendingTxnDate: null, saleStartDate: () => new Date(), Intl, Date, Math, String, Number,
    shopReviewOn: () => !!screen.review, // the shop-wide Review QR switch (a local cache read in the page)
  };
  vm.createContext(sandbox);
  vm.runInContext(page.slice(page.indexOf('const TAX_RATE'), page.indexOf('const CARD_FEE_RATE') + 30) + ';\n' + page.slice(page.indexOf('function checkoutTotals'), page.indexOf('let discountControlsEnabled')), sandbox);
  vm.runInContext(page.slice(page.indexOf('function formatPhone'), page.indexOf('// ─── CUSTOMER AUTOFILL')), sandbox);
  vm.runInContext(page.slice(start, end), sandbox);
  return vm.runInContext('ledgerDocumentRequest()', sandbox);
};

test('Auto Print offers Desktop the template first and keeps the page layout as the fallback', () => {
  const auto = page.slice(page.indexOf('async function autoPrint()'), page.indexOf("window.addEventListener('beforeprint'"));
  const document = auto.indexOf('mpeDesktop.printDocument(documentRequest)');
  const legacy = auto.indexOf('mpeDesktop.printReceipt(');
  assert.ok(document > 0 && legacy > document);
  assert.match(auto, /documentResult && !documentResult\.fallback/);
});

test('an invoice and a quote print from the sale screen with the new L/Q numbers and the screen totals', () => {
  const order = (cardFee) => ({
    customer: { name: 'KEONI', company: 'ISLAND LLC', phone: '808', email: '', addr: 'PO BOX 1', city: 'KAHULUI', state: 'HI', zip: '96732' },
    toggles: { cardFee },
    items: [
      { pn: 'MS 271', desc: 'Saw', make: 'STIHL', qty: 2, ea: 100, sub: 200, sn: ['A1'] },
      { pn: 'CHAIN', desc: 'Chain', qty: 1, ea: 18, sub: 18, originalEa: 20, discountPerUnit: 2 },
      { pn: 'Note', desc: 'Thanks', qty: 1, ea: 0, sub: 0 },
    ],
  });
  const screen = (number, cardFee = false) => ({ order: order(cardFee), number, date: '2026-10-31T01:30:00.000Z', po: ' PO-5 ' });
  const invoice = build('invoice', { ...screen('L21001'), txnId: 'TX-1030-1530-00-2' });
  assert.equal(factsFromRequest(JSON.parse(JSON.stringify(invoice))).issued.transaction_id, 'TX-1030-1530-00-2');
  const reprint = build('invoice', { ...screen('L21001'), txnId: 'another', reprint: { txnId: invoice.txnId } });
  assert.equal(reprint.txnId, invoice.txnId);
  assert.equal(invoice.number, 'L21001');
  assert.equal(invoice.po, 'PO-5');
  assert.equal(invoice.dueDate, '2026-11-29');
  assert.deepEqual(JSON.parse(JSON.stringify(invoice.totals)), { subtotal: '218.00', card_fee: '0.00', tax: '10.27', rounding: '0.00', total: '228.27' });
  assert.equal(invoice.lines[0].make, 'STIHL');
  assert.equal(invoice.lines[1].discount_amount, '2.00');
  assert.equal(invoice.lines[1].original_unit_amount, '20.00');
  assert.equal(invoice.lines[2].kind, 'note');
  const facts = factsFromRequest(JSON.parse(JSON.stringify(invoice)));
  assert.equal(facts.issued.document_number, 'L21001');
  assert.equal(facts.issued.document_date, '2026-10-30');
  assert.equal(facts.totals.total, '228.27');
  const quote = build('quote', screen('Q91002', true));
  assert.equal(quote.po, 'PO-5');   // every type keeps its PO (Trevor, 2026-12-06)
  assert.equal(quote.dueDate, null);
  assert.equal(quote.totals.card_fee, '6.85');
  assert.equal(quote.totals.total, '235.12');
  assert.equal(factsFromRequest(JSON.parse(JSON.stringify(quote))).issued.document_number, 'Q91002');
  assert.equal(build('receipt', screen('R21003')).type, 'receipt');
  assert.equal(build('internal', screen('L21001')), null);
  assert.equal(build('invoice', {}), null, 'no sale on screen: nothing to print');
  assert.deepEqual(JSON.parse(JSON.stringify(invoice.customer.billing_address)),
    { lines: ['PO BOX 1'], city: 'KAHULUI', region: 'HI', postal_code: '96732', country: '' });
  const blank = screen('L21001');
  blank.order.customer = {};
  assert.equal(build('invoice', blank).customer.address, '');
});

test('a printed invoice or quote stays what it is while it is on screen; Internal still falls back to Receipt after a print', () => {
  const at = page.indexOf('function resetOneOffDocTypeAfterPrint()');
  assert.ok(at > 0, 'cleanupPrint resets the document type through resetOneOffDocTypeAfterPrint');
  assert.match(page.slice(page.indexOf('function cleanupPrint()'), page.indexOf('function readTenderSelection')), /resetOneOffDocTypeAfterPrint\(\);/);
  const after = (docType, state = {}) => {
    const sandbox = { _docType: docType,
      _currentTxnId: state.saved ? 'TX-1031-0900-00-1' : null, _reprintSource: state.reprint ? { txnId: 'TX-1' } : null };
    sandbox.setDocType = (type) => { sandbox._docType = type; };
    vm.createContext(sandbox);
    vm.runInContext(page.slice(at, page.indexOf('\n}\n', at) + 3) + '\nresetOneOffDocTypeAfterPrint();', sandbox);
    return sandbox._docType;
  };
  // A saved invoice keeps its number: Save or Print again must not rewrite it as a receipt.
  assert.equal(after('invoice', { saved: true }), 'invoice');
  assert.equal(after('invoice', { reprint: true }), 'invoice');
  assert.equal(after('quote', { saved: true }), 'quote');   // report e58b8e0b: a printed quote was re-saved as a receipt
  assert.equal(after('quote', { reprint: true }), 'quote');
  assert.equal(after('quote'), 'receipt');
  assert.equal(after('internal', { saved: true }), 'receipt');
  assert.equal(after('receipt', { saved: true }), 'receipt');
});

test('Review QR: the invoice request carries review only when the shop switch is on; quotes never', () => {
  const order = { customer: { name: 'TEST', company: '', phone: '', email: '' }, toggles: { cardFee: false },
    items: [{ pn: 'TST1', desc: 'Test part', qty: 1, ea: 10, sub: 10, sn: [] }] };
  const screen = { order, number: 'L21001', date: '2026-11-05T20:00:00.000Z' };
  assert.equal(build('invoice', { ...screen, review: true }).review, true);
  assert.equal('review' in build('invoice', screen), false);
  assert.equal('review' in build('quote', { ...screen, number: 'Q21001', review: true }), false);
  assert.equal(build('receipt', { ...screen, number: 'R21001', review: true }).review, true, 'receipts carry it too (customer copy)');
  assert.equal('review' in build('receipt', { ...screen, number: 'R21001' }), false);
});

// Register receipts print with the shared template (History's layout), not the old POS page.
const receiptScreen = (extra = {}) => ({ number: 'R21050', date: '2026-11-06T20:00:00.000Z',
  order: { customer: { name: 'KEONI', company: '', phone: '8085550142', email: '', addr: 'PO BOX 1', city: 'KAHULUI', state: 'HI', zip: '96732' }, toggles: { cardFee: false },
    items: [{ pn: 'MS 271', desc: 'Saw', qty: 1, ea: 100, sub: 100, sn: ['A1'] }] },
  ...extra });

test('a receipt gets a request (Internal never): warranty only when a serial was typed, signature only when the toggle is on', () => {
  const plain = build('receipt', receiptScreen());
  assert.equal(plain.type, 'receipt');
  assert.equal('warranty' in plain, false);
  assert.equal('signature' in plain, false);
  assert.equal(build('receipt', receiptScreen({ serialTyped: true })).warranty, true);
  assert.equal(build('receipt', receiptScreen({ signature: true })).signature, true);
  assert.equal(build('quote', receiptScreen({ number: 'Q21050', signature: true })).signature, true);
  assert.equal('signature' in build('invoice', receiptScreen({ number: 'L21050', signature: true })), false, 'an invoice has its own signature box');
  assert.equal('warranty' in build('invoice', receiptScreen({ number: 'L21050', serialTyped: true })), false);
  assert.equal(build('internal', receiptScreen({ serialTyped: true, signature: true })), null);
  assert.equal(build('receipt', { ...receiptScreen(), order: null }), null);
});

test('store credit on a receipt: History\'s note line, a card fee only on what the card pays, totals unchanged', () => {
  const none = build('receipt', receiptScreen());
  const used = build('receipt', receiptScreen({ creditCents: 3000 }));
  const note = used.lines[used.lines.length - 1];
  assert.equal(note.kind, 'note');
  assert.equal(note.description, 'Store credit \u2212$30.00. Amount paid $74.71.');
  assert.equal(used.lines.length, none.lines.length + 1);
  assert.equal(used.totals.total, '104.71');
  const history = require('./ledger.js').withDeposit({ kind: 'receipt', creditUsed: 30, total: 104.71, items: [] });
  assert.equal(history.items[0].desc, note.description, 'the register and History say the same words');
  const withFee = build('receipt', receiptScreen({ creditCents: 3000, order: { ...receiptScreen().order, toggles: { cardFee: true } } }));
  assert.equal(withFee.totals.card_fee, '2.24');   // 3% of (100 + 4.71 - 30)
  assert.equal(build('quote', receiptScreen({ number: 'Q21050', creditCents: 3000 })).lines.length, none.lines.length, 'credit is a receipt thing');
  assert.deepEqual(factsFromRequest(JSON.parse(JSON.stringify(used))).totals.total, '104.71');
});

test('the Print button, Manual print, Save PDF and Email try the template first and keep the page layout as the fallback', () => {
  const auto = page.slice(page.indexOf('async function autoPrint()'), page.indexOf("window.addEventListener('beforeprint'"));
  assert.match(auto, /!window\.mpeDesktop\) \{[\s\S]*printDocumentInBrowser\(ledgerDocumentRequest\(\)\)/, 'website Print');
  assert.ok(auto.indexOf('printDocumentInBrowser') < auto.indexOf('Preserve the existing unconfigured/legacy till behavior'));
  assert.match(auto, /fetch\(POS_PRINT_URL/, 'the localhost helper stays');
  const manual = page.slice(page.indexOf('async function manualPrint()'), page.indexOf('const AUTO_PRINT_REPEAT_GUARD_MS'));
  assert.match(manual, /!window\.mpeDesktop && await printDocumentInBrowser\(ledgerDocumentRequest\(\)\)/);
  assert.match(manual, /window\.print\(\)/);
  assert.match(page, /const templatePdf = await templatePdfBlob\(ledgerDocumentRequest\(\)\)/);
  assert.match(page, /const docRequest = ledgerDocumentRequest\(\);[^\n]*\n\s*await saleEmailPayments\(docRequest\);\s*const templatePage = \(await documentPagesFor\(docRequest\)\)\?\.\[0\] \|\| null/);
  // Quick print: nothing the Desktop Print button runs waits on the network for the template.
  const tools = page.slice(page.indexOf('let _docTools = null;'), page.indexOf('let _printMoneySnapshot'));
  assert.match(tools, /if \(!window\.mpeDesktop\) setTimeout\(/, 'the website fetches the template shortly after load, not at Print');
  assert.doesNotMatch(auto.slice(0, auto.indexOf('mpeDesktop.printDocument')), /documentPagesFor|templatePdfBlob|readTemplate/);
});

test('the counter QR carries the exact register number, still accepts old keys and ignores product numbers', () => {
  const R = require('./document-renderer.js');
  const record = { txnId: 'TX-1222-1032-15-2', number: 'R21011' };
  const key = R.documentCode(record.txnId);
  assert.ok(R.matchesDocument(key, record));
  for (const number of ['R21011', 'Q31001', 'L41035', 'R110004', 'Q51001']) {
    assert.equal(R.documentCode(record.txnId, number), number);
    assert.ok(R.validDocumentScan(number));
    assert.ok(R.matchesDocument(number, { ...record, number }));
    assert.ok(!R.matchesDocument(number, { ...record, number: number + '0' }));
  }
  for (const value of ['1001100', 'Q110000332', 'R91001', 'L21000', 'R2101', 'Q11001X']) {
    assert.ok(!R.isDocumentScan(value));
    assert.equal(R.documentCode(record.txnId, value), key);
  }
  assert.equal(R.documentStrip(null, 'R21011'), '');
  assert.match(R.documentStrip(null, 'PREVIEW', true), /Preview QR sample/);
  assert.match(R.documentStrip(record.txnId, record.number), /History QR/);
});

test('the shared printed heading uses the saved Hawaii time, including register and History copies', () => {
  const L = require('./ledger-data.js');
  const P = require('./ledger.js');
  const R = require('./document-renderer.js');
  const template = R.parseTemplate(fs.readFileSync(path.join(__dirname,'document-template.html'),'utf8'));
  const order = {customer:{name:'TEST CUSTOMER'},toggles:{},items:[{pn:'TEST',desc:'Test part',qty:1,ea:10,sub:10,sn:[]}]};
  const request = build('invoice',{order,number:'L21001',date:'2026-11-13T05:03:00Z'});
  const desktop = factsFromRequest(request), website = L.factsFromRequest(request);
  assert.equal(desktop.issued.document_date,'2026-11-12');
  assert.equal(desktop.issued.document_time,'7:03 PM');
  assert.deepEqual(JSON.parse(JSON.stringify(website)),JSON.parse(JSON.stringify(desktop)));
  for(const type of ['invoice','receipt','quote']) {
    const rec={kind:type,date:'2026-11-12',time:'19:03:00',number:'L21001',name:'TEST CUSTOMER',items:[{pn:'TEST',desc:'Test part',qty:1,ea:10,sub:10,serials:[],off:0}],total:10.47};
    const q=P.requestFromRecord(rec);
    const pages=L.documentPages(q,R,template,R.DEFAULT_SETTINGS);
    assert(pages.length>0);
    for(const page of pages) assert.match(page.html || page, /class="date">November 12, 2026 · 7:03 PM<\/span>/);
    assert.equal(factsFromRequest(q).issued.document_time,'7:03 PM');
    rec.time='';const noTime=P.requestFromRecord(rec);
    assert.equal(factsFromRequest(noTime).issued.document_time,'');
    for(const page of L.documentPages(noTime,R,template,R.DEFAULT_SETTINGS)) assert.doesNotMatch(page.html || page,/12:00 PM/);
  }
});

// Received by (K5, Trevor 2026-11-13): the name typed on the sale screen prints on the Print line above the signature, on the
// invoice's merchant copy and on a receipt or quote with Signature. An older cached template (no '.received' pieces) prints the blank line.
test('Received by fills the signature Print line on the app and the website; an older template still prints', () => {
  const L = require('./ledger-data.js');
  const R = require('./document-renderer.js');
  const { extrasFromRequest } = require('../POSDesktop/src/document-print');
  const text = fs.readFileSync(path.join(__dirname, 'document-template.html'), 'utf8');
  const template = R.parseTemplate(text);
  const order = { customer: { name: 'TEST CUSTOMER' }, toggles: {}, items: [{ pn: 'TEST', desc: 'Test part', qty: 1, ea: 10, sub: 10, sn: [] }] };
  const named = (type, extra = {}) => ({ ...build(type, { order, number: type === 'invoice' ? 'L21001' : 'R21001', date: '2026-11-13T05:03:00Z' }), received_by: 'KEONI <K>', ...extra });
  const line = /Print: <span class="sig-underline">KEONI &lt;K&gt;<\/span>/;
  const invoice = L.documentPages(named('invoice'), R, template, R.DEFAULT_SETTINGS);
  assert.doesNotMatch(invoice[0], line, 'customer copy has no signature box');
  assert.match(invoice[1], line, 'merchant copy prints the name');
  assert.match(L.documentPages(named('receipt', { signature: true }), R, template, R.DEFAULT_SETTINGS)[0], line);
  assert.doesNotMatch(L.documentPages(named('receipt'), R, template, R.DEFAULT_SETTINGS)[0], /Print:/, 'no Signature toggle: no box');
  assert.deepEqual(extrasFromRequest(named('invoice')).received_by, 'KEONI <K>', 'the app passes it to the renderer');
  assert.equal(extrasFromRequest({ type: 'invoice' }).received_by, undefined);
  assert.equal(build('receipt', { order, number: 'R21001', receivedBy: ' keoni ' }).received_by, 'KEONI', 'the register sends the typed name, uppercase');
  assert.equal('received_by' in build('receipt', { order, number: 'R21001', receivedBy: '  ' }), false, 'blank: not sent');
  const old = R.parseTemplate(text.replace(/<template data-name="counter\.sig?n?\.received">[\s\S]*?<\/template>\n/g, ''));
  assert.equal(old.has('counter.sig.received') || old.has('counter.sign.received'), false);
  assert.match(L.documentPages(named('invoice'), R, old, R.DEFAULT_SETTINGS)[1], /Print: <span class="sig-underline"><\/span>/);
  // An older renderer fills the unchanged pieces: they carry no new slot.
  assert.doesNotMatch(template.get('counter.sig') + template.get('counter.sign'), /\{\{received\}\}/);
});

const plain = (v) => JSON.parse(JSON.stringify(v));
// Deposit at the register and the after-tax order discount (Trevor, 2026-11-16): what the register's request carries.
test('a deposit taken with the sale rides as payments (website, or an app with documentPayments); an older app gets paid / deposit; none = nothing', () => {
  const order = { customer: { name: 'TEST' }, toggles: {}, items: [{ pn: 'TEST', desc: 'Test part', qty: 1, ea: 100, sub: 100, sn: [] }] };
  const screen = (extra) => ({ order, number: 'L21001', date: '2026-11-16T20:00:00Z', depositCents: 2500, ...extra });
  assert.deepEqual(plain(build('invoice', screen()).payments), [{ date: '2026-11-16', amount: '25.00' }]);
  assert.deepEqual(plain(build('quote', screen({ number: 'Q21001' })).payments), [{ date: '2026-11-16', amount: '25.00' }]);
  assert.deepEqual(plain(build('invoice', screen({ desktop: { documentPayments: true } })).payments), [{ date: '2026-11-16', amount: '25.00' }]);
  const old = build('invoice', screen({ desktop: {} }));
  assert.equal(old.payments, undefined);
  assert.equal(old.paid, '25.00');
  assert.equal(build('quote', screen({ number: 'Q21001', desktop: {} })).deposit, '25.00');
  const none = build('invoice', screen({ depositCents: 0 }));
  assert.equal(none.payments, undefined); assert.equal(none.paid, undefined);
  // the pages the renderer makes from it: Total, the deposit row, Remaining due
  const R = require('./document-renderer.js'), L = require('./ledger-data.js');
  const template = R.parseTemplate(fs.readFileSync(path.join(__dirname, 'document-template.html'), 'utf8'));
  const html = L.documentPages(build('invoice', screen()), R, template, R.DEFAULT_SETTINGS)[0];
  assert.match(html, />11\/16<\/span><span>-\$25\.00</);
  assert.match(html, />Remaining due<\/span><span>\$79\.71</);
});

test('an after-tax order discount: taxed goods only, the discount is no line, it rides in totals; an older app gets the page layout', () => {
  const goods = { pn: 'TEST', desc: 'Test part', qty: 1, ea: 100, sub: 100, sn: [] };
  const cut = (desc, off) => ({ pn: 'Discount', desc, qty: 1, ea: -off, sub: -off, sn: [] });
  const order = (extra) => ({ customer: { name: 'TEST' }, toggles: {}, items: [goods, ...extra] });
  const screen = (items, extra) => ({ order: order(items), number: 'L21001', date: '2026-11-16T20:00:00Z', ...extra });
  const after = build('invoice', screen([cut('Order discount after tax (10%)', 10.47)]));
  assert.deepEqual(plain(after.lines.map((l) => l.part_number)), ['TEST']);
  assert.deepEqual(JSON.parse(JSON.stringify(after.totals)), { subtotal: '100.00', card_fee: '0.00', tax: '4.71', rounding: '0.00', total: '94.24',
    discount_after_tax: '10.47', discount_after_tax_percent: '10' });
  // a card fee is on what is left
  const fee = build('invoice', screen([cut('Order discount after tax', 10)], { order: { ...order([cut('Order discount after tax', 10)]), toggles: { cardFee: true } } }));
  assert.equal(fee.totals.total, '97.55');
  assert.equal(fee.totals.card_fee, '2.84');
  // before tax is exactly as it was: a line, taxed down
  const before = build('invoice', screen([cut('Order discount', 10)]));
  assert.deepEqual(plain(before.lines.map((l) => l.part_number)), ['TEST', 'Discount']);
  assert.equal(before.totals.discount_after_tax, undefined);
  assert.equal(before.totals.subtotal, '90.00');
  // an app that cannot print it (no documentPayments flag) keeps the page layout
  assert.equal(build('invoice', screen([cut('Order discount after tax', 10)], { desktop: {} })), null);
  assert.notEqual(build('invoice', screen([cut('Order discount after tax', 10)], { desktop: { documentPayments: true } })), null);
  assert.notEqual(build('invoice', screen([cut('Order discount', 10)], { desktop: {} })), null);
  // the same discount through the real renderer equals the app's print service
  const R = require('./document-renderer.js'), L = require('./ledger-data.js');
  const template = R.parseTemplate(fs.readFileSync(path.join(__dirname, 'document-template.html'), 'utf8'));
  const html = L.documentPages(after, R, template, R.DEFAULT_SETTINGS)[0];
  assert.match(html, />Discount \(10%\)<\/span><span>-\$10\.47</);
  assert.doesNotMatch(html, /Order discount/);
});

test('Pay link: History pages offer the link in the invoice footer only when the request carries pay_link', () => {
  const R = require('./document-renderer.js'), L = require('./ledger-data.js');
  const template = R.parseTemplate(fs.readFileSync(path.join(__dirname, 'document-template.html'), 'utf8'));
  const order = { customer: { name: 'TEST', company: '', phone: '', email: '' }, toggles: { cardFee: false },
    items: [{ pn: 'TST1', desc: 'Test part', qty: 1, ea: 10, sub: 10, sn: [] }] };
  const request = build('invoice', { order, number: 'L21001', date: '2026-11-05T20:00:00.000Z' });
  const page = (r) => L.documentPages(r, R, template, R.DEFAULT_SETTINGS)[0];
  assert.ok(page(request).includes('Please send a check made payable to:'));
  assert.ok(!page(request).includes('pay via the link'));
  assert.ok(page({ ...request, pay_link: true }).includes('Please either pay via the link (surcharge added for credit cards) or send a check made payable to:'));
  for (const [ach, card, text] of [[true, false, 'bank transfer'], [false, true, 'credit card'], [true, true, 'bank transfer or credit card']]) {
    const pay_options = { ach, card, feeSaver: false };
    assert.ok(page({ ...request, pay_link: true, pay_options }).includes('Pay online by ' + text + ' or send a check'));
    assert.ok(!page({ ...request, pay_options }).includes('Pay online'));
  }
  assert.ok(page({ ...request, pay_link: true, pay_options: { ach: true, card: true, feeSaver: true } }).includes('surcharge added for credit cards'));
});

// Two kinds of note (Trevor, 2026-12-10, reports 7695d26d and a58e4aeb): the top Add note stands alone (centered, its own ruled row);
// Note below hangs off the item above it (the hook). Old notes (no kind) hang off an item above them, else stand alone.
test('Add note stands alone, Note below hangs off its item: request, History request, and both document styles', () => {
  const R = require('./document-renderer.js'), L = require('./ledger-data.js');
  const text = fs.readFileSync(path.join(__dirname, 'document-template.html'), 'utf8');
  const item = (pn, extra = {}) => ({ pn, desc: pn, qty: 1, ea: 10, sub: 10, sn: [], ...extra });
  const note = (desc, noteKind) => ({ pn: 'Note', desc, qty: 1, ea: 0, sub: 0, ...(noteKind ? { noteKind } : {}) });
  const order = { customer: { name: 'TEST' }, toggles: {}, items: [note('TOP', 'free'), item('A1'), note('UNDER', 'under'), note('OLD'), note('FREE BELOW AN ITEM', 'free'), item('B2')] };
  const request = plain(build('quote', { order, number: 'Q21001', date: '2026-12-10T20:00:00Z' }));
  assert.deepEqual(request.lines.filter(l => l.kind === 'note').map(l => [l.description, !!l.free]), [['TOP', true], ['UNDER', false], ['OLD', false], ['FREE BELOW AN ITEM', true]]);
  // a flagged-attached note with no item above it stands alone; so does an old note with only notes above it
  assert.deepEqual([...L.freeNotes([note('a', 'under'), note('b'), item('X'), note('c', 'under')])].map(n => n.desc), ['a', 'b']);
  // History: the saved flags decide (U / N), an old row has none
  const rows = L.transactionRowsForOrder({ txnId: 'T1', date: new Date(2026, 11, 10).toISOString(), docType: 'quote', docNumber: 'Q1', customer: {}, items: order.items }, 'T1', new Date(2026, 11, 10));
  assert.deepEqual(rows.filter(r => r[0] === 'item').map(r => r[18]), ['N', '', 'U', '', 'N', '']);
  const parsed = L.parseTransactions(rows.map(r => r.map(v => (v == null ? '' : String(v)))))[0];
  assert.deepEqual(parsed.items.map(i => i.pn === 'Note' ? (L.noteKindOf(i) || 'old') : '-'), ['free', '-', 'under', 'old', 'free', '-']);
  const html = (lines, settings = {}, tpl = text) => {
    const facts = L.factsFromRequest({ ...request, lines: plain(lines) });
    return R.renderOfficialHtml(R.parseTemplate(tpl), facts, {}, { ...R.DEFAULT_SETTINGS, ...settings });
  };
  const rowOf = (h, cls, word) => new RegExp(`<tr class="${cls}">(?:<td></td>)?<td colspan="\\d"[^>]*>${word}</td></tr>`).test(h);
  const c = html(request.lines);
  assert.ok(rowOf(c, 'nf', 'TOP') && rowOf(c, 'nf', 'FREE BELOW AN ITEM'), 'counter: top notes are centered rows of their own');
  assert.ok(rowOf(c, 'nt', 'UNDER') && rowOf(c, 'nt', 'OLD') && !rowOf(c, 'nt', 'TOP'), 'counter: attached notes keep the hook row');
  assert.match(text, /<tr class="nf"><td colspan="5" style="text-align:center/);
  const k = html(request.lines, { style: 'clean' });
  assert.ok(rowOf(k, 'note free', 'TOP') && rowOf(k, 'note', 'UNDER') && !rowOf(k, 'note free', 'UNDER'), 'clean style tells them apart too');
  // An older cached template (no .row.free pieces) prints the standing-alone note as before, never blank; so does a request an older app dropped `free` from.
  const oldText = text.replace(/<template data-name="(counter|clean)\.row\.free">[\s\S]*?<\/template>\n/g, '');
  assert.equal(R.parseTemplate(oldText).has('counter.row.free'), false);
  assert.ok(rowOf(html(request.lines, {}, oldText), 'nt', 'TOP'));
  assert.ok(rowOf(html(request.lines, { style: 'clean' }, oldText), 'note', 'TOP'));
  assert.ok(rowOf(html(request.lines.map(({ free, ...l }) => l)), 'nt', 'TOP'), 'no flag: the hook row it always had');
  assert.match(text, /<template data-name="counter\.row\.note">\n<tr class="nt"><td><\/td><td colspan="4">\{\{text\}\}<\/td><\/tr>/, 'the old piece is unchanged, so an old renderer prints notes as it did');
});

test('History keeps included identifiers for lookup but omits them on paper and in PDFs', () => {
  const L = require('./ledger-data.js'), P = require('./ledger.js'), R = require('./document-renderer.js');
  const template=R.parseTemplate(fs.readFileSync(path.join(__dirname,'document-template.html'),'utf8'));
  for (const kind of ['invoice','quote','receipt']) {
    const items = [
      {pn:'FA080116801',desc:'KMA 80 R · Set',ea:429.99,sub:429.99,serials:['789012301']},
      {pn:'45204006546',desc:' ↳ STIHL AK 30 S',ea:0,sub:0,serials:['789012302']},
      {pn:'41802000471',desc:' ↳ FS-KM',ea:0,sub:0,serials:[]},
      {pn:'48504006586',desc:'Extra battery',ea:200,sub:200,serials:['789012303']}
    ].map(x=>({...x,qty:1,off:0}));
    const req=P.requestFromRecord({kind,date:'2026-12-20',number:'L21001',name:'TEST',items,total:659.68});
    assert.deepEqual(req.lines.map(l=>l.part_number),['FA080116801','','','48504006586']);
    assert.equal(items[1].pn,'45204006546');
    assert.equal(req.lines[1].description,' ↳ AK 30 S');
    for(const style of ['clean','counter']) {
      const html=R.renderOfficialHtml(template,L.factsFromRequest(req),{},{...R.DEFAULT_SETTINGS,style},'customer');
      assert.doesNotMatch(html,/45204006546|41802000471/);
      assert.match(html,/789012302/);
      assert.match(html,/48504006586/);
    }
  }
});
