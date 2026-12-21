(function () {
  // Confirm destructive actions.
  document.querySelectorAll('form[data-confirm]').forEach(function (f) {
    f.addEventListener('submit', function (e) {
      if (!window.confirm(f.getAttribute('data-confirm'))) e.preventDefault();
    });
  });

  // Show bundle picker only for bundles.
  var cat = document.getElementById('category');
  var bundle = document.getElementById('bundle-card');
  if (cat && bundle) cat.addEventListener('change', function () { bundle.hidden = cat.value !== 'bundle'; });

  // Upload progress for large product files.
  var form = document.getElementById('product-form');
  if (form && window.XMLHttpRequest && window.FormData) {
    form.addEventListener('submit', function (e) {
      var hasFiles = Array.prototype.some.call(form.querySelectorAll('input[type=file]'), function (i) { return i.files && i.files.length; });
      if (!hasFiles) return;
      e.preventDefault();
      var bar = document.getElementById('upload-progress');
      var status = document.getElementById('upload-status');
      var btn = form.querySelector('button[type=submit]');
      btn.disabled = true;
      bar.style.display = 'block';
      var xhr = new XMLHttpRequest();
      xhr.open('POST', form.action);
      xhr.upload.onprogress = function (ev) {
        if (!ev.lengthComputable) return;
        var pct = Math.round(ev.loaded / ev.total * 100);
        bar.firstElementChild.style.width = pct + '%';
        status.textContent = 'Uploading… ' + pct + '%';
      };
      xhr.onload = function () {
        if (xhr.status >= 400) { document.open(); document.write(xhr.responseText); document.close(); return; }
        window.location.href = xhr.responseURL || window.location.href;
      };
      xhr.onerror = function () { btn.disabled = false; status.textContent = 'Upload failed. Check your connection and try again.'; };
      xhr.send(new FormData(form));
    });
  }
})();
