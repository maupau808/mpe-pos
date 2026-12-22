// The sale owns the questions and answers. Only the visible question has live QR codes.
(() => {
  'use strict';
  const prefix = '~MPESET:';
  let sale, panel, current, changing, token, changeKey;
  const find = selector => panel.querySelector(selector);
  const label = item => item.name + (item.serial ? ' · SN …' + String(item.serial).slice(-5) : '');
  const answer = item => item.status === 'set' ? 'Set' : 'Tool only';
  function confirmation(item) {
    if (item.confirmation) return item.confirmation;
    if (item.status !== 'set' || _docType === 'quote') return answer(item);
    return 'Set';
  }

  // Keep the scanner's focused input live. A native modal would make the
  // register inert, including the editor receiving the next barcode.
  function place() {
    if (!panel || panel.hidden) return;
    if (panel.classList.contains('sp-asking')) {
      if (panel.parentElement !== document.body) document.body.append(panel);
      return;
    }
    const before = document.body.classList.contains('counter-view')
      ? document.querySelector('#counterView .cv-work')
      : document.body.classList.contains('scanner-mode-active')
        ? document.querySelector('.scanner-mode-column-head')
        : document.getElementById('searchRows')?.closest('table');
    if (before && panel.nextElementSibling !== before) before.before(panel);
  }

  function mount() {
    const style = document.createElement('style');
    style.textContent = `
    @media (min-width:900px) {
      body:not(.embedded-edit) #counterView .cv-body:has(>#setPicker:not([hidden])) {grid-template-rows:auto minmax(0,1fr)}
      body:not(.embedded-edit) #counterView #setPicker:not([hidden])~.cv-checkout {grid-area:1/2/3/3}
    }
    @media (max-width:899px) {
      #counterView:has(#setPicker:not([hidden])) .cv-top {height:auto;padding-block:6px}
    }
    #setPicker {--ink:#202c24;--muted:#526258;--action:#24683a;--edge:#9cc3a8;--hover:#eef6f0;
      --paper:#fff;--ground:#f3f6f4;--line:#d5ddd3;--warning:#854300;
      min-width:0;flex:none;container-type:inline-size;padding:8px 16px;
      background:var(--ground);color:var(--ink);border-bottom:1px solid var(--line);
      font:14px/1.3 -apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-variant-numeric:tabular-nums}
    #setPicker [hidden],#setPicker[hidden] {display:none!important}
    body.dark:is(.counter-view,.scanner-mode-active) #setPicker {
      --ink:#eff3ed;--muted:#b9c9be;--action:#a2dbb2;--edge:#639073;--hover:#2c4433;
      --paper:#1d241f;--ground:#252f27;--line:#48544a;--warning:#ffce8f}
    .wrap>#setPicker,.scanner-mode-list>#setPicker {position:sticky;top:0;z-index:2}
    #setPicker .sp-info {text-align:right}
    #setPicker .sp-line {display:flex;align-items:center;gap:4px 12px;flex-wrap:wrap}
    #setPicker .sp-serial {display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-right:auto}
    #setPicker .sp-serial button:last-child {color:var(--muted);border-color:var(--line)}
    #setPicker :is(button,select) {font:inherit;font-weight:600;cursor:pointer;color:var(--action);
      background:var(--paper);border:1px solid var(--edge);border-radius:7px;min-height:30px;padding:3px 10px}
    #setPicker :is(button,select):hover {background:var(--hover);border-color:var(--action)}
    #setPicker button:active {background:var(--ground)}
    #setPicker :is(button,select):focus-visible {outline:2px solid var(--ink);outline-offset:2px}
    #setPicker .sp-info {flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:var(--muted)}
    #setPicker .sp-info strong {color:var(--ink)}
    #setPicker .sp-review {display:flex;gap:8px;align-items:center;max-width:100%;min-width:0}
    #setPicker select {width:116px;max-width:100%}
    #setPicker .sp-result {font-size:15px;overflow-wrap:anywhere}
    #setPicker .sp-result strong {color:var(--action)}
    #setPicker .sp-result.needs strong {color:var(--warning)}
    @container (max-width:490px) { #setPicker .sp-result {flex-basis:100%} }

    /* The two targets stay still while more products join the sale. */
    #setPicker.sp-asking {
      position:fixed;inset:0;z-index:950;display:grid;place-items:center;overflow:auto;
      padding:16px;border:0;background:rgba(9,23,17,.68);backdrop-filter:blur(7px);
      overscroll-behavior:contain;color:white}
    body.counter-view:has(.cv-tabbar:not([hidden])) #setPicker.sp-asking {top:36px}
    body.counter-view:has(.cv-ledger-frame:not([hidden])) #setPicker.sp-asking {display:none}
    body:not(.counter-view,.scanner-mode-active) #setPicker.sp-asking {zoom:.8}
    #setPicker.sp-asking > .sp-line {display:none}
    #setPicker .sp-question {width:min(100%,1100px);text-align:center;padding-block:52px;position:relative}
    #setPicker .sp-title {display:block;color:#fff;font-size:clamp(25px,4cqi,48px);line-height:1.15;
      font-weight:700;letter-spacing:-.025em;text-wrap:balance;overflow-wrap:anywhere}
    #setPicker .sp-position {position:absolute;inset:10px 0 auto;color:#fff;font-size:18px;font-weight:600}
    #setPicker .sp-choices {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));
      gap:clamp(16px,3cqi,48px);margin-top:clamp(20px,3cqi,36px)}
    #setPicker .sp-choices button {display:flex;align-items:center;min-width:0;padding:clamp(8px,1.4cqi,20px);
      gap:10px;background:var(--paper);color:var(--ink);border:3px solid transparent;border-radius:16px;
      box-shadow:0 8px 24px #0002}
    #setPicker .sp-choices [data-set=no] {flex-direction:row-reverse}
    #setPicker .sp-choices button:is(:hover,:focus-visible) {background:var(--hover);border-color:var(--edge)}
    #setPicker .sp-choices button:focus-visible {outline:3px solid white;outline-offset:5px}
    #setPicker .sp-choices button:active {background:var(--ground)}
    #setPicker svg {display:block;flex:none;width:165px;height:165px;shape-rendering:crispEdges;border-radius:6px}
    #setPicker .sp-choice {display:grid;flex:1;gap:4px;text-align:center;line-height:1.1;font-size:clamp(28px,3.8cqi,46px)}
    #setPicker .sp-choice b {font-weight:700}
    #setPicker .sp-choice strong {color:var(--action);font-size:.8em;font-weight:600}
    #setPicker .sp-actions {display:flex;align-items:center;justify-content:center;gap:12px}
    #setPicker.sp-asking .sp-actions {position:absolute;inset:auto 0 0}
    #setPicker.sp-asking .sp-actions :is(select,button) {background:transparent;color:#fff;border-color:#ffffff80}
    #setPicker.sp-asking .sp-actions option {color:#202c24;background:white}
    @container (max-width:970px) {
      #setPicker svg {width:132px;height:132px}
    }
    @container (max-width:740px) {
      #setPicker svg {width:99px;height:99px}
      #setPicker .sp-choice {font-size:clamp(21px,4cqi,28px)}
    }
    @container (max-width:530px) {
      #setPicker .sp-choices {grid-template-columns:minmax(0,1fr);gap:12px}
      #setPicker .sp-choice {font-size:26px}
      #setPicker .sp-position {font-size:16px}
    }
    @media print {#setPicker {display:none!important}}
    `;
    document.head.append(style);
    panel = document.createElement('section');
    panel.id = 'setPicker';
    panel.className = 'no-print';
    panel.setAttribute('aria-label', 'Battery sets');
    panel.innerHTML = `
      <div class="sp-question">
        <span class="sp-position"></span>
        <strong id="setQuestion" class="sp-title" role="status"></strong>
        <div class="sp-choices">
          <button type="button" data-set="yes"><svg aria-hidden="true"></svg>
            <span class="sp-choice"><b>Set</b><strong></strong></span>
          </button>
          <button type="button" data-set="no"><svg aria-hidden="true"></svg>
            <span class="sp-choice"><b>Tool only</b><strong></strong></span>
          </button>
        </div>
      </div>
      <div class="sp-line">
        <div class="sp-serial" role="group" aria-label="Match scanned serial" hidden></div>
        <div class="sp-result" role="status"><strong></strong><span></span></div>
        <span class="sp-info"><strong></strong><span></span></span>
        <div class="sp-actions"><span class="sp-review"></span>
          <button type="button" class="sp-cancel" hidden>Cancel</button>
        </div>
      </div>`;
    find('.sp-cancel').onclick = () => { changing = null; render(sale); };
    // The Classic scanner's whole-screen click-to-exit action must leave these buttons alone.
    panel.addEventListener('pointerdown', event => event.stopPropagation());
    // The scanner handles its own suffix first on window. A cashier pressing
    // Tab should move between visible choices, never edit a blurred line.
    document.addEventListener('keydown', event => {
      if (!current || (event.key !== 'Tab' && event.key !== 'Escape') ||
          event.ctrlKey || event.metaKey || event.altKey || !panel.getClientRects().length) return;
      if (event.key === 'Escape') {
        if (!changing) return;
        find('.sp-cancel').click();
      } else {
        const controls = [...panel.querySelectorAll('button,select')].filter(el => el.getClientRects().length);
        if (!controls.length) return;
        const i = controls.indexOf(document.activeElement);
        const next = i < 0 ? (event.shiftKey ? controls.length - 1 : 0) : (i + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
        controls[next].focus();
      }
      event.preventDefault();
      event.stopPropagation();
    }, true);
    new MutationObserver(place).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  }

  function review(resolved) {
    const key = JSON.stringify([!!current, resolved.map(item => [item.id, label(item), item.status])]);
    if (key === changeKey) return;
    changeKey = key;
    const controls = find('.sp-review');
    controls.replaceChildren();
    if (!resolved.length) return;
    const change = id => { changing = id; render(sale); };
    if (resolved.length === 1) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'Change';
      button.title = 'Change ' + label(resolved[0]);
      button.onclick = () => change(resolved[0].id);
      controls.append(button);
    } else {
      const select = document.createElement('select');
      select.setAttribute('aria-label', 'Change a set choice');
      select.add(new Option('Change (' + resolved.length + ')', ''));
      select.options[0].disabled = true;
      for (const item of resolved) select.add(new Option(label(item) + ' — ' + answer(item), item.id));
      select.onchange = () => { const id = select.value; select.selectedIndex = 0; change(id); };
      controls.append(select);
    }
  }

  function choose(activeToken, yes) {
    if (!activeToken || activeToken !== token) return;
    token = changing = null;
    sale.onChoice(current.id, yes);
    if (!token && current) render(sale); // The sale may have been busy and declined the choice.
  }

  function question(item, items) {
    const newQuestion = !token || current?.id !== item.id || current.status !== item.status;
    current = item;
    find('.sp-title').textContent = item.name + ' — Set or tool only?';
    const duplicate = items.some(other => other.id !== item.id && other.name === item.name);
    const position = items.length > 1 ? (items.indexOf(item) + 1) + ' of ' + items.length : '';
    find('.sp-position').textContent = position + (duplicate && item.serial ? ' · SN …' + String(item.serial).slice(-5) : '');
    find('[data-set=yes] strong').textContent = '$' + fmt(item.setPrice);
    find('[data-set=no] strong').textContent = '$' + fmt(item.unitPrice);
    if (!newQuestion) return;

    // Version 2-M, 26 ASCII bytes. A fresh pair on every advance, Change, restore or tab switch.
    const activeToken = token = Array.from(crypto.getRandomValues(new Uint8Array(8)),
      n => n.toString(16).padStart(2, '0')).join('').toUpperCase();
    for (const yes of [true, false]) {
      // Replacing the hit target cancels a press held across an automatic advance.
      const old = find(yes ? '[data-set=yes]' : '[data-set=no]');
      const button = old.cloneNode(true);
      old.replaceWith(button);
      const qr = new QRCode(2, 0);
      qr.addData(prefix + activeToken + ':' + (yes ? 'Y' : 'N'));
      qr.make();
      window.mpeDrawQR(button.querySelector('svg'), qr.modules.map(row => row.map(Number).join('')).join('/'));
      button.onclick = event => { if (event.detail < 2) choose(activeToken, yes); };
    }
  }

  function showSerial(review) {
    const box = find('.sp-serial');
    box.hidden = !review;
    if (!review) { box.replaceChildren(); return; }
    const title = document.createElement('strong');
    title.setAttribute('role','status');
    title.textContent = review.choices.length ? 'Which item has SN ' + review.serial + '?' : 'No open serial box for ' + review.serial;
    box.replaceChildren(title);
    for (const choice of [...review.choices, null]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = choice ? choice.name : 'Skip';
      button.onclick = event => { if (event.detail < 2) review.choose(choice); };
      box.append(button);
    }
  }

  function render(data) {
    sale = data;
    const { items, scanCount, lastScan } = data;
    if (!items.length) {
      if (panel) panel.hidden = true;
      current = token = changing = null;
      return;
    }
    if (!panel) mount();
    panel.hidden = false;
    const resolved = items.filter(item => item.status !== 'pending');
    if (!resolved.some(item => item.id === changing)) changing = null;
    const item = items.find(item => item.id === changing) || items.find(item => item.status === 'pending');
    panel.classList.toggle('sp-asking', !!item);
    panel.setAttribute('role', item ? 'dialog' : 'region');
    if (item) panel.setAttribute('aria-labelledby','setQuestion');
    else panel.removeAttribute('aria-labelledby');
    const actions = find('.sp-actions');
    const host = item ? find('.sp-question') : find('.sp-line');
    if (actions.parentElement !== host) host.append(actions);
    find('.sp-cancel').hidden = !changing;
    place();
    find('.sp-question').hidden = !item;
    showSerial(item ? null : data.review);
    find('.sp-result').hidden = !!item || !!data.review;
    find('.sp-info').hidden = !!data.review;
    if (item) {
      question(item, items);
    } else {
      current = token = null;
      const missing = items.find(row => row.missing);
      const sets = items.filter(row => row.status === 'set').length;
      find('.sp-result').classList.toggle('needs', !!missing);
      find('.sp-result strong').textContent = missing ? missing.missing
        : items.length === 1 ? confirmation(items[0])
        : [sets && sets + (sets === 1 ? ' set' : ' sets'),
          items.length > sets && (items.length - sets) + (items.length - sets === 1 ? ' tool only' : ' tools only')].filter(Boolean).join(' · ');
      find('.sp-result span').textContent = missing || items.length === 1 ? ' — ' + label(missing || items[0]) : '';
    }
    find('.sp-info strong').textContent = scanCount + (scanCount === 1 ? ' scan' : ' scans');
    find('.sp-info span').textContent = lastScan ? ' · Last scanned ' + lastScan : '';
    find('.sp-info').title = lastScan || '';
    review(changing ? [] : resolved);
  }

  function scan(raw, hardware) {
    if (typeof raw !== 'string' || !raw.startsWith(prefix)) return false;
    if (hardware && token && !document.hidden) {
      const yes = raw === prefix + token + ':Y';
      if (yes || raw === prefix + token + ':N') {
        const button = find(yes ? '[data-set=yes]' : '[data-set=no]');
        const box = button.querySelector('svg').getBoundingClientRect();
        if (box.width && button.contains(document.elementFromPoint(box.x + box.width/2, box.y + box.height/2))) {
          choose(token, yes);
        }
      }
    }
    return true;
  }

  function showPending() {
    if (!sale?.items.length) return;
    changing = null;
    render(sale);
    if (current) panel.scrollTop = 0;
  }

  window.MPESetPicker = { render, scan, showPending };

  /* QRCode for JavaScript. Copyright (c) 2009 Kazuhiko Arase.
   * http://www.d-project.com/  QR Code is a registered trademark of DENSO WAVE INCORPORATED.
   * Bundled locally with esbuild --bundle --minify --global-name=QRCode
   * from qrcode-terminal/vendor/QRCode/index.js. MIT license:
   *
   * Permission is hereby granted, free of charge, to any person obtaining a copy
   * of this software and associated documentation files (the "Software"), to deal
   * in the Software without restriction, including without limitation the rights
   * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
   * copies of the Software, and to permit persons to whom the Software is
   * furnished to do so, subject to the following conditions:
   *
   * The above copyright notice and this permission notice shall be included in all
   * copies or substantial portions of the Software.
   *
   * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
   * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
   * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
   * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
   * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
   * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
   * SOFTWARE. */
var QRCode=(()=>{var E=(t,e)=>()=>{try{return e||t((e={exports:{}}).exports,e),e.exports}catch(n){throw e=0,n}};var k=E((g1,S)=>{S.exports={MODE_NUMBER:1,MODE_ALPHA_NUM:2,MODE_8BIT_BYTE:4,MODE_KANJI:8}});var U=E((v1,K)=>{var o1=k();function G(t){this.mode=o1.MODE_8BIT_BYTE,this.data=t}G.prototype={getLength:function(){return this.data.length},write:function(t){for(var e=0;e<this.data.length;e++)t.put(this.data.charCodeAt(e),8)}};K.exports=G});var I=E((E1,X)=>{var v={glog:function(t){if(t<1)throw new Error("glog("+t+")");return v.LOG_TABLE[t]},gexp:function(t){for(;t<0;)t+=255;for(;t>=256;)t-=255;return v.EXP_TABLE[t]},EXP_TABLE:new Array(256),LOG_TABLE:new Array(256)};for(h=0;h<8;h++)v.EXP_TABLE[h]=1<<h;var h;for(h=8;h<256;h++)v.EXP_TABLE[h]=v.EXP_TABLE[h-4]^v.EXP_TABLE[h-5]^v.EXP_TABLE[h-6]^v.EXP_TABLE[h-8];var h;for(h=0;h<255;h++)v.LOG_TABLE[v.EXP_TABLE[h]]=h;var h;X.exports=v});var b=E((m1,Y)=>{var A=I();function c(t,e){if(t.length===void 0)throw new Error(t.length+"/"+e);for(var n=0;n<t.length&&t[n]===0;)n++;this.num=new Array(t.length-n+e);for(var r=0;r<t.length-n;r++)this.num[r]=t[r+n]}c.prototype={get:function(t){return this.num[t]},getLength:function(){return this.num.length},multiply:function(t){for(var e=new Array(this.getLength()+t.getLength()-1),n=0;n<this.getLength();n++)for(var r=0;r<t.getLength();r++)e[n+r]^=A.gexp(A.glog(this.get(n))+A.glog(t.get(r)));return new c(e,0)},mod:function(t){if(this.getLength()-t.getLength()<0)return this;for(var e=A.glog(this.get(0))-A.glog(t.get(0)),n=new Array(this.getLength()),r=0;r<this.getLength();r++)n[r]=this.get(r);for(var i=0;i<t.getLength();i++)n[i]^=A.gexp(A.glog(t.get(i))+e);return new c(n,0).mod(t)}};Y.exports=c});var x=E((T1,J)=>{J.exports={PATTERN000:0,PATTERN001:1,PATTERN010:2,PATTERN011:3,PATTERN100:4,PATTERN101:5,PATTERN110:6,PATTERN111:7}});var W=E((d1,V)=>{var g=k(),F=b(),s1=I(),d=x(),f={PATTERN_POSITION_TABLE:[[],[6,18],[6,22],[6,26],[6,30],[6,34],[6,22,38],[6,24,42],[6,26,46],[6,28,50],[6,30,54],[6,32,58],[6,34,62],[6,26,46,66],[6,26,48,70],[6,26,50,74],[6,30,54,78],[6,30,56,82],[6,30,58,86],[6,34,62,90],[6,28,50,72,94],[6,26,50,74,98],[6,30,54,78,102],[6,28,54,80,106],[6,32,58,84,110],[6,30,58,86,114],[6,34,62,90,118],[6,26,50,74,98,122],[6,30,54,78,102,126],[6,26,52,78,104,130],[6,30,56,82,108,134],[6,34,60,86,112,138],[6,30,58,86,114,142],[6,34,62,90,118,146],[6,30,54,78,102,126,150],[6,24,50,76,102,128,154],[6,28,54,80,106,132,158],[6,32,58,84,110,136,162],[6,26,54,82,110,138,166],[6,30,58,86,114,142,170]],G15:1335,G18:7973,G15_MASK:21522,getBCHTypeInfo:function(t){for(var e=t<<10;f.getBCHDigit(e)-f.getBCHDigit(f.G15)>=0;)e^=f.G15<<f.getBCHDigit(e)-f.getBCHDigit(f.G15);return(t<<10|e)^f.G15_MASK},getBCHTypeNumber:function(t){for(var e=t<<12;f.getBCHDigit(e)-f.getBCHDigit(f.G18)>=0;)e^=f.G18<<f.getBCHDigit(e)-f.getBCHDigit(f.G18);return t<<12|e},getBCHDigit:function(t){for(var e=0;t!==0;)e++,t>>>=1;return e},getPatternPosition:function(t){return f.PATTERN_POSITION_TABLE[t-1]},getMask:function(t,e,n){switch(t){case d.PATTERN000:return(e+n)%2===0;case d.PATTERN001:return e%2===0;case d.PATTERN010:return n%3===0;case d.PATTERN011:return(e+n)%3===0;case d.PATTERN100:return(Math.floor(e/2)+Math.floor(n/3))%2===0;case d.PATTERN101:return e*n%2+e*n%3===0;case d.PATTERN110:return(e*n%2+e*n%3)%2===0;case d.PATTERN111:return(e*n%3+(e+n)%2)%2===0;default:throw new Error("bad maskPattern:"+t)}},getErrorCorrectPolynomial:function(t){for(var e=new F([1],0),n=0;n<t;n++)e=e.multiply(new F([1,s1.gexp(n)],0));return e},getLengthInBits:function(t,e){if(1<=e&&e<10)switch(t){case g.MODE_NUMBER:return 10;case g.MODE_ALPHA_NUM:return 9;case g.MODE_8BIT_BYTE:return 8;case g.MODE_KANJI:return 8;default:throw new Error("mode:"+t)}else if(e<27)switch(t){case g.MODE_NUMBER:return 12;case g.MODE_ALPHA_NUM:return 11;case g.MODE_8BIT_BYTE:return 16;case g.MODE_KANJI:return 10;default:throw new Error("mode:"+t)}else if(e<41)switch(t){case g.MODE_NUMBER:return 14;case g.MODE_ALPHA_NUM:return 13;case g.MODE_8BIT_BYTE:return 16;case g.MODE_KANJI:return 12;default:throw new Error("mode:"+t)}else throw new Error("type:"+e)},getLostPoint:function(t){var e=t.getModuleCount(),n=0,r=0,i=0;for(r=0;r<e;r++)for(i=0;i<e;i++){for(var a=0,o=t.isDark(r,i),s=-1;s<=1;s++)if(!(r+s<0||e<=r+s))for(var u=-1;u<=1;u++)i+u<0||e<=i+u||s===0&&u===0||o===t.isDark(r+s,i+u)&&a++;a>5&&(n+=3+a-5)}for(r=0;r<e-1;r++)for(i=0;i<e-1;i++){var l=0;t.isDark(r,i)&&l++,t.isDark(r+1,i)&&l++,t.isDark(r,i+1)&&l++,t.isDark(r+1,i+1)&&l++,(l===0||l===4)&&(n+=3)}for(r=0;r<e;r++)for(i=0;i<e-6;i++)t.isDark(r,i)&&!t.isDark(r,i+1)&&t.isDark(r,i+2)&&t.isDark(r,i+3)&&t.isDark(r,i+4)&&!t.isDark(r,i+5)&&t.isDark(r,i+6)&&(n+=40);for(i=0;i<e;i++)for(r=0;r<e-6;r++)t.isDark(r,i)&&!t.isDark(r+1,i)&&t.isDark(r+2,i)&&t.isDark(r+3,i)&&t.isDark(r+4,i)&&!t.isDark(r+5,i)&&t.isDark(r+6,i)&&(n+=40);var L=0;for(i=0;i<e;i++)for(r=0;r<e;r++)t.isDark(r,i)&&L++;var P=Math.abs(100*L/e/e-50)/5;return n+=P*10,n}};V.exports=f});var $=E((B1,Z)=>{Z.exports={L:1,M:0,Q:3,H:2}});var q=E((L1,z)=>{var w=$();function m(t,e){this.totalCount=t,this.dataCount=e}m.RS_BLOCK_TABLE=[[1,26,19],[1,26,16],[1,26,13],[1,26,9],[1,44,34],[1,44,28],[1,44,22],[1,44,16],[1,70,55],[1,70,44],[2,35,17],[2,35,13],[1,100,80],[2,50,32],[2,50,24],[4,25,9],[1,134,108],[2,67,43],[2,33,15,2,34,16],[2,33,11,2,34,12],[2,86,68],[4,43,27],[4,43,19],[4,43,15],[2,98,78],[4,49,31],[2,32,14,4,33,15],[4,39,13,1,40,14],[2,121,97],[2,60,38,2,61,39],[4,40,18,2,41,19],[4,40,14,2,41,15],[2,146,116],[3,58,36,2,59,37],[4,36,16,4,37,17],[4,36,12,4,37,13],[2,86,68,2,87,69],[4,69,43,1,70,44],[6,43,19,2,44,20],[6,43,15,2,44,16],[4,101,81],[1,80,50,4,81,51],[4,50,22,4,51,23],[3,36,12,8,37,13],[2,116,92,2,117,93],[6,58,36,2,59,37],[4,46,20,6,47,21],[7,42,14,4,43,15],[4,133,107],[8,59,37,1,60,38],[8,44,20,4,45,21],[12,33,11,4,34,12],[3,145,115,1,146,116],[4,64,40,5,65,41],[11,36,16,5,37,17],[11,36,12,5,37,13],[5,109,87,1,110,88],[5,65,41,5,66,42],[5,54,24,7,55,25],[11,36,12],[5,122,98,1,123,99],[7,73,45,3,74,46],[15,43,19,2,44,20],[3,45,15,13,46,16],[1,135,107,5,136,108],[10,74,46,1,75,47],[1,50,22,15,51,23],[2,42,14,17,43,15],[5,150,120,1,151,121],[9,69,43,4,70,44],[17,50,22,1,51,23],[2,42,14,19,43,15],[3,141,113,4,142,114],[3,70,44,11,71,45],[17,47,21,4,48,22],[9,39,13,16,40,14],[3,135,107,5,136,108],[3,67,41,13,68,42],[15,54,24,5,55,25],[15,43,15,10,44,16],[4,144,116,4,145,117],[17,68,42],[17,50,22,6,51,23],[19,46,16,6,47,17],[2,139,111,7,140,112],[17,74,46],[7,54,24,16,55,25],[34,37,13],[4,151,121,5,152,122],[4,75,47,14,76,48],[11,54,24,14,55,25],[16,45,15,14,46,16],[6,147,117,4,148,118],[6,73,45,14,74,46],[11,54,24,16,55,25],[30,46,16,2,47,17],[8,132,106,4,133,107],[8,75,47,13,76,48],[7,54,24,22,55,25],[22,45,15,13,46,16],[10,142,114,2,143,115],[19,74,46,4,75,47],[28,50,22,6,51,23],[33,46,16,4,47,17],[8,152,122,4,153,123],[22,73,45,3,74,46],[8,53,23,26,54,24],[12,45,15,28,46,16],[3,147,117,10,148,118],[3,73,45,23,74,46],[4,54,24,31,55,25],[11,45,15,31,46,16],[7,146,116,7,147,117],[21,73,45,7,74,46],[1,53,23,37,54,24],[19,45,15,26,46,16],[5,145,115,10,146,116],[19,75,47,10,76,48],[15,54,24,25,55,25],[23,45,15,25,46,16],[13,145,115,3,146,116],[2,74,46,29,75,47],[42,54,24,1,55,25],[23,45,15,28,46,16],[17,145,115],[10,74,46,23,75,47],[10,54,24,35,55,25],[19,45,15,35,46,16],[17,145,115,1,146,116],[14,74,46,21,75,47],[29,54,24,19,55,25],[11,45,15,46,46,16],[13,145,115,6,146,116],[14,74,46,23,75,47],[44,54,24,7,55,25],[59,46,16,1,47,17],[12,151,121,7,152,122],[12,75,47,26,76,48],[39,54,24,14,55,25],[22,45,15,41,46,16],[6,151,121,14,152,122],[6,75,47,34,76,48],[46,54,24,10,55,25],[2,45,15,64,46,16],[17,152,122,4,153,123],[29,74,46,14,75,47],[49,54,24,10,55,25],[24,45,15,46,46,16],[4,152,122,18,153,123],[13,74,46,32,75,47],[48,54,24,14,55,25],[42,45,15,32,46,16],[20,147,117,4,148,118],[40,75,47,7,76,48],[43,54,24,22,55,25],[10,45,15,67,46,16],[19,148,118,6,149,119],[18,75,47,31,76,48],[34,54,24,34,55,25],[20,45,15,61,46,16]];m.getRSBlocks=function(t,e){var n=m.getRsBlockTable(t,e);if(n===void 0)throw new Error("bad rs block @ typeNumber:"+t+"/errorCorrectLevel:"+e);for(var r=n.length/3,i=[],a=0;a<r;a++)for(var o=n[a*3+0],s=n[a*3+1],u=n[a*3+2],l=0;l<o;l++)i.push(new m(s,u));return i};m.getRsBlockTable=function(t,e){switch(e){case w.L:return m.RS_BLOCK_TABLE[(t-1)*4+0];case w.M:return m.RS_BLOCK_TABLE[(t-1)*4+1];case w.Q:return m.RS_BLOCK_TABLE[(t-1)*4+2];case w.H:return m.RS_BLOCK_TABLE[(t-1)*4+3];default:return}};z.exports=m});var e1=E((A1,t1)=>{function j(){this.buffer=[],this.length=0}j.prototype={get:function(t){var e=Math.floor(t/8);return(this.buffer[e]>>>7-t%8&1)==1},put:function(t,e){for(var n=0;n<e;n++)this.putBit((t>>>e-n-1&1)==1)},getLengthInBits:function(){return this.length},putBit:function(t){var e=Math.floor(this.length/8);this.buffer.length<=e&&this.buffer.push(0),t&&(this.buffer[e]|=128>>>this.length%8),this.length++}};t1.exports=j});var f1=E((P1,i1)=>{var u1=U(),B=W(),h1=b(),r1=q(),n1=e1();function T(t,e){this.typeNumber=t,this.errorCorrectLevel=e,this.modules=null,this.moduleCount=0,this.dataCache=null,this.dataList=[]}T.prototype={addData:function(t){var e=new u1(t);this.dataList.push(e),this.dataCache=null},isDark:function(t,e){if(t<0||this.moduleCount<=t||e<0||this.moduleCount<=e)throw new Error(t+","+e);return this.modules[t][e]},getModuleCount:function(){return this.moduleCount},make:function(){if(this.typeNumber<1){var t=1;for(t=1;t<40;t++){for(var e=r1.getRSBlocks(t,this.errorCorrectLevel),n=new n1,r=0,i=0;i<e.length;i++)r+=e[i].dataCount;for(var a=0;a<this.dataList.length;a++){var o=this.dataList[a];n.put(o.mode,4),n.put(o.getLength(),B.getLengthInBits(o.mode,t)),o.write(n)}if(n.getLengthInBits()<=r*8)break}this.typeNumber=t}this.makeImpl(!1,this.getBestMaskPattern())},makeImpl:function(t,e){this.moduleCount=this.typeNumber*4+17,this.modules=new Array(this.moduleCount);for(var n=0;n<this.moduleCount;n++){this.modules[n]=new Array(this.moduleCount);for(var r=0;r<this.moduleCount;r++)this.modules[n][r]=null}this.setupPositionProbePattern(0,0),this.setupPositionProbePattern(this.moduleCount-7,0),this.setupPositionProbePattern(0,this.moduleCount-7),this.setupPositionAdjustPattern(),this.setupTimingPattern(),this.setupTypeInfo(t,e),this.typeNumber>=7&&this.setupTypeNumber(t),this.dataCache===null&&(this.dataCache=T.createData(this.typeNumber,this.errorCorrectLevel,this.dataList)),this.mapData(this.dataCache,e)},setupPositionProbePattern:function(t,e){for(var n=-1;n<=7;n++)if(!(t+n<=-1||this.moduleCount<=t+n))for(var r=-1;r<=7;r++)e+r<=-1||this.moduleCount<=e+r||(0<=n&&n<=6&&(r===0||r===6)||0<=r&&r<=6&&(n===0||n===6)||2<=n&&n<=4&&2<=r&&r<=4?this.modules[t+n][e+r]=!0:this.modules[t+n][e+r]=!1)},getBestMaskPattern:function(){for(var t=0,e=0,n=0;n<8;n++){this.makeImpl(!0,n);var r=B.getLostPoint(this);(n===0||t>r)&&(t=r,e=n)}return e},createMovieClip:function(t,e,n){var r=t.createEmptyMovieClip(e,n),i=1;this.make();for(var a=0;a<this.modules.length;a++)for(var o=a*i,s=0;s<this.modules[a].length;s++){var u=s*i,l=this.modules[a][s];l&&(r.beginFill(0,100),r.moveTo(u,o),r.lineTo(u+i,o),r.lineTo(u+i,o+i),r.lineTo(u,o+i),r.endFill())}return r},setupTimingPattern:function(){for(var t=8;t<this.moduleCount-8;t++)this.modules[t][6]===null&&(this.modules[t][6]=t%2===0);for(var e=8;e<this.moduleCount-8;e++)this.modules[6][e]===null&&(this.modules[6][e]=e%2===0)},setupPositionAdjustPattern:function(){for(var t=B.getPatternPosition(this.typeNumber),e=0;e<t.length;e++)for(var n=0;n<t.length;n++){var r=t[e],i=t[n];if(this.modules[r][i]===null)for(var a=-2;a<=2;a++)for(var o=-2;o<=2;o++)Math.abs(a)===2||Math.abs(o)===2||a===0&&o===0?this.modules[r+a][i+o]=!0:this.modules[r+a][i+o]=!1}},setupTypeNumber:function(t){for(var e=B.getBCHTypeNumber(this.typeNumber),n,r=0;r<18;r++)n=!t&&(e>>r&1)===1,this.modules[Math.floor(r/3)][r%3+this.moduleCount-8-3]=n;for(var i=0;i<18;i++)n=!t&&(e>>i&1)===1,this.modules[i%3+this.moduleCount-8-3][Math.floor(i/3)]=n},setupTypeInfo:function(t,e){for(var n=this.errorCorrectLevel<<3|e,r=B.getBCHTypeInfo(n),i,a=0;a<15;a++)i=!t&&(r>>a&1)===1,a<6?this.modules[a][8]=i:a<8?this.modules[a+1][8]=i:this.modules[this.moduleCount-15+a][8]=i;for(var o=0;o<15;o++)i=!t&&(r>>o&1)===1,o<8?this.modules[8][this.moduleCount-o-1]=i:o<9?this.modules[8][15-o-1+1]=i:this.modules[8][15-o-1]=i;this.modules[this.moduleCount-8][8]=!t},mapData:function(t,e){for(var n=-1,r=this.moduleCount-1,i=7,a=0,o=this.moduleCount-1;o>0;o-=2)for(o===6&&o--;;){for(var s=0;s<2;s++)if(this.modules[r][o-s]===null){var u=!1;a<t.length&&(u=(t[a]>>>i&1)===1);var l=B.getMask(e,r,o-s);l&&(u=!u),this.modules[r][o-s]=u,i--,i===-1&&(a++,i=7)}if(r+=n,r<0||this.moduleCount<=r){r-=n,n=-n;break}}}};T.PAD0=236;T.PAD1=17;T.createData=function(t,e,n){for(var r=r1.getRSBlocks(t,e),i=new n1,a=0;a<n.length;a++){var o=n[a];i.put(o.mode,4),i.put(o.getLength(),B.getLengthInBits(o.mode,t)),o.write(i)}for(var s=0,u=0;u<r.length;u++)s+=r[u].dataCount;if(i.getLengthInBits()>s*8)throw new Error("code length overflow. ("+i.getLengthInBits()+">"+s*8+")");for(i.getLengthInBits()+4<=s*8&&i.put(0,4);i.getLengthInBits()%8!==0;)i.putBit(!1);for(;!(i.getLengthInBits()>=s*8||(i.put(T.PAD0,8),i.getLengthInBits()>=s*8));)i.put(T.PAD1,8);return T.createBytes(i,r)};T.createBytes=function(t,e){for(var n=0,r=0,i=0,a=new Array(e.length),o=new Array(e.length),s=0;s<e.length;s++){var u=e[s].dataCount,l=e[s].totalCount-u;r=Math.max(r,u),i=Math.max(i,l),a[s]=new Array(u);for(var L=0;L<a[s].length;L++)a[s][L]=255&t.buffer[L+n];n+=u;var P=B.getErrorCorrectPolynomial(l),a1=new h1(a[s],P.getLength()-1),O=a1.mod(P);o[s]=new Array(P.getLength()-1);for(var p=0;p<o[s].length;p++){var y=p+O.getLength()-o[s].length;o[s][p]=y>=0?O.get(y):0}}for(var Q=0,C=0;C<e.length;C++)Q+=e[C].totalCount;for(var N=new Array(Q),H=0,D=0;D<r;D++)for(var _=0;_<e.length;_++)D<a[_].length&&(N[H++]=a[_][D]);for(var M=0;M<i;M++)for(var R=0;R<e.length;R++)M<o[R].length&&(N[H++]=o[R][M]);return N};i1.exports=T});return f1();})();
})();
