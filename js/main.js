(() => {
  'use strict';

  /* ---------- Config ---------- */
  const FRAME_COUNT = 201;                       // f_001.webp … f_201.webp in each set
  const FRAME_DIRS = { v: 'assets/frames', h: 'assets/frames-h' };   // v = vertical (phones), h = horizontal (desktop)
  const WIDE_MQ = window.matchMedia('(min-aspect-ratio: 1/1) and (min-width: 700px)');

  /* Request form: submissions go to the Cloudflare Worker (worker/worker.js) which forwards them to Telegram.
     On the Cloudflare-hosted site (*.workers.dev) this is the same-origin /api/request. On any other host
     (GitHub Pages, the custom domain) set REMOTE_ENDPOINT to the Worker's full URL, e.g.
     'https://concierge.<account>.workers.dev/api/request'. While it is empty the form falls back to
     opening a pre-filled email to FALLBACK_EMAIL. */
  const REMOTE_ENDPOINT = 'https://concierge.stastrotskymedia.workers.dev/api/request';
  const FORM_ENDPOINT = location.hostname.endsWith('workers.dev') ? '/api/request' : REMOTE_ENDPOINT;
  const FALLBACK_EMAIL = 'hello@example.com';
  const EASE = 0.14;                             // scroll smoothing (0..1, higher = snappier)

  const hero = document.getElementById('hero');
  const canvas = document.getElementById('canvas');
  const ctx = canvas.getContext('2d', { alpha: false });
  const beats = [...document.querySelectorAll('.beat')];
  const cue = document.getElementById('cue');
  const fab = document.getElementById('fab');
  const requestEl = document.getElementById('request');
  const modelEl = document.getElementById('model');
  const loader = document.getElementById('loader');
  const loaderBar = document.getElementById('loaderBar');

  document.getElementById('year').textContent = new Date().getFullYear();

  /* ---------- Frame loading (first frame instantly, rest progressively) ---------- */
  const framesBy = { v: new Array(FRAME_COUNT), h: new Array(FRAME_COUNT) };
  const started = { v: false, h: false };
  let mode = WIDE_MQ.matches ? 'h' : 'v';
  let frames = framesBy[mode];
  let loaded = 0;
  let ready = false;

  /* The intro loader stays up until EVERYTHING for the current layout is in: every scroll frame,
     every section image (decoded), and the fonts - so the page is fully ready when it opens. */
  const sectionImgs = [...document.querySelectorAll('.panel__img, .feature__img')];
  let imgsDone = 0;
  let framesDone = 0;
  let fontsDone = false;
  const TOTAL = FRAME_COUNT + sectionImgs.length + 1;

  function finishLoader() {
    if (ready) return;
    ready = true;
    loaderBar.style.width = '100%';
    needsDraw = true;
    setTimeout(() => loader.classList.add('is-done'), 150);
  }
  function progress() {
    const done = framesDone + imgsDone + (fontsDone ? 1 : 0);
    loaderBar.style.width = Math.min(100, (done / TOTAL) * 100) + '%';
    if (done >= TOTAL) finishLoader();
  }
  function markLoaded(set) {
    loaded++;
    if (set === mode) { framesDone++; progress(); }
    if (loaded === 1) needsDraw = true;
  }

  sectionImgs.forEach(img => {
    img.loading = 'eager';
    const fin = () => { imgsDone++; progress(); };
    const settle = () => (img.decode ? img.decode().catch(() => {}) : Promise.resolve()).then(fin);
    if (img.complete && img.naturalWidth) settle();
    else { img.addEventListener('load', settle, { once: true }); img.addEventListener('error', fin, { once: true }); }
  });
  (document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve())
    .then(() => { fontsDone = true; progress(); });

  function loadFrame(set, i) {
    return new Promise(resolve => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => { framesBy[set][i] = img; markLoaded(set); resolve(); };
      img.onerror = () => { if (set === mode) { framesDone++; progress(); } resolve(); };
      img.src = `${FRAME_DIRS[set]}/f_${String(i + 1).padStart(3, '0')}.webp`;
    });
  }

  async function loadAll(set) {
    if (started[set]) return;
    started[set] = true;
    const fr = framesBy[set];
    await loadFrame(set, 0);
    // spread loading so scrubbing works early at any position: coarse pass, then fill in
    const order = [];
    const seen = new Set();
    for (const step of [16, 8, 4, 2, 1]) {
      for (let i = 0; i < FRAME_COUNT; i += step) if (!seen.has(i)) { seen.add(i); order.push(i); }
    }
    const queue = order.filter(i => !fr[i]);
    const workers = Array.from({ length: 6 }, async () => {
      while (queue.length) await loadFrame(set, queue.shift());
    });
    await Promise.all(workers);
  }

  // safety: never trap the user behind the loader
  setTimeout(finishLoader, 25000);

  /* ---------- Canvas drawing ---------- */
  let cw = 0, ch = 0, needsDraw = true, lastDrawn = -1;

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    cw = canvas.clientWidth;
    ch = canvas.clientHeight;
    canvas.width = Math.round(cw * dpr);
    canvas.height = Math.round(ch * dpr);
    needsDraw = true;
  }

  function nearestLoaded(idx) {
    if (frames[idx]) return frames[idx];
    for (let d = 1; d < FRAME_COUNT; d++) {
      if (frames[idx - d]) return frames[idx - d];
      if (frames[idx + d]) return frames[idx + d];
    }
    return null;
  }

  function draw(idx) {
    const img = nearestLoaded(idx);
    if (!img) return;
    const W = canvas.width, H = canvas.height;
    const ir = img.naturalWidth / img.naturalHeight;
    const cr = W / H;
    let w, h;
    // cover: fill the screen, cropping the overflow (sides on phones, top/bottom on 16:10 screens)
    if (cr > ir) { w = W; h = W / ir; } else { h = H; w = H * ir; }
    const x = (W - w) / 2, y = (H - h) / 2;
    ctx.fillStyle = '#0a0506';
    ctx.fillRect(0, 0, W, H);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, x, y, w, h);
  }

  /* ---------- Scroll → progress ---------- */
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const smooth = t => t * t * (3 - 2 * t);
  let target = 0, current = 0;

  function readScroll() {
    const rect = hero.getBoundingClientRect();
    const total = hero.offsetHeight - window.innerHeight;
    target = clamp(-rect.top / total);
  }

  function updateBeats(p) {
    const FADE = 0.045;
    for (const el of beats) {
      const s = parseFloat(el.dataset.start), e = parseFloat(el.dataset.end);
      const hold = el.hasAttribute('data-hold');
      let o = s <= 0 ? 1 : smooth(clamp((p - s) / FADE));
      if (!hold) o *= 1 - smooth(clamp((p - (e - FADE)) / FADE));
      el.style.opacity = o.toFixed(3);
      el.style.transform = `translateY(${((1 - o) * 14).toFixed(1)}px)`;
    }
    cue.style.opacity = (1 - clamp(p / 0.04)).toFixed(2);
    const vh = window.innerHeight;
    const over = el => { const r = el.getBoundingClientRect(); return r.top < vh * 0.7 && r.bottom > vh * 0.3; };
    fab.classList.toggle('is-on', (p > 0.97 || hero.getBoundingClientRect().bottom < 0) && !over(requestEl) && !over(modelEl));
  }

  /* ---------- Service panels + parallax ---------- */
  const panels = [...document.querySelectorAll('.panel')];
  const parallaxEls = [...document.querySelectorAll('[data-parallax]')];

  function updatePanels() {
    const vh = window.innerHeight;
    panels.forEach((el, i) => {
      const top = el.getBoundingClientRect().top;
      if (top > vh * 1.2) return;
      const enter = clamp(1 - top / vh);                         // 0 → 1 while sliding in
      const next = panels[i + 1];
      const cover = next ? clamp(1 - next.getBoundingClientRect().top / vh) : 0;
      const t = smooth(clamp((enter - 0.4) / 0.5));
      el.style.setProperty('--to', (t * (1 - cover * 1.4 > 0 ? 1 - cover * 1.4 : 0)).toFixed(3));
      el.style.setProperty('--ty', ((1 - t) * 26).toFixed(1) + 'px');
      el.style.setProperty('--dim', (cover * 0.8).toFixed(3));
      el.style.setProperty('--sc', (1.09 - 0.09 * enter + cover * 0.05).toFixed(4));
    });
    parallaxEls.forEach(el => {
      const r = el.parentElement.getBoundingClientRect();
      if (r.bottom < -100 || r.top > vh + 100) return;
      const off = (r.top + r.height / 2 - vh / 2) * -0.1;
      el.style.setProperty('--py', off.toFixed(1) + 'px');
    });
  }

  function tick() {
    current += (target - current) * EASE;
    if (Math.abs(target - current) < 0.0002) current = target;
    const idx = Math.round(clamp(current) * (FRAME_COUNT - 1));
    if (idx !== lastDrawn || needsDraw) {
      draw(idx);
      lastDrawn = idx;
      needsDraw = false;
    }
    updateBeats(current);
    updatePanels();
    requestAnimationFrame(tick);
  }

  window.addEventListener('scroll', readScroll, { passive: true });
  window.addEventListener('resize', () => { switchMode(); resize(); readScroll(); });
  window.addEventListener('orientationchange', () => setTimeout(() => { switchMode(); resize(); readScroll(); }, 250));

  function switchMode() {
    const next = WIDE_MQ.matches ? 'h' : 'v';
    if (next === mode) return;
    mode = next;
    frames = framesBy[mode];
    framesDone = frames.filter(Boolean).length;
    needsDraw = true;
    loadAll(mode);
    progress();
  }

  resize();
  readScroll();
  current = target;
  requestAnimationFrame(tick);
  loadAll(mode);

  /* ---------- Request modal ---------- */
  const modal = document.getElementById('modal');
  const form = document.getElementById('requestForm');
  const done = document.getElementById('formDone');
  const doneText = document.getElementById('doneText');
  const submitBtn = document.getElementById('submitBtn');
  const formError = document.getElementById('formError');
  const fName = form.elements.name, fInterest = form.elements.interest, fDetails = form.elements.details;
  const fContact = form.elements.contact;
  const detailsField = form.querySelector('[data-field="details"]');
  const contactField = form.querySelector('[data-field="contact"]');
  const contactLabel = document.getElementById('contactLabel');
  let lastFocus = null;
  const panelEl = modal.querySelector('.modal__panel');
  const vv = window.visualViewport;

  /* Keep the modal inside the *visible* viewport: on phones the on-screen keyboard shrinks the visual
     viewport but not the layout viewport, which used to hide the field being typed in. */
  function fitModal() {
    if (!vv) return;
    modal.style.setProperty('--vvh', vv.height + 'px');
    modal.style.setProperty('--vvt', vv.offsetTop + 'px');
    modal.classList.toggle('kb', window.innerHeight - vv.height - vv.offsetTop > 120);
  }
  function revealField(el) {
    const f = el && el.closest && el.closest('.field');
    if (!f || modal.hidden) return;
    // wait for the keyboard animation, then scroll the panel so the field sits in the upper-middle
    [260, 600].forEach(ms => setTimeout(() => {
      const pr = panelEl.getBoundingClientRect(), fr = f.getBoundingClientRect();
      const visibleH = pr.height;
      const want = pr.top + visibleH * 0.28;               // where the field's top should land
      panelEl.scrollBy({ top: fr.top - want, behavior: 'smooth' });
    }, ms));
  }
  if (vv) { vv.addEventListener('resize', fitModal); vv.addEventListener('scroll', fitModal); }
  modal.addEventListener('focusin', e => { if (e.target.matches('input:not([type=radio]), select, textarea')) revealField(e.target); });

  const METHODS = {
    phone:    { label: 'Phone number',      type: 'tel',   mode: 'tel',   ac: 'tel',   ph: '+1 555 123 4567' },
    whatsapp: { label: 'WhatsApp number',   type: 'tel',   mode: 'tel',   ac: 'tel',   ph: '+1 555 123 4567' },
    telegram: { label: 'Telegram username', type: 'text',  mode: 'text',  ac: 'off',   ph: '@username' },
    email:    { label: 'Email address',     type: 'email', mode: 'email', ac: 'email', ph: 'name@example.com' }
  };

  function setErr(name, msg) {
    const f = form.querySelector(`[data-field="${name}"]`);
    if (!f) return;
    f.classList.toggle('has-error', !!msg);
    f.querySelector('.err').textContent = msg || '';
  }

  function openModal() {
    lastFocus = document.activeElement;
    modal.hidden = false;
    fitModal();
    document.documentElement.classList.add('modal-open');
    requestAnimationFrame(() => modal.classList.add('is-open'));
    setTimeout(() => { if (!done.hidden) return; fName.focus({ preventScroll: true }); }, 350);
  }

  function closeModal() {
    modal.classList.remove('is-open');
    document.documentElement.classList.remove('modal-open');
    setTimeout(() => {
      modal.hidden = true;
      if (!done.hidden) { done.hidden = true; form.hidden = false; form.reset(); syncMethod(); syncInterest(); }
    }, 350);
    if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
  }

  function syncInterest() {
    const other = fInterest.value === 'Other';
    detailsField.hidden = !other;
    if (!other) setErr('details', '');
  }

  function syncMethod() {
    const m = form.elements.method.value;
    const cfg = METHODS[m];
    contactField.hidden = !cfg;
    if (!cfg) return;
    contactLabel.textContent = cfg.label;
    fContact.type = cfg.type;
    fContact.inputMode = cfg.mode;
    fContact.autocomplete = cfg.ac;
    fContact.placeholder = cfg.ph;
    fContact.value = '';
    setErr('contact', '');
    if (modal.classList.contains('is-open')) fContact.focus({ preventScroll: true });
  }

  function validate() {
    let ok = true;
    const name = fName.value.trim();
    if (name.length < 2) { setErr('name', 'Please enter your name'); ok = false; } else setErr('name', '');
    if (!fInterest.value) { setErr('interest', 'Please choose an option'); ok = false; } else setErr('interest', '');
    if (fInterest.value === 'Other' && fDetails.value.trim().length < 3) { setErr('details', 'Tell us a little about your request'); ok = false; } else setErr('details', '');
    const m = form.elements.method.value;
    if (!m) { setErr('method', 'Please choose how to reach you'); ok = false; } else {
      setErr('method', '');
      let v = fContact.value.trim(), msg = '';
      if (m === 'phone' || m === 'whatsapp') {
        const digits = v.replace(/\D/g, '');
        if (!/^[+\d\s().-]+$/.test(v) || digits.length < 7 || digits.length > 15) msg = 'Enter a valid phone number, e.g. +1 555 123 4567';
      } else if (m === 'telegram') {
        if (v && v[0] !== '@') { v = '@' + v; fContact.value = v; }
        if (!/^@[A-Za-z0-9_]{5,32}$/.test(v)) msg = 'Enter your Telegram username, e.g. @username';
      } else if (m === 'email') {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) msg = 'Enter a valid email address';
      }
      setErr('contact', msg);
      if (msg) ok = false;
    }
    return ok;
  }

  function showDone(text) {
    if (text) doneText.textContent = text;
    form.hidden = true;
    done.hidden = false;
  }

  async function submitForm(e) {
    e.preventDefault();
    formError.hidden = true;
    if (!validate()) {
      const first = form.querySelector('.has-error input, .has-error select, .has-error textarea');
      if (first) first.focus({ preventScroll: false });
      return;
    }
    if (form.elements.company.value) { showDone(); return; }          // honeypot: silently drop bots
    const data = {
      name: fName.value.trim(),
      interest: fInterest.value,
      details: fInterest.value === 'Other' ? fDetails.value.trim() : '',
      contact_method: form.elements.method.value,
      contact: fContact.value.trim(),
      page: location.href,
      sent_at: new Date().toISOString()
    };
    if (!FORM_ENDPOINT) {
      const body = [`Name: ${data.name}`, `Interested in: ${data.interest}`, data.details && `Details: ${data.details}`,
        `Contact via ${data.contact_method}: ${data.contact}`].filter(Boolean).join('\n');
      location.href = `mailto:${FALLBACK_EMAIL}?subject=${encodeURIComponent('Request — ' + data.interest)}&body=${encodeURIComponent(body)}`;
      showDone('Your email app should now open with your request ready to send. Please press send to complete it.');
      return;
    }
    submitBtn.disabled = true;
    submitBtn.classList.add('is-loading');
    try {
      const res = await fetch(FORM_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify(data)
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      showDone();
    } catch (err) {
      formError.textContent = 'We could not send your request. Please try again in a moment.';
      formError.hidden = false;
    } finally {
      submitBtn.disabled = false;
      submitBtn.classList.remove('is-loading');
    }
  }

  document.querySelectorAll('[data-open-request]').forEach(a => a.addEventListener('click', e => { e.preventDefault(); openModal(); }));
  modal.querySelectorAll('[data-close]').forEach(el => el.addEventListener('click', closeModal));
  fInterest.addEventListener('change', () => { syncInterest(); setErr('interest', ''); });
  form.querySelectorAll('input[name="method"]').forEach(r => r.addEventListener('change', () => { setErr('method', ''); syncMethod(); }));
  form.addEventListener('input', e => { const f = e.target.closest('[data-field]'); if (f && f.classList.contains('has-error')) setErr(f.dataset.field, ''); });
  form.addEventListener('submit', submitForm);

  document.addEventListener('keydown', e => {
    if (modal.hidden) return;
    if (e.key === 'Escape') { closeModal(); return; }
    if (e.key !== 'Tab') return;
    const f = [...modal.querySelectorAll('button, input, select, textarea, a[href]')].filter(el => !el.disabled && el.offsetParent !== null && !el.classList.contains('hp'));
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });

  /* ---------- Reveal on scroll ---------- */
  const io = new IntersectionObserver(entries => {
    entries.forEach(en => {
      if (en.isIntersecting) { en.target.classList.add('is-in'); io.unobserve(en.target); }
    });
  }, { threshold: 0.15, rootMargin: '0px 0px -6% 0px' });
  document.querySelectorAll('.reveal').forEach((el, i) => {
    el.style.transitionDelay = (i % 3) * 70 + 'ms';
    io.observe(el);
  });
})();
