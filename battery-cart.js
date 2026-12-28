// Battery sets are a price on the existing physical lines. Keep each
// serial with the part that was actually scanned, even in mixed sets.
window.MPEBatteryCart = (() => {
  const { recipes, toolRecipes, solve, shop } = window.MPEBatterySets;
  const tools = new Map(toolRecipes.map(r => [r.tool, r]));
  const kits = new Map(recipes.map(r => [r.set, r]));
  const cartons = new Map(recipes.map(r => [MPEPartNumber.looseKey(r.set),r]));
  const kitFor = pn => kits.get(pn) || cartons.get(MPEPartNumber.looseKey(pn));
  const serialRecipe = p => /^stihl$/i.test(p?.make) &&
    (tools.get(normalizePN(p.pn)) || kitFor(normalizePN(p.pn)));
  const attachments = new Set(recipes.map(r => r.attachment).filter(Boolean));
  // The catalog has a second KMA package that MPE does not sell.
  const unsold = p => (p._nPN ?? normalizePN(p.pn)) === 'FA080116810' && /^stihl$/i.test(p.make);
  const chargers = new Set(recipes.map(r => r.charger));
  const batteries = new Set(recipes.map(r => r.battery));
  const ap = new Set(['48504006586', '48504006591']);
  const bundleBatteries = new Set([...ap,'48504006571']);
  for (const pn of bundleBatteries) batteries.add(pn);
  const byId = id => document.getElementById(id);
  const cents = n => Math.round(Number(n) * 100);
  const serials = i => Array.from(tbody.querySelectorAll('tr[data-sn-for="' + i + '"] .sn-input'), x => x.value.trim());
  function part(pn) {
    return (loaded ? exactScanParts(pn) : partsArray).find(p => {
      if (p._supersedeAlias || !/^stihl$/i.test(String(p.make).trim())) return false;
      const current = normalizePN(p.pn);
      if (current === pn) return true;
      // The exact index already follows Master's replacement. Accept a US
      // carton or tool only if it still belongs to this same verified set.
      if (!p._supersededFrom) return false;
      if (kits.has(pn)) return kitFor(current)?.set === pn;
      return tools.has(pn) && tools.get(current)?.set === tools.get(pn).set;
    });
  }
  function price(pn) {
    const p = part(pn);
    if (!(Number(p?.list) > 0)) return null;
    const rule = activeSaleForPart(p);
    return rule && rule.mode !== 'bulk'
      ? Math.max(0, cents(Math.max(Number(rule.regular) || 0, p.list)) - cents(rule.discount))
      : cents(p.list);
  }
  function bulk(pn, n) {
    const p = part(pn);
    return cents(bulkPriceTotal(n, price(pn) / 100, activeSaleForPart(p)));
  }
  function valid(r) {
    if (r?.exactBattery) return price(r.battery) != null && price(r.charger) != null;
    if (r?.shop) return price(r.charger) != null && [...bundleBatteries].some(pn => price(pn) != null);
    return r && [r.tool,r.set,r.battery,r.charger,r.attachment].filter(Boolean).every(pn => price(pn) != null);
  }
  const component = pn => batteries.has(pn) || chargers.has(pn) || attachments.has(pn);
  const charger = p => /^stihl$/i.test(p?.make) &&
    (chargers.has(normalizePN(p.pn)) || /^AL[ -]?\d/i.test(p.desc) && /charger/i.test(p.desc));
  const specialPN = 'PKGAP301AL101', specialBattery = '48504006591', specialCharger = '48504302522';
  function direct(p) {
    if (normalizePN(p.pn) === specialPN && part(specialBattery) && part(specialCharger)) {
      return {...part(specialBattery), _batterySpecial:true};
    }
    // An old carton code should ask the same question as the motor.
    if (unsold(p)) {
      const motor = part('FA080116801');
      return motor ? {...motor, _askSet:true} : null;
    }
    const r = /^stihl$/i.test(p.make) && kitFor(normalizePN(p.pn));
    return valid(r) ? part(r.tool) : null;
  }
  let sequence = 0;
  let updating = false, active = false, tracking = false, questions = [], loading = false;
  function reset(i) {
    const el = byId('price-' + i);
    if (el?._set?.included) byId('sub-' + i).readOnly = false;
    if (el) { delete el._set; el.removeAttribute('data-set-line'); el.closest('tr').classList.remove('set-child'); }
  }
  function bind(i, p, selected) {
    const pn = normalizePN(p.pn);
    if (p._freeEntry || !/^stihl$/i.test(p.make) || !(tools.has(pn) || component(pn))) return;
    const el = byId('price-' + i);
    el._set = { id: crypto.randomUUID(), sequence:++sequence, pn, choices: selected && !p._askSet ? ['yes'] : [], special:p._batterySpecial, desc: p.desc || '',
      price: el.dataset.price, original: el.dataset.originalEa, discount: el.dataset.discountPerUnit };
    el.dataset.setLine = i;
  }
  function snapshot(i) {
    const el = byId('price-' + i), s = el?._set;
    if (!s) return undefined;
    return { id:s.id, sequence:s.sequence, desc:s.desc, pn:s.pn, choices:s.choices.slice(), kit:tools.get(s.pn)?.set, virtual:s.virtual, manual:s.manual, special:s.special, override:s.override, previous:s.previous, held:s.held?.slice() };
  }
  function restore(i, data) {
    const s = byId('price-' + i)?._set;
    if (!s || data.pn !== s.pn) return;
    sequence = Math.max(sequence,data.sequence || 0);
    const choices = data.choices.slice();
    // A draft from the three-button version may have selected the discontinued
    // option. Ask again without dropping scans or adding a trimmer silently.
    if (!data.kit && tools.get(s.pn)?.attachment) {
      choices.forEach((v,n) => { choices[n] = v === 'attachment' ? 'yes' : v === 'yes' ? '' : v; });
    }
    Object.assign(s, {id:data.id, sequence:data.sequence || s.sequence, desc:data.desc ?? s.desc, choices, virtual:data.virtual, manual:data.manual, special:data.special, checked:true, override:data.override, previous:data.previous, held:data.held?.slice()});
  }
  function rows() {
    return Array.from(tbody.querySelectorAll('[data-set-line]'), el => {
      const i = Number(el.dataset.setLine);
      return {i,el,s:el._set,qty:Number(byId('qty-' + i).value) || 1, sn:serials(i)};
    }).sort((a,b) => a.s.sequence - b.s.sequence);
  }
  function family(pn) {
    return (tools.get(pn)?.batteryName || part(pn)?.desc || '').match(/^(AP|AK|AS)\b/i)?.[1].toUpperCase();
  }
  const serialSlot = ({s,i}) => (s.grouped || batteries.has(s.pn)) && rowNeedsUnitSerial(i);
  const matchesSlot = (pn,r) => !r || tools.get(pn)?.set === r.set ||
    pn === r.battery || (!r.exactBattery && ap.has(pn) && ap.has(r.battery));
  function holdSerial(serial, recipe) {
    if (_embeddedEdit || !['receipt','invoice'].includes(_docType)) return false;
    const current = rows();
    if (current.some(x => x.s.held?.includes(serial))) return true;
    const owner = recipe
      ? current.find(x => x.s.grouped && tools.get(x.s.pn)?.set === recipe.set)
      : current.findLast(x => !x.s.manual && (tools.has(x.s.pn) || x.s.special) && family(x.s.pn));
    if (!owner) return false;
    const open = current.some(x => serialSlot(x) && (recipe ? matchesSlot(x.s.pn,recipe) :
      family(x.s.pn) === family(owner.s.pn)));
    if (!open && (recipe || owner.s.grouped || owner.s.special)) return false;
    (owner.s.held ||= []).push(serial);
    updateSummary();
    return true;
  }
  function serialReview() {
    const current = rows();
    const filled = new Set(Array.from(tbody.querySelectorAll('.sn-input'), input => canonicalSerialNumber(input.value)));
    for (const {s} of current) if (s.held) s.held = s.held.filter(sn => !filled.has(sn));
    const owner = current.find(x => x.s.held?.length);
    if (!owner) return null;
    const serial = owner.s.held[0], choices = [];
    const recipe = multiSerials.has(canonicalSerialNumber(serial)) && tools.get(owner.s.pn);
    const tool = tools.get(owner.s.pn);
    const system = family(owner.s.pn);
    for (const {s,i} of current.filter(serialSlot)) {
      if (!recipe && (family(s.pn) !== system ||
          (tool?.exactBattery && batteries.has(s.pn) && s.pn !== tool.battery))) continue;
      if (!matchesSlot(s.pn,recipe)) continue;
      const models = new Set([s.pn]);
      if (s.virtual && !tool?.exactBattery && ap.has(s.pn)) for (const pn of ap) if (part(pn)) models.add(pn);
      for (const pn of models) {
        const name = tools.get(pn)?.name || part(pn)?.desc?.replace(/ battery$/i,'').replace(/\.0 /,' ');
        if (name) choices.push({id:s.id, pn, name, line:rowPos(i)});
      }
    }
    // A bare motor may have no battery row yet. Offer only its system,
    // retaining stricter model requirements for the two-battery blowers.
    if (!recipe && tool && !owner.s.grouped) {
      const models = tool.exactBattery ? [tool.battery] : new Set([tool.battery, ...batteries]);
      for (const pn of models) {
        if (family(pn) !== system || choices.some(c => c.pn === pn)) continue;
        const battery = part(pn);
        if (!battery || price(pn) == null) continue;
        choices.push({pn, name:battery.desc.replace(/ battery$/i,'').replace(/\.0 /,' '), add:true});
      }
    }
    const labels = choices.map(c => c.name);
    for (const c of choices) if (labels.indexOf(c.name) !== labels.lastIndexOf(c.name)) c.name += ' · Line ' + c.line;
    const batteryOnly = choices.length > 0 && choices.every(c => batteries.has(c.pn));
    return {serial, choices, batteryOnly, choose(choice) {
      if (_nextTransactionBusy || _printPreparationPromise || _directPrintInFlight ||
          byId('price-' + owner.i)?._set !== owner.s || owner.s.held[0] !== serial) return;
      if (!choice) { owner.s.held.shift(); updateSummary(); return; }
      if (choice.add) {
        const product = part(choice.pn);
        if (!product || family(choice.pn) !== system || !batteries.has(choice.pn) ||
            rows().some(x => x.sn.includes(serial))) return;
        // Use the normal physical scan path. No product-code or serial binding.
        owner.s.held.shift();
        const i = fillScannedPart(product);
        fillOpenScanSerial(i,serial);
        applyPackageDeals(serial,i);
        return;
      }
      const row = rows().find(x => x.s.id === choice.id && serialSlot(x));
      if (!row || Array.from(tbody.querySelectorAll('.sn-input')).some(input => canonicalSerialNumber(input.value) === serial)) {
        updateSummary();
        return;
      }
      if (choice.pn === row.s.pn) fillOpenScanSerial(row.i,serial);
      else if (row.s.virtual && ap.has(row.s.pn) && ap.has(choice.pn)) claim(part(choice.pn),serial,row.i);
    }};
  }
  function claimKit(p, serial) {
    const recipe = active && serial && serialRecipe(p);
    if (recipe) {
      const row = rows().find(x => tools.get(x.s.pn)?.set === recipe.set && rowNeedsUnitSerial(x.i));
      if (row) return fillOpenScanSerial(row.i,serial);
    }
    return false;
  }
  // An actual scan replaces the expected item, never a second charge.
  function claim(p, serial, target) {
    if (claimKit(p,serial)) return true;
    const pn = normalizePN(p.pn);
    if (!active || !component(pn)) return false;
    const current = rows();
    const special = target == null && current.find(x => x.s.special && x.s.pn === pn && x.sn.includes(''));
    if (special) {
      const slot = special.sn.indexOf('');
      if (serial) tbody.querySelectorAll('tr[data-sn-for="' + special.i + '"] .sn-input')[slot].value = serial;
      rememberLatestScannedSaleRow(special.i);
      markScanOriginRow(special.i);
      updateSummary();
      return true;
    }
    const expected = current.filter(x => x.s.virtual && !x.sn.some(Boolean) && (target == null || x.i === target));
    const row = expected.find(x => x.s.pn === pn) ||
      expected.find(x => ap.has(pn) && ap.has(x.s.pn));
    if (!row) return false;
    const i = row.i;
    updating = true;
    try {
      applyMobilePart(i,p,{skipFocus:true});
      if (serial && batteries.has(pn)) fillRowSerial(i,serial);
      markScanOriginRow(i);
      rememberLatestScannedSaleRow(i);
      pendingUnitSerialRow = rowNeedsUnitSerial(i) ? i : null;
    } finally { updating = false; }
    updateSummary();
    revealScannedResult(i);
    return true;
  }
  function markManual(i) {
    const s = byId('price-' + i)?._set;
    if (s && !updating && !loading) {
      if (s.included) return;
      if (s.grouped || s.special) {
        s.override = true;
        s.choices = Array(Number(byId('qty-' + i).value) || 1).fill('yes');
        delete s.output;
        return;
      }
      s.manual = true;
      delete s.virtual;
      delete s.output;
      const desc = byId('desc-' + i);
      if (desc.textContent === s.label) desc.textContent = s.desc;
    }
  }
  function write(row, amount, label, included = false, pairBase = null) {
    const {i,el,s,qty} = row;
    const input = el.querySelector('.price-edit');
    if (!input) return;
    const desc = byId('desc-' + i);
    if (desc.textContent.trim() !== s.label?.trim() && desc.textContent.trim() !== s.desc.trim()) {
      s.desc = desc.textContent.trim().replace(/^↳\s*/, '').replace(/ · (Set|AL 101 special)$/, '');
    }
    s.included = included;
    s.label = included ? ' ↳ ' + (label || s.desc) : label ? s.desc + ' · ' + label : s.desc;
    input.readOnly = included;
    byId('sub-' + i).readOnly = included;
    if (desc.textContent !== s.label) desc.textContent = s.label;
    const tr = el.closest('tr');
    tr.classList.toggle('set-child', included);
    if (s.override) { updateSubtotal(i); return; }
    const base = pairBase ?? Number(s.price);
    const each = amount == null ? base : amount / 100 / qty;
    const off = (pairBase != null || !included && !label) && amount != null && each < base ? (cents(base) - cents(each)) / 100 : 0;
    const orig = amount == null ? s.original : off ? base : undefined;
    const discount = amount == null ? s.discount : off || undefined;
    if (orig == null) delete el.dataset.originalEa; else el.dataset.originalEa = orig;
    if (discount == null) delete el.dataset.discountPerUnit; else el.dataset.discountPerUnit = discount;
    el.dataset.price = each;
    s.output = each;
    input.value = fmt(each);
    if (tr.dataset.pkgUnits) tr.dataset.pkgPrice = String(each);
    renderLineDiscount(i);
    renderMobileDiscountState(i);
    updateSubtotal(i);
    updateMarginForLine(i);
    const mobile = byId('mdesc-' + i);
    if (mobile) mobile.textContent = s.label;
    if (byId('msub-' + i)) byId('msub-' + i).textContent = fmt(each * qty);
  }
  // A deliberate split applies only while the same matching parts remain.
  function matchingParts(lines, r) {
    return lines.filter(({s}) => !s.virtual && !s.manual && !s.special &&
      (s.pn === r.battery || (!r.exactBattery && ap.has(r.battery) && ap.has(s.pn)) ||
       s.pn === r.charger || s.pn === r.attachment ||
       (!r.exactBattery && shop.has(r.tool) && (bundleBatteries.has(s.pn) || s.pn === specialCharger))))
      .map(({s,qty}) => s.id + '/' + qty).join(',');
  }
  const assigned = new Map();
  function answer(id, yes) {
    if (_nextTransactionBusy || _embeddedEdit || _printPreparationPromise || _directPrintInFlight) return;
    const lines = rows();
    for (const {s,qty} of lines) {
      for (let n=0; n<qty; n++) if (s.id + '/' + n === id) {
        const group = assigned.get(id);
        // Change can split a complete set. A placeholder never counts as a part.
        const complete = group && group.batteries.length === group.recipe.count &&
          group.charger && (!group.recipe.attachment || group.attachment);
        s.choices[n] = yes ? 'yes' : complete ?
          {separate:matchingParts(lines,group.recipe)} : 'no';
        if (!yes) delete s.override;
        updateSummary();
        return;
      }
    }
  }
  function refresh() {
    if (updating || loading) return;
    const hasLines = !!tbody.querySelector('[data-set-line]');
    if (!active && !tracking && !hasLines) return;
    tracking = hasLines;
    updating = true;
    try { reconcile(); } finally { updating = false; }
    window.MPESetRecovery?.sync(tracking);
  }
  function reconcile() {
    const lines = rows(), units = [], index = new Map(), candidates = [];
    const placeholders = [], specials = [];
    // A typed battery special can use an earlier loose battery. Transfer
    // its actual serial before removing the redundant line.
    for (const target of lines) {
      if (!target.s.special || target.s.checked) continue;
      target.s.checked = true;
      if (target.sn.some(Boolean) || target.qty !== 1) continue;
      const source = lines.find(x => x.s.pn === specialBattery && !x.s.special &&
        !x.s.manual && !x.s.virtual && !x.s.included && x.s.sequence < target.s.sequence);
      if (!source) continue;
      const serial = source.sn[source.qty - 1];
      if (serial) fillRowSerial(target.i,serial);
      if (source.el.closest('tr').dataset.scanOrigin) markScanOriginRow(target.i);
      if (source.qty === 1) clearMobileRow(source.i);
      else setRowQuantity(source.i,source.qty - 1);
      return reconcile();
    }
    for (const row of lines) {
      const {s,qty,sn} = row;
      if (s.virtual && (sn.some(Boolean) || qty !== 1)) delete s.virtual;
      if (s.virtual) { placeholders.push(row); continue; }
      if (s.manual || !Number.isInteger(qty) || qty < 1 || qty > 999) {
        if (!s.manual && s.output != null) write(row,null,'');
        continue;
      }
      if (s.special) { specials.push(row); continue; }
      let recipe = tools.get(s.pn);
      if (recipe && !valid(recipe)) recipe = shop.get(s.pn) || recipe;
      if (recipe && !valid(recipe)) {
        if (s.output != null) write(row,null,'');
        continue;
      }
      if (s.choices.length > qty) s.choices.length = qty;
      for (let n=0;n<qty;n++) {
        const id = s.id + '/' + n;
        if (s.choices[n]?.separate && s.choices[n].separate !== matchingParts(lines,recipe)) s.choices[n] = 'no';
        const choice = s.choices[n]?.separate ? 'separate' : s.choices[n] || '';
        const unit = {id,pn:s.pn,price:cents(s.price),choice,previousBatteries:s.previous?.[n]};
        units.push(unit);
        index.set(id,{row,n});
        if (recipe) candidates.push({unit,recipe,serial:sn[n] || ''});
      }
    }
    assigned.clear();
    const wasActive = active;
    active = candidates.length > 0 || specials.length > 0;
    if (!active) {
      for (const row of placeholders) clearMobileRow(row.i);
      if (wasActive || lines.some(r => r.s.output != null)) {
        for (const row of lines) if (!row.s.virtual && !row.s.manual && row.s.output != null) {
          write(row,null,'');
          delete row.s.output;
        }
        refreshBulkPricing();
        schedulePackageRefresh();
      }
      questions = [];
      window.MPESetPicker?.render({items:[], scanCount:0, lastScan:'', onChoice:answer});
      return;
    }
    const otherTools = Math.max(0, qualifyingBatteryToolCount() - candidates.length);
    const reserved = new Map();
    const protectedChargers = specials.length && candidates.length
      ? new Set(solve({units,price,bulk,otherTools}).groups.map(g => g.charger)) : new Set();
    for (const row of specials) {
      const chargers = units.filter(u => u.pn === specialCharger && !reserved.has(u.id) && !protectedChargers.has(u.id)).slice(0,row.qty);
      for (const u of chargers) reserved.set(u.id,row);
    }
    const plan = solve({units:units.filter(u => !reserved.has(u.id)),price,bulk,otherTools});
    // Split only a line that would otherwise mix included and paid units, or
    // put serials belonging to two different sets under one heading.
    const allocation = new Map();
    for (const [id,row] of reserved) allocation.set(id,row.s.id);
    for (const group of plan.groups) {
      allocation.set(group.tool,group.tool);
      for (const id of [...group.batteries,group.charger,group.attachment]) if (id) allocation.set(id,group.tool);
      // The first battery carries the charger savings. Keep the second serial
      // on its own line even when both batteries came from one quantity box.
      if (group.recipe.shop && group.batteries.length > 1)
        allocation.set(group.batteries[1],group.batteries[1]);
    }
    let split = false;
    for (const row of lines) {
      const {s,qty,sn,i} = row;
      if (qty <= 1 || !Number.isInteger(qty) || qty > 999 || s.special || s.manual || s.virtual) continue;
      const kinds = new Set(Array.from({length:qty},(_,n) => allocation.get(s.id + '/' + n)));
      if (kinds.size < 2) continue;
      const p = part(s.pn);
      if (!p) continue;
      const scanned = row.el.closest('tr').dataset.scanOrigin;
      const after = nextRowIndex(i);
      byId('qty-' + i).value = 1;
      updateSubtotal(i);
      updateSNFields(i);
      for (let n = 1; n < qty; n++) {
        const j = firstOpenScanRow();
        ensureScannerMobileRow(j);
        applyMobilePart(j,p,{skipFocus:true});
        const copy = byId('price-' + j);
        copy._set.choices = [s.choices[n] || ''];
        if (scanned) copy.closest('tr').dataset.scanOrigin = scanned;
        if (sn[n]) fillRowSerial(j,sn[n]);
        addEmptyRowAfterScan(j);
        if (after != null && j !== after) moveRow(j,after);
      }
      s.choices = s.choices.slice(0,1);
      split = true;
    }
    if (split) return reconcile();
    const previews = new Map();
    function expect(pn, owner) {
      const at = placeholders.findIndex(x => x.s.pn === pn && x.s.virtual === owner);
      if (at >= 0) return placeholders.splice(at,1)[0];
      const i = firstOpenScanRow();
      ensureScannerMobileRow(i);
      applyMobilePart(i,part(pn),{skipFocus:true});
      addEmptyRowAfterScan(i);
      const el = byId('price-' + i);
      el._set.virtual = owner;
      return {i,el,s:el._set,qty:1,sn:[]};
    }
    // Canonical row order drives the register, History, and both print layouts.
    // A scan number stays attached to its input when moved with its serial row.
    const children = new Map();
    function include(parent,row,amount=0,label='',pairBase=null) {
      if (!children.has(parent)) children.set(parent,new Set());
      children.get(parent).add(row.i);
      write(row,amount,label,true,pairBase);
    }
    for (const row of specials) {
      write(row,price(specialPN) * row.qty,'AL 101 special');
      const paid = [...reserved].filter(([,v]) => v === row);
      for (const [id] of paid) include(row.i,index.get(id).row);
      for (let n=paid.length;n<row.qty;n++) include(row.i,expect(specialCharger,row.s.id));
    }
    for (const group of plan.groups) {
      const r = group.recipe, {row:parent,n:slot} = index.get(group.tool);
      assigned.set(group.tool,group);
      parent.s.previous ||= [];
      parent.s.previous[slot] = group.batteries.map(id => index.get(id).row.s.pn);
      if (r.shop) {
        const cell = group.batteries.length ? index.get(group.batteries[0]).row : expect(r.battery,group.tool);
        const charger = group.charger ? index.get(group.charger).row : expect(r.charger,group.tool);
        const regular = cents(cell.s.price) + cents(charger.s.price);
        const charge = plan.prices[group.tool] - cents(parent.s.price);
        const model = cell.s.desc.replace(/ battery$/i,'');
        const second = r.count === 2 && (group.batteries[1] ? index.get(group.batteries[1]).row : expect(r.battery,group.tool));
        const extra = second ? Math.min(cents(second.s.price), Math.floor(charge / 2)) : 0;
        include(parent.i,cell,charge - extra,model + ' + AL 101 bundle',regular/100);
        include(parent.i,charger,0,'AL 101 charger included');
        if (second) include(parent.i,second,extra,r.batteryName + ' second battery',Number(second.s.price));
        continue;
      }
      for (const id of group.batteries) include(parent.i,index.get(id).row);
      for (let n=group.batteries.length;n<r.count;n++) include(parent.i,expect(r.battery,group.tool));
      include(parent.i,group.charger ? index.get(group.charger).row : expect(r.charger,group.tool));
      if (r.attachment) include(parent.i,group.attachment ? index.get(group.attachment).row : expect(r.attachment,group.tool));
    }
    for (const row of placeholders) clearMobileRow(row.i);
    for (const [parent,list] of children) {
      let previous = parent;
      for (const child of list) {
        const next = nextRowIndex(previous);
        if (next !== child) moveRow(child,next);
        previous = child;
      }
    }
    const sums = new Map();
    for (const u of units) {
      const {row} = index.get(u.id);
      if (allocation.has(u.id) && !assigned.has(u.id)) continue;
      sums.set(row,(sums.get(row) || 0) + plan.prices[u.id]);
    }
    for (const [row,total] of sums) {
      row.s.grouped = children.has(row.i);
      const bundle = assigned.get(row.s.id + '/0')?.recipe.shop;
      write(row,bundle ? null : total,row.s.grouped ? 'Set' : '');
    }
    const resolved = new Set(plan.resolved || []);
    // Shop-only offers need no decision until the matching components arrive.
    questions = candidates.filter(({unit,recipe}) => !recipe.shop || assigned.has(unit.id) || unit.choice === 'separate').map(({unit:u,recipe:r,serial}) => {
      const group = assigned.get(u.id);
      const missing = group && _docType !== 'quote' &&
        (group.batteries.length < r.count || group.batteries.some(id => {
          const {row,n} = index.get(id);
          return !row.sn[n];
        }));
      const battery = !r.exactBattery && ap.has(r.battery) ? 'AP 300 S or AP 30.1' : r.batteryName;
      if (r.exactBattery) previews.set(u.pn,(u.price + r.bundleCents)/100);
      else if (!previews.has(u.pn)) {
        const preview = solve({units:[{...u, choice:'yes'}], price, bulk});
        previews.set(u.pn,preview.total/100);
      }
      return {id:u.id,name:r.name,serial,confirmation:group && !missing && _docType !== 'quote' ?
        (r.count === 1 ? 'Battery scanned' : 'Batteries scanned') : '',
        unitPrice:u.price/100,setPrice:group?.recipe.shop ? (u.price + group.recipe.bundleCents)/100 : previews.get(u.pn),
        status:group ? 'set' : u.choice === 'no' || u.choice === 'separate' || resolved.has(u.id) ? 'unit' : 'pending',
        missing:missing ? 'Scan ' + battery + ' battery' : ''};
    });
    const last = byId('price-' + latestScannedSaleRow)?._set?.desc ||
      byId('desc-' + latestScannedSaleRow)?.textContent || '';
    const scanCount = rowOrder().reduce((sum,i) => sum + (rowIsEmpty(i) || byId('price-' + i)?._set?.virtual ? 0 : Number(byId('qty-' + i).value)||1),0);
    const review = lines.some(x => x.s.held?.length) ? serialReview() : null;
    window.MPESetPicker?.render({items:questions,scanCount,lastScan:last,onChoice:answer,review});
  }
  function blocked() {
    if (!active || _embeddedEdit || _docType === 'internal') return false;
    const pending = questions.some(q => q.status === 'pending') || rows().some(x => x.s.held?.length);
    if (pending) window.MPESetPicker?.showPending();
    return pending;
  }
  return {bind,reset,restore,snapshot,refresh,markManual,blocked,direct,charger,claim,serialRecipe,unsold,holdSerial,
    get tracking(){return tracking;}, eligible:pn => tools.has(pn) || !!kitFor(pn) || component(pn),
    get active(){return active;}, get questions(){return questions;},
    set loading(value){loading = value;},
    hasTool:pn => tools.has(pn), isComponent:component, isBattery:pn => batteries.has(pn)};
})();
