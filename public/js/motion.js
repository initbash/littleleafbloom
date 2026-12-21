/* Little Leaf Bloom motion: GSAP intro timeline + scroll reveals.
   Elements are hidden by CSS only while <html> has the "motion" class (see head partial). */
(function () {
  var root = document.documentElement;
  if (!root.classList.contains('motion') || !window.gsap) { root.classList.remove('motion'); return; }
  var gsap = window.gsap;
  if (window.ScrollTrigger) gsap.registerPlugin(window.ScrollTrigger);
  var $ = function (s, ctx) { return Array.prototype.slice.call((ctx || document).querySelectorAll(s)); };
  var one = function (s) { return document.querySelector(s); };

  gsap.defaults({ ease: 'power3.out', duration: 0.8 });
  gsap.config({ force3D: true });
  gsap.ticker.lagSmoothing(500, 33);

  /* Builds the canvas version of the hero rainbow. Returns { draw: paused timeline, finish }
     or null when the canvas cannot be used (the static SVG is shown instead). */
  function rainbowCanvas(svg) {
    try {
      var art = svg.parentNode, hero = svg.closest('.hero');
      var chunks = $('.rb-draw', svg), bands = $('g > path', svg);
      if (!chunks.length || !bands.length || !window.Path2D) return null;
      var vb = svg.viewBox.baseVal, sr = svg.getBoundingClientRect(), ar = art.getBoundingClientRect(), hr = hero.getBoundingClientRect();
      var s = Math.min(sr.width / vb.width, sr.height / vb.height);
      var ox = sr.left + (sr.width - vb.width * s) / 2 - vb.x * s, oy = sr.top + (sr.height - vb.height * s) / 2 - vb.y * s;
      // Area actually covered by the bands, clipped to the hero's width.
      var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      bands.forEach(function (p) { var bb = p.getBBox(); x0 = Math.min(x0, bb.x); y0 = Math.min(y0, bb.y); x1 = Math.max(x1, bb.x + bb.width); y1 = Math.max(y1, bb.y + bb.height); });
      var L = Math.max(Math.floor(ox + x0 * s), Math.floor(hr.left)), R = Math.min(Math.ceil(ox + x1 * s), Math.ceil(hr.right));
      var T = Math.floor(oy + y0 * s), B = Math.ceil(oy + y1 * s);
      if (R <= L || B <= T) return null;
      var dpr = Math.min(window.devicePixelRatio || 1, 1.25), W = Math.ceil((R - L) * dpr), H = Math.ceil((B - T) * dpr);
      var cv = document.createElement('canvas'), off = document.createElement('canvas');
      cv.width = off.width = W; cv.height = off.height = H;
      cv.className = 'rainbow-canvas';
      cv.setAttribute('aria-hidden', 'true');
      cv.style.cssText = 'position:absolute;pointer-events:none;left:' + (L - ar.left) + 'px;top:' + (T - ar.top) + 'px;width:' + (R - L) + 'px;height:' + (B - T) + 'px';
      var ctx = cv.getContext('2d'), octx = off.getContext('2d');
      var m = [dpr * s, 0, 0, dpr * s, dpr * (ox - L), dpr * (oy - T)];
      octx.setTransform.apply(octx, m);
      bands.forEach(function (p) { octx.fillStyle = p.getAttribute('fill'); octx.fill(new Path2D(p.getAttribute('d'))); });

      // Pieces already left of the screen edge start fully drawn.
      var parts = chunks.map(function (p) {
        var bb = p.getBBox();
        return { path: new Path2D(p.getAttribute('d')), w: parseFloat(p.getAttribute('stroke-width')), len: p.getTotalLength(),
                 o: ox + (bb.x + bb.width) * s > 0 ? 1 : 0, weight: parseFloat(p.getAttribute('data-len')) || 1 };
      });
      function render() {
        ctx.globalCompositeOperation = 'source-over';
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, W, H);
        ctx.setTransform.apply(ctx, m);
        ctx.strokeStyle = '#fff'; ctx.lineCap = 'butt'; ctx.lineJoin = 'round';
        parts.forEach(function (c) {
          if (c.o >= 1) return;
          ctx.lineWidth = c.w;
          if (c.o > 0) { ctx.setLineDash([c.len, c.len * 2]); ctx.lineDashOffset = c.o * c.len; } else ctx.setLineDash([]);
          ctx.stroke(c.path);
        });
        ctx.globalCompositeOperation = 'source-in';
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(off, 0, 0);
      }
      var todo = parts.filter(function (c) { return c.o > 0; });
      var total = todo.reduce(function (t, c) { return t + c.weight; }, 0);
      var draw = gsap.timeline({ paused: true, onUpdate: render });
      todo.forEach(function (c) { draw.to(c, { o: 0, duration: c.weight / total, ease: 'none' }); });

      svg.style.visibility = 'hidden';
      art.insertBefore(cv, svg.nextSibling);
      render();
      var done = false;
      function finish() {
        if (done) return; done = true;
        window.removeEventListener('resize', finish);
        draw.progress(1);
        chunks.forEach(function (p) { p.style.strokeDashoffset = '0'; });
        svg.style.visibility = '';
        requestAnimationFrame(function () { cv.remove(); });
      }
      return { draw: draw, finish: finish };
    } catch (e) { return null; }
  }

  /* ---------- header ---------- */
  var head = gsap.timeline();
  var annEl = one('#announce');
  if (annEl && !annEl.hidden) head.fromTo(annEl, { autoAlpha: 0, yPercent: -100 }, { autoAlpha: 1, yPercent: 0, duration: 0.6, ease: 'power3.out', clearProps: 'transform' }, 0);
  head.fromTo('.site-header .brand', { autoAlpha: 0, y: -18 }, { autoAlpha: 1, y: 0, duration: 0.7, clearProps: 'transform' })
      .fromTo('.main-nav .pill', { autoAlpha: 0, y: -16 }, { autoAlpha: 1, y: 0, duration: 0.6, stagger: 0.06, ease: 'back.out(2)', clearProps: 'transform' }, 0.08)
      .fromTo('.header-icons > *', { autoAlpha: 0, scale: 0.6 }, { autoAlpha: 1, scale: 1, duration: 0.5, stagger: 0.07, ease: 'back.out(2.5)', clearProps: 'transform' }, 0.25);

  /* ---------- home hero ---------- */
  var hero = one('.hero');
  if (hero) {
    var tl = gsap.timeline({ delay: 0.15 });

    // stars pop in at random, then twinkle forever (CSS)
    var stars = $('.hero-stars .star');
    gsap.set(stars, { xPercent: -50, yPercent: -50 });
    tl.fromTo(stars, { autoAlpha: 0, scale: 0 }, {
      autoAlpha: function (i, el) { return parseFloat(getComputedStyle(el).getPropertyValue('--o')) || 0.6; },
      scale: 1, duration: 0.6, ease: 'back.out(3)', stagger: { each: 0.025, from: 'random' }
    }, 0);

    tl.fromTo('[data-intro="welcome"]', { autoAlpha: 0, y: 24 }, { autoAlpha: 1, y: 0, duration: 0.9 }, 0.1)
      .fromTo('.hero h1 .word', { autoAlpha: 0, y: 90, rotation: 6, transformOrigin: '0% 100%' }, { autoAlpha: 1, y: 0, rotation: 0, duration: 1, stagger: 0.12, ease: 'back.out(1.6)' }, 0.25)
      .fromTo('[data-intro="title"]', { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.01 }, 0.25);

    var wave = one('.hero h1 .leaf svg path');
    if (wave) {
      var len = wave.getTotalLength();
      gsap.set(wave, { strokeDasharray: len, strokeDashoffset: len });
      tl.to(wave, { strokeDashoffset: 0, duration: 0.9, ease: 'power2.inOut' }, 0.85);
    }
    tl.fromTo('.gold-spark', { autoAlpha: 0, scale: 0, rotation: -120 }, { autoAlpha: 1, scale: 1, rotation: 0, duration: 0.8, stagger: 0.1, ease: 'back.out(2.2)' }, 0.9)
      .fromTo('[data-intro="tagline"]', { autoAlpha: 0, y: 20 }, { autoAlpha: 1, y: 0, duration: 0.8 }, 0.8)
      .fromTo('[data-intro="side"] p', { autoAlpha: 0, y: 30 }, { autoAlpha: 1, y: 0, duration: 0.8 }, 1.0)
      .fromTo('[data-intro="side"] .btn', { autoAlpha: 0, y: 24 }, { autoAlpha: 1, y: 0, duration: 0.7, stagger: 0.1, ease: 'back.out(2)', clearProps: 'transform' }, 1.15)
      .fromTo('[data-intro="side"]', { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.01 }, 1.0);

    // Rainbow: drawn on a <canvas> during the intro (an animated SVG mask re-rasterises the
    // whole rainbow every frame and stutters), then swapped back to the static SVG.
    var rbSvg = one('.hero .rainbow');
    if (rbSvg) {
      var rb = rainbowCanvas(rbSvg);
      if (rb) {
        tl.to(rb.draw, { progress: 1, duration: 2.3, ease: 'power2.inOut' }, 0.35)
          .add(rb.finish, 2.7);
        window.addEventListener('resize', rb.finish);
      } else {
        $('.rb-draw').forEach(function (p) { p.style.strokeDashoffset = '0'; });
      }
    }

    var mascots = one('.hero-mascots');
    if (mascots) {
      tl.fromTo(mascots, { autoAlpha: 0, y: 70, scale: 0.86, transformOrigin: '50% 100%' }, { autoAlpha: 1, y: 0, scale: 1, duration: 1.1, ease: 'back.out(1.5)' }, 2.05)
        .add(function () {
          gsap.to(mascots, { y: -10, duration: 2.6, ease: 'sine.inOut', yoyo: true, repeat: -1 });
        });
    }
  }

  /* ---------- inner page hero ---------- */
  if (one('.page-hero')) {
    gsap.timeline({ delay: 0.1 })
      .fromTo('.page-hero h1', { autoAlpha: 0, y: 40 }, { autoAlpha: 1, y: 0, duration: 0.9, ease: 'back.out(1.6)' })
      .fromTo('.page-hero p', { autoAlpha: 0, y: 20 }, { autoAlpha: 1, y: 0, duration: 0.7 }, 0.2)
      .fromTo('.page-hero .sparkle', { autoAlpha: 0, scale: 0 }, { autoAlpha: 1, scale: 1, duration: 0.6, stagger: 0.1, ease: 'back.out(3)' }, 0.1);
  }

  /* ---------- scroll reveals ---------- */
  if (!window.ScrollTrigger) { root.classList.remove('motion'); return; }
  var ST = window.ScrollTrigger;

  function reveal(selector, from, opts) {
    var els = $(selector);
    if (!els.length) return;
    ST.batch(els, {
      start: (opts && opts.start) || 'top 92%',
      once: true,
      onEnter: function (batch) {
        gsap.fromTo(batch, from, Object.assign({
          autoAlpha: 1, x: 0, y: 0, scale: 1, rotation: 0,
          duration: 0.9, stagger: 0.12, ease: 'power3.out', clearProps: 'transform'
        }, opts && opts.to));
      }
    });
  }

  reveal('.ghost-heading .ghost', { autoAlpha: 0, scale: 0.92, y: 30 }, { to: { duration: 1.2 } });
  reveal('.ghost-heading h2, .how h2, h2.sub', { autoAlpha: 0, y: 40 }, { to: { ease: 'back.out(1.7)' } });
  reveal('.format-card', { autoAlpha: 0, y: 80, rotation: -4 }, { to: { rotation: 0, ease: 'back.out(1.4)', duration: 1, stagger: 0.14 } });
  reveal('.product-card', { autoAlpha: 0, y: 70, scale: 0.94 }, { to: { ease: 'back.out(1.5)', stagger: 0.1 } });
  reveal('.step', { autoAlpha: 0, y: 70, rotation: 3 }, { to: { ease: 'back.out(1.5)', stagger: 0.14 } });
  reveal('.footer-top > *', { autoAlpha: 0, y: 40 }, { to: { stagger: 0.1 } });
  reveal('.page .card, .lib-item, .cart-line, .product-cover, .product-info > *, .prose > *, .toolbar, .empty', { autoAlpha: 0, y: 36 }, { to: { stagger: 0.06, duration: 0.8 } });
  reveal('.section .doodle, .section .sparkle, .how .doodle', { autoAlpha: 0, scale: 0.4, rotation: -30 }, { to: { ease: 'back.out(3)', stagger: 0.08 } });

  // Footer scene: bird glides in, then everything floats gently.
  var bird = one('.footer-scene .bird');
  if (bird) {
    gsap.fromTo(bird, { autoAlpha: 0, x: -260, y: 90, rotation: -14 }, {
      autoAlpha: 1, x: 0, y: 0, rotation: 0, duration: 2.2, ease: 'power2.out',
      scrollTrigger: { trigger: '.footer-scene', start: 'top 85%', once: true },
      onComplete: function () { gsap.to(bird, { y: -12, rotation: 3, duration: 2.4, ease: 'sine.inOut', yoyo: true, repeat: -1 }); }
    });
  }
  $('.footer-scene .cloud').forEach(function (c, i) {
    var dir = i % 2 ? 1 : -1, op = parseFloat(getComputedStyle(c).opacity) || 1;
    gsap.fromTo(c, { autoAlpha: 0, x: dir * 80 }, {
      autoAlpha: op, x: 0, duration: 1.6, ease: 'power2.out',
      scrollTrigger: { trigger: '.footer-scene', start: 'top 90%', once: true },
      onComplete: function () { gsap.to(c, { x: dir * -(24 + (i % 3) * 10), duration: 7 + (i % 4) * 2.5, ease: 'sine.inOut', yoyo: true, repeat: -1 }); }
    });
  });

  window.addEventListener('load', function () { ST.refresh(); });
})();
