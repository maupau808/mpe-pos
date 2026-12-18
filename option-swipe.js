/* Option + two-finger swipe across a row of tabs (Trevor, 2026-12-14): the one implementation, served at /option-swipe.js
   (Orders Archive suppliers) with a checked copy in POS/option-swipe.js (History sections, the sale's Receipt / Invoice /
   Quote), refreshed by Tools/sync_part_number.sh. A highlight follows the fingers one to one (a page width of travel per tab, exactly like the page swipe) and slides between tabs
   (part-way mid-gesture); at the lift the page swipe's rule picks the tab (past half way, or a flick the same way) and it glides there
   with the page swipe's easing and duration, that tab opening at once through the page's own path (`land`); the coast after is ignored; an up-down scroll does the same. The lift comes from the host as window events
   `mpe-scroll-began` / `mpe-scroll-lift` (a wheel carries no phase): MPE POS from its ScrollLift helper, the Desk from
   main.swift. A host that sends neither falls back to a short quiet gap. Fully reversed, it changes nothing. A swipe started with Option stays one after Option is let
   go (Trevor). Fingers left (deltaX > 0) move it right, the way pages swipe.

   attach({stops, current, land, look, onMove, onEnd}) -> wheel handler (pass it the wheels of same-site frames too)
     stops()          [{key, el}] in order, read when a gesture starts (elements may be hidden until onMove shows them)
     current()        the open key; a gesture starts only from a key in stops()
     land(key)        open it; may return a promise
     look(stop)       {color, bar}: the highlight's colour there; bar = an underline instead of a fill
     onMove(pos, g)   after each move (pos is fractional); onEnd(g) once the gesture is over, landed or not (g null: never began) */
// The physics are POSDesktop/src/tab-swipe.js's (Trevor, 2026-12-18: "make it feel exactly like the normal one"): this file is the
// one source of the numbers; tab-swipe.js requires its checked copy (POSDesktop/src/option-swipe.js, by Tools/sync_part_number.sh).
(() => {
  const root = typeof window !== 'undefined' ? window : globalThis;
  if (root.MPEOptionSwipe) return;
  // Tuning knobs, in wheel pixels (1:1 with the fingers) and milliseconds. Release, stretch and settle are the Desk's
  // (DashboardApp/DeskPager.swift); the early flick is POS's own, because Chromium reports the lift only after the coast.
  const SWIPE = Object.freeze({
    DEAD_ZONE: 6,           // sideways travel before the gesture is a swipe (the Desk's)
    VERTICAL_MIN: 3,        // up-down travel that, at least as big as sideways, makes the whole gesture a scroll (the Desk's)
    AXIS_RATIO: 1.5,        // sideways must beat up-down by this much to be a swipe (the Desk's)
    TURN: 0.5,              // a lift past this much of the page width switches (the Desk's)
    LIFT_FLICK: 0.3,        // px/ms at the lift: the same way switches, the other way springs back (the Desk's 300 pt/s)
    FLICK_SPEED: 1.6,       // px/ms over FLICK_WINDOW, past FLICK_TRAVEL: switches at once and the coast is swallowed
    FLICK_TRAVEL: 115,
    FLICK_WINDOW: 100,      // speed is measured over this much of the latest motion (the Desk's 0.10 s)
    BAND_K: 0.55,           // stretch past History or Parts: Apple's rubber band, d = W(1 - 1/(k|x|/W + 1)) (the Desk's)
    SETTLE_MIN: 100,        // settle time, ms: remaining pages / max(2.2, finger pages per second) (the Desk's)
    SETTLE_MAX: 320,
    SETTLE_PAGES_PER_S: 2.2,
    FRAME_MS: 8,            // settle frame interval (positions come from the clock, so a late frame never lags)
    TYPING_MS: 1000,        // a key pressed this recently blocks the swipe
    END_SETTLE_MS: 50,      // the end arrives ahead of the page's last deltas (seen in Electron 43): wait this long before deciding
    END_FALLBACK_MS: 3000,  // no end ever came: decide after this much quiet (safety net)
  });
  const easeOut = k => 1 - (1 - k) ** 3;
  // How long the pages (or the highlight) take to cover `distance` px of a `width` px page when the fingers left at `speed` px/ms.
  function settleMs(distance, width, speed) {
    const pagesPerS = (Math.abs(speed) * 1000) / width;
    const ms = Math.max(SWIPE.SETTLE_MIN, Math.min(SWIPE.SETTLE_MAX, (Math.abs(distance) / width / Math.max(SWIPE.SETTLE_PAGES_PER_S, pagesPerS)) * 1000));
    return pagesPerS >= 3 ? ms * 0.75 : ms;
  }
  // Sideways speed, px/ms, over the last FLICK_WINDOW of samples [{t, x}]; with `liftAt`, the window ends there: fingers that
  // rested before lifting have no speed left.
  function speed(samples, liftAt = null) {
    const s = liftAt === null ? samples : samples.filter(p => liftAt - p.t <= SWIPE.FLICK_WINDOW);
    if (s.length < 2) return 0;
    const first = s[0], last = s[s.length - 1];
    const ms = Math.max(last.t, liftAt ?? last.t) - first.t;
    return ms > 4 ? (last.x - first.x) / ms : 0;
  }
  // The stop a lift at fractional `pos` (tab units) lands on, with the fingers' lift speed `v` (+ = toward higher stops): a flick
  // goes the way it points (back the other way, toward where it began), slower, past half way switches (tab-swipe.js finish()).
  const pickStop = (pos, v) => (Math.abs(v) < SWIPE.LIFT_FLICK ? Math.round(pos) : v > 0 ? Math.ceil(pos - 1e-9) : Math.floor(pos + 1e-9));
  // IDLE: the quiet gap that stands in for the lift where the host sends no phases. LOST: the net under a lift that never
  // came. COAST: momentum never pauses this long.
  const IDLE = 120, COAST = 250, LOST = 3000;
  const width = () => Math.max(1, root.innerWidth || 1); // the page width: a tab of travel, as in tab-swipe.js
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
      g = {stops: list, start: at, x: 0, pos: at, box, samples: []};
      onMove(at, g); // a caller may draw stops now (the More list)
      document.body.appendChild(box);
      paint(g, at);
      return g;
    }
    function settle() {
      clearTimeout(timer); timer = 0;
      const s = g; if (!s) return; g = null; landing = true;
      const now = performance.now(), v = speed(s.samples, now); // fingers that rested before the lift (or the quiet gap standing in for it) have no speed left
      const k = Math.max(0, Math.min(s.stops.length - 1, pickStop(s.pos, v)));
      const from = s.pos, ms = settleMs((k - from) * width(), width(), v), began = now;
      const glided = new Promise(done => { // the highlight glides to the stop with the page swipe's easing and time
        const frame = () => {
          const f = Math.min(1, (performance.now() - began) / ms);
          s.pos = f >= 1 ? k : from + (k - from) * easeOut(f); paint(s, s.pos); onMove(s.pos, s);
          f >= 1 ? done() : setTimeout(frame, SWIPE.FRAME_MS);
        };
        if (from === k) done(); else frame();
      });
      (async () => { // the tab opens at once, under the gliding highlight
        try { if (s.stops[k].key !== s.stops[s.start].key) await land(s.stops[k].key); }
        finally { await glided; s.box.remove(); landing = false; onEnd(s); }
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
      const W = width(), t = performance.now();
      g.x += e.deltaX; g.samples.push({t, x: g.x}); // finger travel; overshoot is not stored below
      while (g.samples.length > 2 && t - g.samples[0].t > SWIPE.FLICK_WINDOW) g.samples.shift();
      g.pos = Math.max(0, Math.min(g.stops.length - 1, g.start + g.x / W));
      if (g.pos === 0 && g.x < 0 || g.pos === g.stops.length - 1 && g.x > 0) g.x = (g.pos - g.start) * W;
      paint(g, g.pos); onMove(g.pos, g);
      clearTimeout(timer); timer = setTimeout(settle, phased ? LOST : IDLE);
    };
  }
  const api = {attach, SWIPE, easeOut, settleMs, speed, pickStop};
  root.MPEOptionSwipe = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
