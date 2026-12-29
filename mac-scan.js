// Scan to Mac. Prefer direct, ordered delivery. If peer traffic is blocked,
// use the same live session with encrypted messages. Never queue a sale.
(() => {
  'use strict';
  const endpoint = '/api/mac-scan';
  const mobile = 'https://mpe-mobile-539388267026.us-central1.run.app';
  const storage = 'mpe.phoneScanner.v1';
  const keyPattern = /^[a-f0-9]{64}$/;
  const random = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => b.toString(16).padStart(2, '0')).join('');
  function key() {
    try {
      const value = localStorage.getItem(storage);
      return keyPattern.test(value) ? value : '';
    } catch { return ''; }
  }
  function remember(value) {
    if (!keyPattern.test(value)) throw Error('Invalid link');
    localStorage.setItem(storage, value);
    if (key() !== value) throw Error('Storage unavailable');
  }
  function isItem(raw) {
    if (typeof raw !== 'string' || raw.length > 512 || raw.trim().length < 3 ||
        /[\x00-\x1f\x7f~]|ANSI\s?\d{6}|^\s*(?:@|MPEMAC|[RQL][1-5][1-9]\d{3,6}\s*$)/i.test(raw)) return false;
    if (/^\s*[a-z][\w+.-]*:/i.test(raw)) {
      return /^https?:\/\/qr\.toro\.com[/?]/i.test(raw) &&
        /[?&]model=[\w.-]+/i.test(raw) && /[?&]serial=[\w.-]+/i.test(raw);
    }
    return true;
  }

  const delay = ms => new Promise(done => setTimeout(done, ms));
  async function signal(action, key, fields = {}) {
    const phone = action === 'offer' || action === 'result' || action === 'phone';
    const response = await fetch((phone ? '' : mobile) + endpoint, {
      method: 'POST', credentials: phone ? 'same-origin' : 'omit', redirect: 'error',
      headers: {'Content-Type':'application/json', 'X-MPE':'1'},
      body: JSON.stringify({action, key:await address(key), ...fields}), signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw Error(response.status === 401 ? 'sign-in' : 'signal');
    return response.json();
  }

  // If the network isolates Wi-Fi clients, carry the same small, ordered
  // messages through Mobile. Only a digest of the device link reaches the
  // service. Each direction and session is authenticated independently.
  const encode = text => new TextEncoder().encode(text);
  async function address(link) {
    const bytes = await crypto.subtle.digest('SHA-256', encode('scan:' + link));
    return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,'0')).join('');
  }
  function mailbox(role, link, id) {
    const other = role === 'mac' ? 'phone' : 'mac';
    const bytes = Uint8Array.from(link.match(/../g), pair => parseInt(pair, 16));
    const secret = crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt','decrypt']);
    const params = (iv, side) => ({name:'AES-GCM', iv, additionalData:encode(id + ':' + side)});
    const encrypt = async data => {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const body = await crypto.subtle.encrypt(params(iv,role), await secret, encode(JSON.stringify(data)));
      return btoa(String.fromCharCode(...iv, ...new Uint8Array(body)));
    };
    const decrypt = async frame => {
      const data = Uint8Array.from(atob(frame), c => c.charCodeAt(0));
      const text = await crypto.subtle.decrypt(params(data.slice(0,12),other), await secret, data.slice(12));
      return JSON.parse(new TextDecoder().decode(text));
    };
    // Rotating slots are consecutive in each direction. An HTTP retry uses
    // the very same encrypted packet. Only the register can confirm a scan.
    let running = false, timer, read = 1, write = 1;
    const queue = [];
    const channel = {
      label:'items', ordered:true, readyState:'open',
      send(data) {
        if (queue.length >= 4) throw Error('Busy');
        queue.push({data, at:Date.now()});
        if (!running) { clearTimeout(timer); void tick(); }
      },
      close() { channel.readyState = 'closed'; clearTimeout(timer); }
    };
    async function tick() {
      if (channel.readyState !== 'open') return;
      running = true;
      const head = queue[0];
      try {
        if (head && Date.now() - head.at > 3000) throw Error('Stale');
        const fields = {id, read};
        if (head) {
          fields.write = write;
          head.frame ||= await encrypt({n:write,data:head.data});
          fields.frame = head.frame;
        }
        const reply = await signal(role, link, fields);
        if (channel.readyState !== 'open') return;
        if (head) { write++; queue.shift(); }
        if (reply.frame) {
          const packet = await decrypt(reply.frame);
          if (channel.readyState !== 'open') return;
          if (packet.n !== read) throw Error('Out of order');
          read++;
          channel.onmessage({data:packet.data});
        }
      } catch (error) {
        // A response can disappear after a successful write. A single retry
        // may retrieve its result, never assign the same scan another number.
        if (!head || head.retried || Date.now() - head.at > 1800) { channel.onerror(); return; }
        head.retried = true;
      } finally { running = false; }
      if (channel.readyState === 'open') timer = setTimeout(tick, queue.length ? 60 : 310);
    }
    timer = setTimeout(tick, 30);
    return channel;
  }

  // Non-trickle ICE: send just one complete description in each direction.
  async function describe(pc, offer) {
    if (offer) await pc.setRemoteDescription({type:'offer', sdp:offer});
    await pc.setLocalDescription(offer ? await pc.createAnswer() : await pc.createOffer());
    for (let i = 0; i < 60 && pc.iceGatheringState !== 'complete'; i++) {
      if (pc.signalingState === 'closed') throw Error('closed');
      await delay(50);
    }
    return pc.localDescription.sdp;
  }
  function listen(channel, receive, stop) {
    channel.onclose = channel.onerror = () => stop('Connection lost. Tap Scan to Mac again.');
    channel.onmessage = event => {
      try {
        if (typeof event.data !== 'string' || event.data.length > 2048) throw Error();
        receive(JSON.parse(event.data));
      } catch { stop('Connection interrupted. Check the Mac.'); }
    };
  }
  function write(channel, body) {
    if (channel?.readyState !== 'open') return false;
    try { channel.send(JSON.stringify(body)); return true; } catch { return false; }
  }

  let phoneStop;
  function connect({qr = '', onReady, onResult, onStop}) {
    phoneStop?.();
    const link = qr ? (/^MPEMAC1:[a-f0-9]{64}$/.test(qr) ? qr.slice(8) : '') : key();
    const id = random(16);
    let pc, channel, ended = false, active = false, count = 0, waiting = 0, received = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      if (waiting && now - waiting > 4500) return stop('No reply from Mac.');
      if (active && now - received > 5500) return stop('Connection lost. Tap Scan to Mac again.');
      if (waiting && now - waiting >= 1100) write(channel, {check:count});
      else if (active && !waiting && now - received >= 1600) write(channel, {ping:true});
    }, 1200);
    const timeout = setTimeout(() => stop('Couldn’t connect. Open a sale on the Mac and check Wi-Fi.'), 23000);
    function stop(message) {
      if (ended) return;
      ended = true;
      phoneStop = null;
      clearInterval(timer);
      clearTimeout(timeout);
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', hide);
      write(channel, {done:true});
      channel?.close();
      pc?.close();
      if (waiting) onStop('Check the last item on the Mac before scanning again.');
      else if (message) onStop(message);
    }
    function hide() { if (document.hidden) stop('Paused. Tap Scan to Mac again.'); }
    phoneStop = stop;
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', hide);
    function receive(msg) {
      if (ended) return;
      received = Date.now();
      if (msg.stop) return stop('Scanning stopped. Check the open sale on the Mac.');
      if (!active && qr && msg.pair) {
        remember(msg.pair);
        write(channel, {paired:true});
      } else if (!active && Number.isSafeInteger(msg.sale) && msg.sale > 0) {
        active = true;
        clearTimeout(timeout);
        onReady('Mac · Sale ' + msg.sale);
      } else if (active && waiting && msg.seq === count && msg.result?.kind) {
        waiting = 0;
        onResult(msg.result);
      }
    }
    (async () => {
      if (!link) return stop('Pair this phone in Mac POS under Admin → Phone scanner.');
      pc = new RTCPeerConnection({iceServers:[]});
      channel = pc.createDataChannel('items');
      listen(channel, receive, stop);
      const sdp = await describe(pc);
      if (ended) return;
      await signal('offer', link, {id, sdp});
      while (!ended) {
        await delay(550);
        if (ended) return;
        const reply = await signal('result', link, {id});
        if (ended) return;
        if (reply.sdp) {
          await pc.setRemoteDescription({type:'answer', sdp:reply.sdp});
          await delay(3600);
          if (ended || active || channel.readyState === 'open') return;
          channel.onclose = channel.onerror = channel.onmessage = null;
          pc.close();
          channel = mailbox('phone', link, id);
          listen(channel, receive, stop);
          return;
        }
      }
    })().catch(error => stop(error.message === 'sign-in' ? 'Sign in to MPE Mobile again.' :
      'Couldn’t connect. Check Wi-Fi and the open Mac sale.'));
    return {
      close: () => stop(),
      send(raw) {
        if (ended || !active || waiting || document.hidden || !isItem(raw)) return false;
        if (!write(channel, {seq:++count, raw})) { stop('Connection lost. Check the Mac.'); return false; }
        waiting = Date.now();
        return true;
      }
    };
  }

  let endRegister = () => {};
  function register({ready, accept, reset}) {
    const desktop = window.mpeDesktop;
    if (desktop?.platform !== 'darwin' || !desktop.phoneSale || desktop.editSessionPage) return;
    const button = document.getElementById('macScanPair');
    if (!button) return;
    button.hidden = false;
    let setup = '', since = Date.now(), generation = 0, current, lastOffer, pollTimer, expiry;
    const visible = () => !document.hidden && !desktop.tabHidden();
    const dialog = document.createElement('dialog');
    dialog.id = 'macScanDialog';
    dialog.style.cssText = 'width:min(320px,88vw);padding:22px;border:1px solid #acb9ae;border-radius:12px;text-align:center;background:white;color:#18251e;font:15px/1.4 system-ui';
    dialog.innerHTML = '<strong style="font-size:18px">Phone scanner</strong><p aria-live="polite"></p>' +
      '<canvas width="246" height="246" hidden></canvas><div style="display:flex;justify-content:center;gap:10px;margin-top:12px">' +
      '<button type="button" class="drive-btn hist-btn">Forget phone</button><button type="button" class="drive-btn hist-btn">Close</button></div>';
    document.body.append(dialog);
    const [forget, close] = dialog.querySelectorAll('button');
    const note = dialog.querySelector('p'), canvas = dialog.querySelector('canvas');
    function schedule(ms) {
      clearTimeout(pollTimer);
      if (!current && visible() && (key() || setup)) pollTimer = setTimeout(poll, ms);
    }
    function end(resetSale = true) {
      const old = current;
      current = null;
      generation++;
      if (resetSale) since = Date.now();
      clearTimeout(expiry);
      setup = '';
      if (old) {
        clearInterval(old.timer);
        write(old.channel, {stop:true});
        old.channel?.close();
        old.pc.close();
        reset?.();
      }
      if (dialog.open) dialog.close();
      canvas.width = canvas.width; // erase the expired QR
      button.textContent = 'Phone scanner';
      schedule(1000);
    }
    endRegister = end;
    function show() {
      document.getElementById('adminMenu')?.classList.remove('open');
      close.textContent = 'Close';
      if (!ready()) {
        note.textContent = 'Open a sale and wait for parts to load first.';
        forget.hidden = canvas.hidden = true;
      } else if (key()) {
        note.textContent = current ? 'Connected. Stop scanning or forget this phone.' : 'On your paired phone, tap Scan to Mac in MPE Scan.';
        canvas.hidden = true;
        forget.hidden = false;
        close.textContent = current ? 'Stop scanning' : 'Close';
      } else {
        setup = random(32);
        note.textContent = 'Open Scan in MPE Mobile and scan this code once. It expires in two minutes.';
        forget.hidden = true;
        const rows = window.MPEDocumentRenderer.qrRows('MPEMAC1:' + setup);
        const pixels = Math.floor(260 / (rows.length + 8));
        canvas.width = canvas.height = pixels * (rows.length + 8);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = '#000';
        rows.forEach((row, y) => [...row].forEach((bit, x) => {
          if (bit === '1') ctx.fillRect((x + 4) * pixels, (y + 4) * pixels, pixels, pixels);
        }));
        canvas.hidden = false;
        expiry = setTimeout(end, 120000);
        schedule(100);
      }
      dialog.showModal();
    }
    button.addEventListener('click', show);
    close.onclick = () => { if (current || setup) end(); else dialog.close(); };
    forget.onclick = () => { localStorage.removeItem(storage); end(); };
    dialog.addEventListener('cancel', () => { if (setup) end(); });

    async function poll() {
      const link = setup || key(), epoch = generation;
      if (!link || current || !visible()) return;
      let next = setup ? 1100 : 3500;
      try {
        if (!ready()) { since = Date.now(); return; }
        const sale = await desktop.phoneSale();
        if (!sale || epoch !== generation || !visible()) return;
        const elapsed = Date.now() - since;
        const offer = await signal('poll', link);
        if (!offer.id || lastOffer === offer.id || epoch !== generation || !visible() || !ready() ||
            link !== (setup || key()) || !Number.isFinite(offer.ageMs) || offer.ageMs > elapsed ||
            offer.ageMs > 15000 || await desktop.phoneSale() !== sale || epoch !== generation) return;
        lastOffer = offer.id;
        await answer(sale, link, offer);
      } catch {
        if (epoch !== generation) return;
        if (current) end();
        next = setup ? 2000 : 10000;
      } finally {
        if (epoch === generation) schedule(next);
      }
    }

    async function answer(sale, link, offer) {
      const pc = new RTCPeerConnection({iceServers:[]});
      const session = current = {pc, channel:null};
      const valid = () => current === session && visible() && ready();
      const stop = () => { if (current === session) end(false); };
      let idleSince = Date.now(), last = Date.now(), live = false, pendingKey = '', seq = 0, reply, busy = false;
      session.timer = setInterval(() => {
        if (!valid() || Date.now() - last > (live ? 7500 : 16000) || Date.now() - idleSince > 300000) stop();
      }, 1000);
      function start() {
        live = true;
        button.textContent = 'Phone connected';
        clearTimeout(expiry);
        setup = '';
        if (dialog.open) dialog.close();
        write(session.channel, {sale});
      }
      function attach(channel) {
        if (!valid() || session.channel || channel.label !== 'items' || !channel.ordered) return stop();
        session.channel = channel;
        const open = async () => {
          try {
            if (await desktop.phoneSale() !== sale || !valid()) return stop();
            if (setup) {
              // The reusable link goes only to the peer that redeemed this QR.
              pendingKey = random(32);
              write(channel, {pair:pendingKey});
            } else start();
          } catch { stop(); }
        };
        listen(channel, msg => {
          const now = Date.now();
          if (msg.done || !valid() || now - last > (live ? 6500 : 16000)) return stop();
          last = now;
          if (!live && pendingKey && msg.paired) {
            remember(pendingKey);
            pendingKey = '';
            return start();
          }
          if (!live) return stop();
          if (msg.ping) { write(channel, {pong:true}); return; }
          if (msg.check === seq && reply) { write(channel, reply); return; }
          if (msg.check && busy) return;
          if (busy || msg.seq !== seq + 1 || !isItem(msg.raw)) return stop();
          idleSince = now;
          busy = true;
          desktop.phoneSale().then(active => {
            if (active !== sale || !valid() || Date.now() - now > 2000) return stop();
            const result = accept(msg.raw);
            reply = {seq:++seq, result};
            busy = false;
            write(channel, reply);
          }).catch(stop);
        }, stop);
        if (channel.readyState === 'open') void open();
        else channel.onopen = open;
      }
      pc.ondatachannel = ({channel}) => attach(channel);
      const sdp = await describe(pc, offer.sdp);
      if (!valid()) return stop();
      await signal('answer', link, {id:offer.id, sdp});
      await delay(4200);
      if (current !== session || session.channel) return;
      pc.ondatachannel = null;
      pc.close();
      attach(mailbox('mac', link, offer.id));
    }
    window.addEventListener('storage', e => { if (e.key === storage || e.key === null) end(); });
    window.addEventListener('mpe-tab-hidden', end);
    window.addEventListener('mpe-tab-shown', () => { if (!current && !setup) { since = Date.now(); schedule(100); } });
    document.addEventListener('visibilitychange', end);
    window.addEventListener('pagehide', end);
    schedule(500);
  }

  window.MPEMacScan = Object.freeze({
    connect, isItem, paired: () => !!key(),
    forget() { phoneStop?.(); localStorage.removeItem(storage); },
    register, end() { endRegister(); }
  });
})();
