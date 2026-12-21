(function () {
  var csrf = document.querySelector('meta[name="csrf-token"]');
  csrf = csrf ? csrf.content : '';

  // Mobile nav
  var toggle = document.getElementById('nav-toggle');
  var nav = document.getElementById('main-nav');
  // Mobile nav: the panel grows open and the links drop in one after another (GSAP);
  // without GSAP it simply shows and hides.
  if (toggle && nav) {
    var pills = nav.querySelectorAll('.pill');
    var isOpen = false;
    var setOpen = function (open) {
      if (open === isOpen) return;
      isOpen = open;
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      toggle.classList.toggle('is-open', open);
      var g = window.gsap;
      if (!g) { nav.classList.toggle('open', open); return; }
      g.killTweensOf(nav); g.killTweensOf(pills);
      if (open) {
        nav.classList.add('open');
        g.fromTo(nav, { height: 0, paddingTop: 0, paddingBottom: 0 },
          { height: 'auto', paddingTop: 16, paddingBottom: 22, duration: 0.5, ease: 'power3.out', clearProps: 'height,paddingTop,paddingBottom' });
        g.fromTo(pills, { autoAlpha: 0, y: -16, scale: 0.92 },
          { autoAlpha: 1, y: 0, scale: 1, duration: 0.45, stagger: 0.05, delay: 0.06, ease: 'back.out(1.8)', clearProps: 'transform' });
      } else {
        g.to(pills, { autoAlpha: 0, y: -10, duration: 0.2, stagger: { each: 0.03, from: 'end' }, ease: 'power2.in' });
        g.to(nav, { height: 0, paddingTop: 0, paddingBottom: 0, duration: 0.38, delay: 0.1, ease: 'power3.inOut',
          onComplete: function () {
            nav.classList.remove('open');
            g.set(nav, { clearProps: 'height,paddingTop,paddingBottom' });
            g.set(pills, { clearProps: 'opacity,visibility,transform' });
          } });
      }
    };
    toggle.addEventListener('click', function () { setOpen(!isOpen); });
    document.addEventListener('click', function (e) { if (isOpen && !nav.contains(e.target) && !toggle.contains(e.target)) setOpen(false); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && isOpen) { setOpen(false); toggle.focus(); } });
    window.addEventListener('resize', function () {
      if (isOpen && window.innerWidth > 900) { isOpen = false; toggle.classList.remove('is-open'); toggle.setAttribute('aria-expanded', 'false'); nav.classList.remove('open'); if (window.gsap) window.gsap.set([nav, pills], { clearProps: 'all' }); }
    });
  }

  // Announcement banner: hidden until the admin changes it.
  var ann = document.getElementById('announce');
  if (ann) {
    var close = ann.querySelector('.announce-close');
    if (close) close.addEventListener('click', function () {
      try { localStorage.setItem('llb-announce-hidden', ann.getAttribute('data-key')); } catch (e) {}
      if (window.gsap) window.gsap.to(ann, { height: 0, paddingTop: 0, paddingBottom: 0, autoAlpha: 0, duration: 0.35, ease: 'power2.inOut', onComplete: function () { ann.hidden = true; } });
      else ann.hidden = true;
    });
  }

  document.querySelectorAll('select[data-autosubmit]').forEach(function (s) {
    s.addEventListener('change', function () { s.form.submit(); });
  });

  // Search popover
  var st = document.getElementById('search-toggle');
  var sp = document.getElementById('search-pop');
  if (st && sp) {
    st.addEventListener('click', function () {
      var open = sp.classList.toggle('open');
      st.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) sp.querySelector('input').focus();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && sp.classList.contains('open')) { sp.classList.remove('open'); st.setAttribute('aria-expanded', 'false'); st.focus(); }
    });
  }

  // Toast
  var toast = document.getElementById('toast'), tt;
  function showToast(html) {
    if (!toast) return;
    toast.innerHTML = html;
    toast.classList.add('show');
    clearTimeout(tt);
    tt = setTimeout(function () { toast.classList.remove('show'); }, 3200);
  }

  // Add to cart without leaving the page
  document.addEventListener('submit', function (e) {
    var form = e.target;
    if (!form.hasAttribute('data-add-to-cart') || !window.fetch) return;
    e.preventDefault();
    var btn = form.querySelector('button');
    if (btn) btn.disabled = true;
    fetch('/cart/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json', 'X-CSRF-Token': csrf, 'X-Requested-With': 'XMLHttpRequest' },
      body: new URLSearchParams(new FormData(form)).toString(),
      credentials: 'same-origin'
    }).then(function (r) { return r.json(); }).then(function (data) {
      if (!data.ok) { showToast(data.error || 'Could not add that item.'); return; }
      document.querySelectorAll('[data-cart-count]').forEach(function (el) { el.textContent = data.count; el.hidden = !data.count; });
      showToast('Added to cart <a href="/cart">View cart</a>');
      if (window.gsap) window.gsap.fromTo('[data-cart-count]', { scale: 1.8 }, { scale: 1, duration: 0.6, ease: 'back.out(3)' });
      if (btn) btn.textContent = 'In Cart ✓';
    }).catch(function () { form.submit(); }).finally(function () { if (btn) btn.disabled = false; });
  });
})();
