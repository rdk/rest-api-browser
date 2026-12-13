// The harness's own buttons (colour mode, narrow stage). A file, not an inline script: the harness is served with a
// Content Security Policy like the products', which blocks inline scripts.
(function () {
  var html = document.documentElement;
  var themeBtn = document.getElementById('harness-theme');
  var narrowBtn = document.getElementById('harness-narrow');
  var stage = document.getElementById('harness-stage');
  function syncThemeLabel() {
    var dark = html.getAttribute('data-color-mode') === 'dark';
    themeBtn.textContent = dark ? 'Light mode' : 'Dark mode';
  }
  themeBtn.addEventListener('click', function () {
    var dark = html.getAttribute('data-color-mode') === 'dark';
    html.setAttribute('data-color-mode', dark ? 'light' : 'dark');
    syncThemeLabel();
  });
  narrowBtn.addEventListener('click', function () {
    var on = stage.classList.toggle('narrow');
    narrowBtn.textContent = on ? 'Full width' : '360px';
  });
  syncThemeLabel();
})();
