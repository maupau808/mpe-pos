/* The two-finger swipe engine (Trevor, 2026-12-18: "make it feel exactly like the normal one"): ONE implementation of the
   gesture, served at /option-swipe.js (Orders Archive suppliers) with checked copies in POS/option-swipe.js (History sections,
   the sale's Receipt / Invoice / Quote) and POSDesktop/src/option-swipe.js (POSDesktop/src/tab-swipe.js re-exports it for the
   page swipe), refreshed by Tools/sync_part_number.sh.

   TabSwipe is the engine: dead zone and axis test, early flick commit, one stop per gesture, rubber band at the ends, settle
   time and ease, decided at the lift. The app's main process drives it with pages as the target; Option + swipe drives the same
   code here with a highlight as the target (a page width of travel per tab). The lift comes from the host as the window event
   `mpe-scroll-lift` (POS Desktop sends main's Chromium gestureScrollEnd; the Desk sends it from main.swift). A host that sends
   none ends a gesture after END_FALLBACK_MS of quiet. Option starts it and may be let go. Fingers left (deltaX > 0) move it right.

   attach({stops, current, land, look, onMove, onEnd}) -> wheel handler (pass it the wheels of same-site frames too)
     stops()          [{key, el}] in order, read when a gesture starts (elements may be hidden until onMove shows them)
     current()        the open key; a gesture starts only from a key in stops()
     land(key)        open it (at the release); the highlight is the page swipe's glide meanwhile
     look(stop)       {color, bar}: the highlight's colour there; bar = an underline instead of a fill
     onMove(pos, a)   after each move (pos is fractional); onEnd(a) once the gesture is over, landed or not (a null: never began) */
(() => {
  const root = typeof window !== 'undefined' ? window : globalThis;
  // The numbers the page swipe has always had (the Desk's: DashboardApp/DeskPager.swift; the early flick is POS's own).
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

  // Called as methods of an object, the bare timer functions throw in a page (Illegal invocation).
  const PAGE_TIMERS = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) };
  class TabSwipe {
    // place(offset, peek): put the page in view `offset` px from its place (> 0 = moved right) and the neighbour on side
    // `peek` (-1 left, 1 right, 0 none) beside it; place(null) puts every page back. step(dir) switches tabs.
    constructor({ enabled = () => true, blocked = () => false, canStep, step, place = () => {}, width = () => 1024,
      edge = () => false, onEdge = () => {}, offEdge = () => {}, handOff = () => {}, onIdle = () => {}, now = () => performance.now(), timers = PAGE_TIMERS }) {
      Object.assign(this, { enabled, blocked, canStep, step, place, width, edge, onEdge, offEdge, handOff, onIdle, now, timers });
      this.edgeOpen = false; // onEdge was said and neither a hand-off nor offEdge has closed it
      this.handing = 0;    // landed on the picture past an end: waiting for the other app
      this.gesture = null;
      this.endTimer = null;
      this.drawn = 0;      // where the page in view sits now, px
      this.placed = false; // a page is out of its place or a neighbour is showing
      this.anim = null;
    }

    // dx/dy: wheel deltas (dx > 0 scrolls right: the pages move left, the right neighbour comes in); blocked: the page says
    // this spot may not swipe (a pop-up or dialog); typedAgo: ms since the last key on that page; scrolls: {-1, 1} whether
    // the spot under the fingers can still scroll that way itself.
    move({ dx = 0, dy = 0, blocked = false, typedAgo = Infinity, scrolls = null } = {}) {
      const g = this.begin();
      if (!g) return;
      this.armFallback();
      if (g.state !== 'tracking' && g.state !== 'sideways') return; // up-down, blocked, passed on or committed: ignored
      if (g.state === 'tracking' && (blocked || typedAgo < SWIPE.TYPING_MS || this.blocked())) { g.state = 'blocked'; return; }
      if (g.state === 'tracking' && !g.scrolls) g.scrolls = scrolls;
      g.x += dx;
      g.y += dy;
      const t = this.now();
      g.samples.push({ t, x: g.x });
      while (g.samples.length > 2 && t - g.samples[0].t > SWIPE.FLICK_WINDOW) g.samples.shift();
      if (g.state === 'tracking') {
        const ax = Math.abs(g.x);
        const ay = Math.abs(g.y);
        if (ay >= SWIPE.VERTICAL_MIN && ay >= ax) { g.state = 'vertical'; this.rest(); return; }
        const lean = Math.sign(g.x);
        if (ax < SWIPE.DEAD_ZONE || ax <= SWIPE.AXIS_RATIO * ay) {
          // Leaning sideways: show the neighbour just outside the window now, so it has drawn before it slides in.
          if (lean && ax > ay && this.reachable(lean)) this.draw(0);
          return;
        }
        if (g.scrolls?.[lean]) { g.state = 'passing'; this.rest(); return; } // the thing under the fingers scrolls that way
        g.state = 'sideways';
      }
      const dir = Math.sign(g.x);
      if (dir && Math.abs(g.x) >= SWIPE.FLICK_TRAVEL && dir * this.speed(g) >= SWIPE.FLICK_SPEED && this.reachable(dir)) {
        g.state = 'committed'; // the coast after a flick is swallowed until its end
        this.settle(dir, Math.abs(this.speed(g)));
        return;
      }
      this.draw(this.offsetFor(g.x));
    }

    // The scroll gesture ended (at lift, or after the coast). Slow swipes decide here.
    // The page's deltas can still be on their way: they join this gesture until it settles.
    end() {
      const g = this.begin();
      if (!g || g.settling) return;
      g.settling = true;
      g.endAt = this.now();
      this.timers.clearTimeout(this.endTimer);
      this.endTimer = this.timers.setTimeout(() => this.finish(), SWIPE.END_SETTLE_MS);
    }

    begin() {
      if (this.gesture || this.handing || !this.enabled()) return this.gesture;
      this.gesture = { state: 'tracking', x: 0, y: 0, samples: [] };
      if (this.anim) {
        // Fingers down while the pages are still settling: carry on from where they are drawn.
        this.stopSettle();
        Object.assign(this.gesture, { state: 'sideways', x: this.rawFor(this.drawn) });
        this.gesture.samples.push({ t: this.now(), x: this.gesture.x });
      }
      return this.gesture;
    }

    // Focus lost or the swipe was switched off: nothing changes; the pages go back.
    cancel() {
      if (this.handing) return; // the other app taking over takes the focus too
      const g = this.gesture;
      this.reset();
      if (g?.state === 'sideways' || (this.placed && !this.anim)) this.settle(0, 0);
    }

    // POS's window is coming back in (Mac): whatever was under way is dropped and the pages are at rest, now, unseen.
    stop() {
      this.handing = 0;
      this.stopSettle();
      this.reset();
      this.rest();
    }

    finish() {
      try { this.finishNow(); } finally { this.onIdle(); }
    }

    finishNow() {
      const g = this.gesture;
      this.reset();
      if (!g || g.state === 'committed') return;
      if (g.state !== 'sideways') { this.rest(); return; }
      const v = this.speed(g, g.endAt ?? this.now()); // no end came (the fallback): now is the lift
      const dir = Math.sign(g.x);
      let turn = false;
      if (dir && this.reachable(dir)) {
        if (Math.abs(v) >= SWIPE.LIFT_FLICK) turn = Math.sign(v) === dir; // a flick back the other way cancels
        else turn = Math.abs(g.x) > SWIPE.TURN * this.width();
      }
      this.settle(turn ? dir : 0, Math.abs(v));
    }

    // Settle on the neighbour `dir` (switching now), onto the picture past an end (then hand off), or back (0), from where
    // the pages are drawn.
    settle(dir, speed) {
      this.stopSettle();
      const width = this.width();
      let to = 0;
      if (dir && this.canStep(dir) && this.step(dir)) this.drawn += dir * width; // the new page is where the neighbour was
      else if (dir && this.edge(dir)) to = -dir * width; // the picture lands where the page was
      const from = this.drawn;
      if (from === to) { this.landed(to, dir); return; }
      const ms = settleMs(to - from, width, speed);
      const start = this.now();
      this.anim = { from, start, ms };
      const frame = () => {
        const k = Math.min(1, (this.now() - start) / ms);
        if (k >= 1) { this.anim = null; this.landed(to, dir); return; }
        this.draw(from + (to - from) * easeOut(k)); // ease-out
        this.anim.cancel = this.nextFrame(frame);
      };
      this.draw(from);
      this.anim.cancel = this.nextFrame(frame);
    }

    landed(to, dir) {
      if (!to) { this.rest(); return; }
      this.draw(to);
      this.handing = dir;
      this.handOff(dir);
    }

    // The other app answered (it is on screen; POS has hidden): put the pages back, unseen. No answer: spring back.
    handedOff(ok) {
      if (!this.handing) return;
      this.handing = 0;
      if (ok) { this.edgeOpen = false; this.rest(); }
      else this.settle(0, 0);
    }

    // A tab beyond, or the other app's page past an end.
    reachable(dir) {
      return this.canStep(dir) || this.edge(dir);
    }

    stopSettle() {
      if (!this.anim) return;
      this.anim.cancel?.();
      this.anim = null;
    }

    // Sideways speed, px/ms, over the last FLICK_WINDOW; with `liftAt`, the window ends there: fingers that rested before
    // lifting have no speed left.
    speed(g, liftAt = null) {
      return speed(g.samples, liftAt);
    }

    // Where the page in view sits for `x` of travel: one to one, at most one page; past History or Parts, the rubber band.
    offsetFor(x) {
      const width = this.width();
      const dir = Math.sign(x);
      if (!dir) return 0;
      if (this.reachable(dir)) return -dir * Math.min(width, Math.abs(x));
      return -dir * width * (1 - 1 / ((SWIPE.BAND_K * Math.abs(x)) / width + 1));
    }

    // The travel that draws `offset` (offsetFor backwards), for fingers that catch the pages mid-settle.
    rawFor(offset) {
      const width = this.width();
      const dir = -Math.sign(offset);
      if (!dir || this.reachable(dir)) return -offset;
      const a = Math.min(Math.abs(offset), width * 0.999);
      return dir * (width / SWIPE.BAND_K) * (1 / (1 - a / width) - 1);
    }

    draw(offset) {
      this.drawn = offset;
      this.placed = true;
      // The neighbour the pages are heading to (or, at rest, the one the fingers lean toward: g.x).
      const lean = offset ? -Math.sign(offset) : Math.sign(this.gesture?.x || 0);
      const peek = lean && this.reachable(lean) ? lean : 0;
      // Heading past an end that hands off: ask once per swipe for a fresh picture (the last one shows until it comes).
      if (peek && !this.canStep(peek) && this.gesture && this.gesture.edgeAsked !== peek) { this.gesture.edgeAsked = peek; this.edgeOpen = true; this.onEdge(peek); }
      this.place(offset, peek);
    }

    rest() {
      this.drawn = 0;
      if (this.edgeOpen) { this.edgeOpen = false; this.offEdge(); }
      if (this.placed) { this.placed = false; this.place(null, 0); }
      this.onIdle();
    }

    // Settle frames follow the display where there is one (a page: requestAnimationFrame); the app's main process has no
    // display clock and steps every FRAME_MS. Returns the cancel.
    nextFrame(fn) {
      if (typeof requestAnimationFrame === 'function' && this.timers === PAGE_TIMERS) { const id = requestAnimationFrame(fn); return () => cancelAnimationFrame(id); }
      const id = this.timers.setTimeout(fn, SWIPE.FRAME_MS);
      return () => this.timers.clearTimeout(id);
    }

    armFallback() {
      if (this.gesture.settling) return;
      this.timers.clearTimeout(this.endTimer);
      this.endTimer = this.timers.setTimeout(() => this.finish(), SWIPE.END_FALLBACK_MS);
    }

    reset() {
      this.timers.clearTimeout(this.endTimer);
      this.endTimer = null;
      this.gesture = null;
    }
  }

  const frameOf = (a, b, f) => a + (b - a) * f;
  function attach({stops, current, land, look, onMove = () => {}, onEnd = () => {}}) {
    let a = null, lastKey = -Infinity; // a: the gesture's own state while it lasts {stops, index, pos, box}
    const width = () => Math.max(1, root.innerWidth || 1); // a page width of travel per tab, as the page swipe
    const rect = el => el.getBoundingClientRect();
    const center = r => [r.left + r.width / 2, r.top + r.height / 2];
    addEventListener('keydown', () => { lastKey = performance.now(); }, true);
    function paint(pos) {
      if (a.stops.some(t => !t.el.isConnected)) { const fresh = stops(); a.stops = a.stops.map(t => fresh.find(f => f.key === t.key) || t); } // the page redrew its tabs mid-swipe
      const last = a.stops.length - 1, at = Math.max(0, Math.min(last, pos));
      const i = Math.min(Math.floor(at), last), f = at - i, j = Math.min(i + 1, last);
      const p = rect(a.stops[i].el), q = rect(a.stops[j].el);
      const ca = look(a.stops[i]).color, cb = look(a.stops[j]).color, {bar} = look(a.stops[i]);
      const color = ca === cb || !f ? ca : `color-mix(in srgb, ${ca} ${Math.round(100 - f * 100)}%, ${cb})`; // the colour blends on the way
      const left = frameOf(p.left, q.left, f), top = frameOf(p.top, q.top, f), w = frameOf(p.width, q.width, f), h = frameOf(p.height, q.height, f);
      Object.assign(a.box.style, bar
        ? {left: left + 'px', top: top + h - 3 + 'px', width: w + 'px', height: '3px', background: color, borderRadius: '0', boxShadow: 'none'}
        : {left: left + 'px', top: top + 'px', width: w + 'px', height: h + 'px', background: `color-mix(in srgb, ${color} 32%, transparent)`, boxShadow: `inset 0 0 0 2px ${color}`, borderRadius: '5px'});
    }
    function begin() {
      // Nothing starts under an open dialog or pop-up: the first tab must be the thing on top at its own centre.
      const list = stops(), at = list.findIndex(s => s.key === current());
      const first = list[0] && center(rect(list[0].el)), top = first && document.elementFromPoint(first[0], first[1]);
      if (at < 0 || list.length < 2 || document.querySelector('dialog[open]') || !top || !list[0].el.contains(top)) { onEnd(null); return false; } // stops() may have hidden the selection: put it back
      const box = document.createElement('div');
      box.className = 'option-swipe-highlight';
      box.style.cssText = 'position:fixed;z-index:2147483000;pointer-events:none;transition:none';
      a = {stops: list, index: at, start: at, pos: at, box};
      onMove(at, a); // a caller may draw stops now (the More list)
      document.body.appendChild(box);
      paint(at);
      return true;
    }
    const engine = new TabSwipe({
      blocked: () => !!document.querySelector('dialog[open]'),
      canStep: dir => !!a && a.index + dir >= 0 && a.index + dir < a.stops.length,
      step: dir => { a.index += dir; land(a.stops[a.index].key); return true; }, // the tab opens at once, under the gliding highlight
      width,
      place: offset => {
        if (!a) return;
        a.box.style.display = offset === null ? 'none' : '';
        if (offset === null) return;
        a.pos = a.index - offset / width(); // offset > 0: the page moved right, the left neighbour is coming in
        paint(a.pos); onMove(Math.max(0, Math.min(a.stops.length - 1, a.pos)), a);
      },
      onIdle: () => { if (!a || engine.gesture || engine.anim) return; const s = a; a = null; s.box.remove(); onEnd(s); },
    });
    // A host that sends the fingers' phases (`mpe-scroll-began` at touch, `mpe-scroll-lift` at lift) starts a gesture only after a
    // began since the last lift: the momentum coast after the lift (Option still held) must never start a second one.
    let phased = false, armed = false;
    addEventListener('mpe-scroll-began', () => { phased = true; armed = true; });
    addEventListener('mpe-scroll-lift', () => { phased = true; armed = false; if (engine.gesture) engine.end(); });
    return function wheel(e) {
      if (e.ctrlKey) return;
      if (phased && !armed && !engine.gesture) return;
      if (!a) {
        if (!e.altKey || Math.abs(e.deltaX) <= Math.abs(e.deltaY) || !begin()) return;
      }
      engine.move({dx: e.deltaX, dy: e.deltaY, typedAgo: performance.now() - lastKey});
    };
  }
  const api = {attach, SWIPE, TabSwipe, easeOut, settleMs, speed};
  if (typeof module !== 'undefined') module.exports = api;
  if (typeof window !== 'undefined' && !window.MPEOptionSwipe) window.MPEOptionSwipe = api;
})();
