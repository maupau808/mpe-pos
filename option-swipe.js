/* Option + two-finger swipe across a row of tabs (Trevor, 2026-12-14): the one implementation, served at /option-swipe.js
   (Orders Archive suppliers) with a checked copy in POS/option-swipe.js (History sections, the sale's Receipt / Invoice /
   Quote), refreshed by Tools/sync_part_number.sh. A highlight follows the fingers (slowed, with a pull toward each tab) and slides between tabs (part-way
   mid-gesture); the moment the fingers lift it snaps to the nearest tab and that one opens through the page's own path
   (`land`), and the coast after is ignored; an up-down scroll does the same. The lift comes from the host as window events
   `mpe-scroll-began` / `mpe-scroll-lift` (a wheel carries no phase): MPE POS from its ScrollLift helper, the Desk from
   main.swift. A host that sends neither falls back to a short quiet gap. Fully reversed, it changes nothing. A swipe started with Option stays one after Option is let
   go (Trevor). Fingers left (deltaX > 0) move it right, the way pages swipe.

   attach({stops, current, land, look, onMove, onEnd}) -> wheel handler (pass it the wheels of same-site frames too)
     stops()          [{key, el}] in order, read when a gesture starts (elements may be hidden until onMove shows them)
     current()        the open key; a gesture starts only from a key in stops()
     land(key)        open it; may return a promise
     look(stop)       {color, bar}: the highlight's colour there; bar = an underline instead of a fill
     onMove(pos, g)   after each move (pos is fractional); onEnd(g) once the gesture is over, landed or not (g null: never began) */
window.MPEOptionSwipe = window.MPEOptionSwipe || (() => {
  // GAIN: the highlight moves 0.4 px per px of finger travel, so one tab takes about 2.5x its own distance (Trevor,
  // 2026-12-14: "too fast"; tune here). detent: it sticks near each tab and hurries between them (zero slope at every
  // tab), so it is easy to land exactly and is still seen part-way.
  // IDLE: the quiet gap that stands in for the lift where the host sends no phases. LOST: the net under a lift that never
  // came. COAST: momentum never pauses this long. EASE: the snap.
  const IDLE = 120, COAST = 250, LOST = 3000, EASE = 70, GAIN = 0.4;
  const detent = pos => { const i = Math.floor(pos), f = pos - i; return i + f - Math.sin(2 * Math.PI * f) / (2 * Math.PI); };
  // Where the highlight sits after `acc` px of travel from stop `start`, along cumulative centre-to-centre distances T.
  function posAt(T, start, acc) {
    const x = Math.max(T[0], Math.min(T[T.length - 1], T[start] + acc));
    let i = 0;
    while (i < T.length - 2 && x > T[i + 1]) i++;
    const span = T[i + 1] - T[i];
    return T.length < 2 ? 0 : i + (span > 0 ? (x - T[i]) / span : 0);
  }
  function attach({stops, current, land, look, onMove = () => {}, onEnd = () => {}}) {
    let g = null, timer = 0, landing = false;
    let phased = false, coasting = false, last = -Infinity; // coasting: lifted, so the wheels still coming are momentum
    addEventListener('mpe-scroll-began', () => { phased = true; settle(); coasting = false; });
    addEventListener('mpe-scroll-lift', () => { phased = true; coasting = true; last = performance.now(); settle(); });
    const rect = el => el.getBoundingClientRect();
    const center = r => [r.left + r.width / 2, r.top + r.height / 2];
    function paint(s, pos) {
      if (s.stops.some(t => !t.el.isConnected)) { const fresh = stops(); s.stops = s.stops.map(t => fresh.find(f => f.key === t.key) || t); } // the page redrew its tabs mid-swipe
      const i = Math.min(Math.floor(pos), s.stops.length - 1), f = pos - i, j = Math.min(i + 1, s.stops.length - 1);
      const a = rect(s.stops[i].el), b = rect(s.stops[j].el), mix = (p, q) => p + (q - p) * f;
      const ca = look(s.stops[i]).color, cb = look(s.stops[j]).color, {bar} = look(s.stops[i]);
      const color = ca === cb || !f ? ca : `color-mix(in srgb, ${ca} ${Math.round(100 - f * 100)}%, ${cb})`; // the colour blends on the way
      const left = mix(a.left, b.left), top = mix(a.top, b.top), w = mix(a.width, b.width), h = mix(a.height, b.height);
      Object.assign(s.box.style, bar
        ? {left: left + 'px', top: top + h - 3 + 'px', width: w + 'px', height: '3px', background: color, borderRadius: '0', boxShadow: 'none'}
        : {left: left + 'px', top: top + 'px', width: w + 'px', height: h + 'px', background: `color-mix(in srgb, ${color} 32%, transparent)`, boxShadow: `inset 0 0 0 2px ${color}`, borderRadius: '5px'});
    }
    function start(e) {
      // Nothing starts under an open dialog or pop-up: the first tab must be the thing on top at its own centre.
      const list = stops(), at = list.findIndex(s => s.key === current());
      const first = list[0] && center(rect(list[0].el)), top = first && document.elementFromPoint(first[0], first[1]);
      if (at < 0 || list.length < 2 || document.querySelector('dialog[open]') || !top || !list[0].el.contains(top)) { onEnd(null); return null; } // stops() may have hidden the selection: put it back
      const box = document.createElement('div');
      box.className = 'option-swipe-highlight';
      box.style.cssText = 'position:fixed;z-index:2147483000;pointer-events:none;transition:none';
      g = {stops: list, start: at, acc: 0, pos: at, box, T: null};
      onMove(at, g); // a caller may draw stops now (the More list)
      let t = 0;
      g.T = list.map((s, k) => { if (k) { const [x0, y0] = center(rect(list[k - 1].el)), [x1, y1] = center(rect(s.el)); t += Math.hypot(x1 - x0, y1 - y0) || 1; } return t; });
      document.body.appendChild(box);
      paint(g, at);
      return g;
    }
    function settle() {
      clearTimeout(timer); timer = 0;
      const s = g; if (!s) return; g = null; landing = true;
      const k = Math.round(s.pos);
      s.box.style.transition = `all ${EASE}ms ease-out`;
      s.pos = k; paint(s, k); onMove(k, s); // snap to the nearest tab
      const snapped = new Promise(done => setTimeout(done, EASE));
      (async () => { // the tab opens at once, under the snapping highlight
        try { if (s.stops[k].key !== s.stops[s.start].key) await land(s.stops[k].key); }
        finally { await snapped; s.box.remove(); landing = false; onEnd(s); }
      })();
    }
    return function wheel(e) {
      if (e.ctrlKey) return;
      const now = performance.now(), quiet = now - last >= COAST;
      last = now;
      if (coasting && !quiet) return;
      coasting = false;
      if (!g) {
        if (landing || !e.altKey || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
        if (!start(e)) return;
      } else if (Math.abs(e.deltaY) >= 4 && Math.abs(e.deltaY) > Math.abs(e.deltaX)) return settle(); // an up-down scroll ends it here
      g.acc = Math.max(g.T[0] - g.T[g.start], Math.min(g.T[g.T.length - 1] - g.T[g.start], g.acc + e.deltaX * GAIN)); // overshoot is not stored
      g.pos = posAt(g.T, g.start, g.acc);
      paint(g, detent(g.pos)); onMove(detent(g.pos), g);
      clearTimeout(timer); timer = setTimeout(settle, phased ? LOST : IDLE);
    };
  }
  return {attach, posAt, detent, GAIN};
})();
