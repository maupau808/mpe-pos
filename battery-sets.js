// STIHL set contents only. The POS catalog and its active Sale Items supply all prices.
(function () {
  'use strict';

  const AP300 = '48504006571', AP300S = '48504006586', AP301 = '48504006591', AP200S = '48504006566';
  const AK10 = '45204006516', AK20 = '45204006536', AK30S = '45204006546', AS2 = 'EA024006501';
  const AL101 = '48504302522', AL301 = 'EA094305502', AL1 = 'EA174302502', AL52 = 'EA114305702';
  const FS_KM = '41802000471';
  const names = {
    [FS_KM]:'FS-KM',
    [AP300]: 'AP 300', [AP300S]: 'AP 300 S', [AP301]: 'AP 30.1', [AP200S]: 'AP 200 S',
    [AK10]: 'AK 10', [AK20]: 'AK 20', [AK30S]: 'AK 30 S', [AS2]: 'AS 2',
    [AL101]: 'AL 101', [AL301]: 'AL 301', [AL1]: 'AL 1', [AL52]: 'AL 5-2'
  };

  // Exact Master numbers from the MPE price list, hangtag SET_ITEMS and 2026
  // STIHL dealer manual. MPE sells the KMA 80 R set only with the FS-KM.
  const recipes = [
    ['FA010115726', 'FA010125704US', 'FSA 140 R', AP301, AL101],
    ['LA012000097US', 'LA010126405', 'HTA 160', AP301, AL101],
    ['LA012000097', 'LA010126405', 'HTA 160', AP301, AL101],
    ['BA110115921', 'BA110115951', 'BRA 280', AP300S, AL301, 2],
    ['BA110115901', 'BA110115931', 'BRA 200', AP300S, AL301],
    ['BA090115901', 'BA090115910', 'BGA 160', AP300S, AL301],
    ['BA020115901', 'BA022110000', 'BGA 86', AP300S, AL301],
    ['WA420111430', 'WA422110000', 'RMA 453 PV', AP300S, AL301],
    ['RA010117613', 'RA010117633', 'REA 100 PLUS', AP300S, AL301],
    ['FA082000006', 'FA080115772', 'FSA 120 R', AP200S, AL301],
    ['FA082000003', 'FA080115761', 'FSA 120', AP200S, AL301],
    ['HA020113501', 'HA022110000', 'HSA 140 R', AP200S, AL301],
    ['HA020113511', 'HA022110001', 'HSA 140 T', AP200S, AL301],
    ['HA020113531', 'HA022110003', 'HSA 150 T 30"', AP200S, AL301],
    ['HA020113537', 'HA022110004', 'HSA 150 T 40"', AP200S, AL301],
    ['45210113561', '45210113571', 'HSA 50', AK10, AL101],
    ['BA050115901', 'BA050115919', 'BGA 50', AK20, AL101],
    ['45220115761', '45220115773', 'FSA 57', AK20, AL101],
    ['FA040115701', 'FA040115741', 'FSA 60 R', AK20, AL101],
    ['FA070115701', 'FA070115711', 'FSA 70 R', AK20, AL101],
    ['FA080115721', 'FA080115731', 'FSA 80 R', AK20, AL101],
    ['FA080115701', 'FA080115711', 'FSA 80', AK20, AL101],
    ['HA010112901', 'HA012000037', 'HLA 56', AK20, AL101],
    ['LA020116401', 'LA022000018', 'HTA 50', AK20, AL101],
    ['MA040115861', 'MA040115867', 'MSA 60 C-B', AK20, AL101],
    ['SA040117303', 'SA042110000', 'SEA 60', AK20, AL101],
    ['FA080116801', 'FA080116811', 'KMA 80 R', AK30S, AL101, 1, FS_KM],
    ['MA040115845', 'MA040115835', 'MSA 80 C-B', AK30S, AL101],
    ['WA310111400', 'WA312110000', 'RMA 348', AK30S, AL101],
    ['WA310111420US', 'WA312110001', 'RMA 348 V', AK30S, AL101],
    ['WA410111450', 'WA412110000', 'RMA 448 V', AK30S, AL101],
    ['GA010116906', 'GA010116911', 'GTA 26', AS2, AL1],
    ['GA040116901', 'GA040116911', 'GTA 40', AS2, AL52, 2],
    ['HA030113501', 'HA030113507', 'HSA 26', AS2, AL1],
    ['HA080113502', 'HA080113509', 'HSA 30', AS2, AL1],
    ['HA080113522', 'HA080113529', 'HSA 40', AS2, AL1, 2],
    ['BA080115902', 'BA080115912', 'BGA 30', AS2, AL1, 2],
    ['FA100115701', 'FA100115711', 'FSA 30', AS2, AL1],
    ['RA020117601', 'RA020117611', 'RCA 20', AS2, AL1, 2],
    ['SA060118201', 'SA060118211', 'KOA 20', AS2, AL1]
  ].map(([tool, set, name, battery, charger, count = 1, attachment]) => ({
    tool, set, name, battery, count, charger, attachment, attachmentName:names[attachment], batteryName: names[battery], chargerName: names[charger]
  }));
  // AP system motors from the shop runtime chart and Master. Do not match
  // accessories, AK/AS tools or factory cartons by a partial model name.
  const apModels = {
    'BGA 100': ['48660115901'],
    'BGA 160': ['BA090115901'],
    'BGA 200': ['BA010115901'],
    'BGA 250': ['BA060115901'],
    'BGA 86': ['BA020115901'],
    'BRA 200': ['BA110115901'],
    'BRA 280': ['BA110115921'],
    'BRA 500': ['BA070115901'],
    'BRA 600': ['BA070115911'],
    'BTA 140': ['UA010119202', 'UA010119202US'],
    'FCA 135': ['FA020117802'],
    'FCA 140': ['FA020117800', 'FA020117810US'],
    'FSA 110 R': ['FA070115721'],
    'FSA 120': ['FA082000003'],
    'FSA 120 R': ['FA082000006'],
    'FSA 135': ['FA012000006'],
    'FSA 135 R': ['FA012000011'],
    'FSA 140': ['FA010115706US'],
    'FSA 140 R': ['FA010115726'],
    'FSA 200': ['FA032000004'],
    'FSA 200 R': ['FA032000008'],
    'FSA 400': ['FA092000010'],
    'FSA 400 K': ['FA092000011'],
    'FSA 86 R': ['FA050115701'],
    'HLA 135': ['HA042000002'],
    'HLA 135 K': ['HA042000007', 'HA042000008'],
    'HLA 140 K': ['HA042000053', 'HA042000053US'],
    'HLA 140': ['HA042000051', 'HA042000051US'],
    'HLA 150': ['HA042000055US'],
    'HLA 66': ['48590112911'],
    'HLA 86': ['48590112931'],
    'HSA 100': ['HA070113531'],
    'HSA 130 R': ['48690113562'],
    'HSA 130 T': ['48690113568'],
    'HSA 140 R': ['HA020113501'],
    'HSA 140 T': ['HA020113511'],
    'HSA 150 R': ['HA020113521'],
    'HSA 150 T': ['HA020113531', 'HA020113537'],
    'HTA 135': ['LA012000001'],
    'HTA 150': ['LA012000024'],
    'HTA 160': ['LA012000018', 'LA012000097US', 'LA012000097'],
    'HTA 66': ['LA030116411'],
    'HTA 86': ['LA030116431'],
    'KGA 770': ['48600114707'],
    'KMA 120 R': ['FA080116821'],
    'KMA 135 R': ['FA020116801'],
    'KMA 200 R': ['FA030116801'],
    'MSA 160 C-B': ['MA032000002', 'MA032000044'],
    'MSA 161 T': ['12522000048'],
    'MSA 190 T': ['MA052000017', 'MA052000018'],
    'MSA 200 C-B': ['MA032000008', 'MA032000007', 'MA032000043'],
    'MSA 220 C-B': ['MA032000015', 'MA032000014', 'MA032000016'],
    'MSA 220 TC-O': ['MA012000056', 'MA012000033', 'MA012000034', 'MA012000057', 'MA012000014', 'MA012000035', 'MA012000058', 'MA012000016', 'MA012000036'],
    'MSA 260 C-O': ['MA060115801US', 'MA062000001', 'MA062000027', 'MA062000028', 'MA062000024', 'MA062000025', 'MA062000026'],
    'MSA 300 C-O': ['MA022000058', 'MA022000059', 'MA022000060', 'MA022110000'],
    'REA 100 PLUS': ['RA010117613'],
    'RMA 453 PV': ['WA420111430'],
    'RMA 510': ['63720111400', '63722000025', '63722000047'],
    'RMA 510 V': ['63720111410', '63722000048'],
    'RMA 7 RV': ['WA720111403'],
    'RMA 756 V': ['WA710111403'],
    'RMA 765 V': ['63920111415', '63922000022'],
    'SEA 100': ['SA040117313'],
    'SGA 85': ['48540117008'],
    'SHA 140': ['SA070117101'],
    'TSA 230': ['48640116601', '48640116621'],
    'TSA 300': ['TA020116601'],
    'TSA 350': ['TA030116601US'],
    'TSA 500': ['TA010116601US'],
  };
  // Only these two blowers require two exact AP 300 S batteries.
  const dual = new Set(['BRA 500', 'BRA 600']);
  const shop = new Map();
  for (const [name, numbers] of Object.entries(apModels)) for (const tool of numbers) {
    const set = numbers.find(n => n + 'US' === tool) || tool;
    const exactBattery = dual.has(name);
    shop.set(tool, {tool, name, set, shop:true, battery:AP300S, batteryName:names[AP300S],
      charger:AL101, chargerName:names[AL101], exactBattery,
      count:exactBattery ? 2 : 1, bundleCents:exactBattery ? 40000 : 22500});
  }
  // A factory recipe is always the default for an explicit Set choice.
  const byTool = new Map(shop);
  for (const r of recipes) byTool.set(r.tool,r);
  const toolRecipes = [...byTool.values()];
  const parts = Object.keys(names);
  const interchangeable = pn => pn === AP300S || pn === AP301;
  const family = pn => pn === AP301 ? AP300S : pn;
  const zeros = () => Object.fromEntries(parts.map(pn => [pn, 0]));
  const valid = n => Number.isSafeInteger(n) && n >= 0;
  const sum = values => values.reduce((a, b) => a + b, 0);

  // All amounts are cents. Keep IDs opaque: a recipe describes the nominal
  // contents, while the battery IDs always identify the actual scanned models.
  function solve({units, price, bulk, otherTools = 0}) {
    const inventory = Object.fromEntries(parts.map(pn => [pn, []]));
    const free = zeros(), tools = [], resolved = [];
    let toolCount = otherTools;
    for (const u of units) {
      if (inventory[u.pn]) {
        inventory[u.pn].push(u);
        free[family(u.pn)]++;
      }
      const r = byTool.get(u.pn);
      if (!r) continue;
      toolCount++;
      if (u.choice === 'separate') continue;
      const variants = [];
      const factory = r.shop ? null : price(r.set);
      if (valid(factory)) variants.push({u, r, setPrice:factory});
      const deal = shop.get(u.pn);
      if (deal && (!variants.length || u.choice !== 'yes')) {
        // The same AL 101 factory contents retain their catalog price.
        if (!variants.length || r.charger !== AL101)
          variants.push({u, r:deal, setPrice:u.price + deal.bundleCents});
        if (!deal.exactBattery && u.choice !== 'yes') variants.push({u, r:{...deal,battery:AP300,batteryName:names[AP300]}, setPrice:u.price + deal.bundleCents});
      }
      // A shop-only dual offer needs both actual cells, even after Change
      // or recovery of a previously selected set. Never invent missing stock.
      if (r.exactBattery && u.choice === 'yes') variants[0].u = {...u, choice:''};
      if (variants.length) tools.push({...variants[0], variants});
    }

    // Reserve manual choices before considering automatic matches. Virtual
    // units fill only shortages and are never reported as physical scans.
    const scanned = Object.fromEntries(parts.map(pn => [pn, inventory[pn].length]));
    const manual = tools.filter(t => t.u.choice === 'yes');
    const automatic = tools.filter(t => t.u.choice !== 'yes');
    const complete = r => (!r.exactBattery || scanned[r.battery] >= r.count) &&
      free[family(r.battery)] >= r.count && free[r.charger] > 0 && (!r.attachment || free[r.attachment] > 0);
    const available = t => t.variants.some(v => complete(v.r));
    for (const t of tools) if (t.u.choice === 'yes' || available(t)) resolved.push(t.u.id);
    function reserve(pn) {
      if (free[family(pn)] > 0) free[family(pn)]--;
      else {
        const p = price(pn);
        inventory[pn].push({pn, price: valid(p) ? p : Infinity});
      }
    }
    for (const {r} of manual) {
      if (r.attachment) reserve(r.attachment);
      for (let i = 0; i < r.count; i++) reserve(r.battery);
      reserve(r.charger);
    }
    for (const list of Object.values(inventory)) list.sort((a, b) => b.price - a.price);

    // Dynamic programming over quantities, never permutations of physical
    // serials. Equal remaining inventories have exactly the same future costs.
    // delta is the cost of replacing bare tools, with loose items settled last.
    function batteryOptions({u, r}) {
      const options = [Array(r.count).fill(r.battery)];
      if (!r.exactBattery && interchangeable(r.battery)) {
        const alternate = r.battery === AP300S ? AP301 : AP300S;
        options.push(Array(r.count).fill(alternate));
        if (r.count === 2) options.push([r.battery, alternate]);
      }
      // Preserve an explicit assignment only at equal cart totals. Match
      // previous models as a multiset, including a partially scanned pair.
      return options.map(batteries => {
        const prior = u.choice === 'yes' ? (u.previousBatteries || []).slice() : [];
        let kept = 0;
        for (const pn of batteries) {
          const i = prior.indexOf(pn);
          if (i >= 0 && scanned[pn]) { kept++; prior.splice(i, 1); }
        }
        return {batteries, kept};
      }).sort((a, b) => b.kept - a.kept);
    }
    const bulkTotals = new Map();
    const start = {used: zeros(), delta: 0, kept: 0, mixed: 0, swaps: 0, groups: []};
    let states = new Map([['', start]]);
    function better(a, b) {
      if (!b || a.delta !== b.delta) return !b || a.delta < b.delta;
      if (a.kept !== b.kept) return a.kept > b.kept;
      if (a.mixed !== b.mixed) return a.mixed < b.mixed;
      if (a.groups.length !== b.groups.length) return a.groups.length > b.groups.length;
      return a.swaps < b.swaps;
    }
    const order = (a, b) => Number(interchangeable(a.r.battery)) - Number(interchangeable(b.r.battery)) ||
      family(a.r.battery).localeCompare(family(b.r.battery)) ||
      a.r.tool.localeCompare(b.r.tool) ||
      Number(a.u.choice === 'no') - Number(b.u.choice === 'no');
    const pending = [...automatic.filter(available).sort(order), ...manual.sort(order)];
    const last = new Map();
    for (const t of pending) {
      for (const {r} of t.variants) for (const pn of [r.battery, r.charger, r.attachment].filter(Boolean)) {
        if (!interchangeable(pn) && pn !== AL301) last.set(pn, t);
      }
    }
    for (const t of pending) {
      // All variants branch from the same state, so a tool can only be used once.
      const next = new Map(states);
      for (const variant of t.variants) {
        const {u, r, setPrice} = variant;
        const options = batteryOptions(variant);
        const capacity = pn => u.choice === 'yes' ? inventory[pn].length : scanned[pn];
        for (const s of states.values()) {
          const used = s.used;
          if (u.choice !== 'yes') {
            const n = interchangeable(r.battery) ? used[AP300S] + used[AP301] : used[r.battery];
            if (n + r.count > free[family(r.battery)] || used[r.charger] >= free[r.charger] ||
                (r.attachment && used[r.attachment] >= free[r.attachment])) continue;
          }
          if (used[r.charger] >= capacity(r.charger)) continue;
          if (r.attachment && used[r.attachment] >= capacity(r.attachment)) continue;
          for (const {batteries, kept} of options) {
            const counts = {...used};
            counts[r.charger]++;
            if (r.attachment) counts[r.attachment]++;
            if (batteries.some(pn => ++counts[pn] > capacity(pn))) continue;
            const key = Object.values(counts).join(',');
            const candidate = {
              used: counts, delta: s.delta + setPrice - u.price,
              kept: s.kept + kept,
              mixed: s.mixed + Number(batteries[0] !== batteries[batteries.length - 1]),
              swaps: s.swaps + batteries.filter(pn => pn !== r.battery).length,
              groups: [...s.groups, {...variant, batteries}]
            };
            if (better(candidate, next.get(key))) next.set(key, candidate);
          }
        }
      }
      states = next;
      // Once a component has no further recipes, its remaining cost is
      // fixed. Merge equivalent plans now to keep unrelated kits independent.
      if ([...last.values()].includes(t)) {
        for (const [pn, end] of last) if (end === t) last.delete(pn);
        const open = [AP300S, AP301, AL301, ...last.keys()];
        const merged = new Map();
        for (const s of states.values()) {
          const key = [s.groups.length, ...open.map(pn => s.used[pn])].join(',');
          const settled = {...s, delta: s.delta + loose(s), original: s};
          if (better(settled, merged.get(key))) merged.set(key, settled);
        }
        states = new Map(Array.from(merged.values(), ({original}) =>
          [Object.values(original.used).join(','), original]));
      }
    }

    // Price only loose items. Each included charger and its tool leave the
    // allowance together. A cheaper live price always wins over a promotion.
    function loose(s, rates) {
      const apSet = s.used[AP300S] + s.used[AP301] > 0;
      const has300 = inventory[AP300S].length > s.used[AP300S];
      const allowance = has300 ? toolCount - s.groups.length : 0;
      let total = 0;
      for (const pn of parts) {
        const list = inventory[pn].slice(s.used[pn]);
        if (!list.length) continue;
        const amounts = list.map(({price}, i) => {
          if (apSet && interchangeable(pn)) return Math.min(price, 20000);
          if (pn === AL301 && i < allowance) return Math.min(price, 10000);
          return price;
        });
        let subtotal = sum(amounts);
        if (pn === AP300S && bulk) {
          const n = list.length;
          if (!bulkTotals.has(n)) bulkTotals.set(n, bulk(pn, n));
          const deal = bulkTotals.get(n);
          if (valid(deal) && deal < subtotal) {
            // Allocate the exact total without rounding a fraction of a cent
            // onto the receipt or raising a lower-priced individual unit.
            let remaining = deal;
            for (let i = n - 1; i >= 0; i--) {
              amounts[i] = Math.min(amounts[i], Math.floor(remaining / (i + 1)));
              remaining -= amounts[i];
            }
            subtotal = deal;
          }
        }
        if (rates) list.forEach((item, i) => rates.set(item, amounts[i]));
        total += subtotal;
      }
      return total;
    }
    let best;
    for (const s of states.values()) {
      const candidate = {...s, delta: s.delta + loose(s)};
      if (better(candidate, best)) best = candidate;
    }

    const rates = new Map(), groups = [], cursor = zeros();
    loose(best, rates);
    const prices = Object.fromEntries(units.map(u => [u.id, rates.get(u) ?? u.price]));
    function claim({u, r, batteries}, amount) {
      const take = pn => inventory[pn][cursor[pn]++];
      const cells = batteries.map(take), charger = take(r.charger);
      const extra = r.attachment && take(r.attachment);
      for (const item of [...cells, charger, extra].filter(Boolean)) {
        if (amount == null) prices[u.id] += rates.get(item);
        if (item.id != null) prices[item.id] = 0;
      }
      if (amount != null) prices[u.id] = amount;
      groups.push({tool: u.id, recipe: r, batteries: cells.filter(b => b.id != null).map(b => b.id),
        charger: charger.id ?? null, ...(extra ? {attachment:extra.id ?? null} : {})});
    }
    // Preserve early scans on explicit choices when an identical tool arrives.
    for (const t of best.groups.filter(t => t.u.choice === 'yes')) claim(t, t.setPrice);
    for (const t of best.groups.filter(t => t.u.choice !== 'yes')) claim(t, t.setPrice);
    // A manual Yes still owns its scans when the lower price was obtained by
    // buying the pieces separately. Fold those prices into one displayed row.
    const claimed = new Set(groups.map(g => g.tool));
    for (const t of manual) {
      if (claimed.has(t.u.id)) continue;
      const {batteries} = batteryOptions(t).find(option => {
        const used = {...cursor};
        return option.batteries.every(pn => ++used[pn] <= inventory[pn].length);
      });
      claim({...t, batteries}, null);
    }
    return {groups, prices, total: sum(Object.values(prices)), resolved};
  }

  const api = {recipes, toolRecipes, solve, shop};
  if (typeof window !== 'undefined') window.MPEBatterySets = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
