(() => {
  'use strict';

  /* ---------- Config ---------- */
  const FRAME_COUNT = 201;                       // assets/frames/f_001.webp … f_201.webp
  const FRAME_PATH = i => `assets/frames/f_${String(i + 1).padStart(3, '0')}.webp`;
  const EASE = 0.14;                             // scroll smoothing (0..1, higher = snappier)
  const READY_FRAMES = 24;                       // hide loader once this many frames are in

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
  const frames = new Array(FRAME_COUNT);
  let loaded = 0;
  let ready = false;

  function markLoaded() {
    loaded++;
    loaderBar.style.width = Math.min(100, (loaded / READY_FRAMES) * 100) + '%';
    if (!ready && loaded >= READY_FRAMES) {
      ready = true;
      loader.classList.add('is-done');
    }
    if (loaded === 1) needsDraw = true;
  }

  function loadFrame(i) {
    return new Promise(resolve => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => { frames[i] = img; markLoaded(); resolve(); };
      img.onerror = () => resolve();
      img.src = FRAME_PATH(i);
    });
  }

  async function loadAll() {
    await loadFrame(0);
    // spread loading so scrubbing works early at any position: coarse pass, then fill in
    const order = [];
    const seen = new Set();
    for (const step of [16, 8, 4, 2, 1]) {
      for (let i = 0; i < FRAME_COUNT; i += step) if (!seen.has(i)) { seen.add(i); order.push(i); }
    }
    const queue = order.filter(i => !frames[i]);
    const workers = Array.from({ length: 6 }, async () => {
      while (queue.length) await loadFrame(queue.shift());
    });
    await Promise.all(workers);
  }

  // safety: never trap the user behind the loader
  setTimeout(() => { if (!ready) { ready = true; loader.classList.add('is-done'); } }, 4500);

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
    let w, h;
    // always fit the frame's full height: phones crop a little at the sides, wide screens show it centred
    h = H; w = H * ir;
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
  window.addEventListener('resize', () => { resize(); readScroll(); });
  window.addEventListener('orientationchange', () => setTimeout(() => { resize(); readScroll(); }, 250));

  resize();
  readScroll();
  current = target;
  requestAnimationFrame(tick);
  loadAll();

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
