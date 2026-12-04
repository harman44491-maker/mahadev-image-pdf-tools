(function () {
  'use strict';

  var API = (window.DOCX_API_URL || 'https://mahadev-studio-ai.onrender.com').replace(/\/$/, '');
  var SESSION_KEY = 'docxstudio-traffic-sent';
  var sent = false;
  try { sent = sessionStorage.getItem(SESSION_KEY) === '1'; } catch (e) {}

  function inject(text) {
    document.querySelectorAll('.docx-traffic-status').forEach(function (footer) {
      var el = footer.querySelector('.docx-live-count');
      if (!el) {
        el = document.createElement('span');
        el.className = 'docx-live-count';
        el.style.cssText = 'color:#fbbf24;font-weight:700';
        var link = footer.querySelector('a');
        if (link) footer.insertBefore(el, link);
        else footer.appendChild(el);
      }
      el.textContent = text;
    });
  }

  function fallback() {
    var n = parseInt(localStorage.getItem('docxstudio-visits') || '0', 10);
    if (!isFinite(n)) n = 0;
    n += 1;
    try { localStorage.setItem('docxstudio-visits', String(n)); } catch (e) {}
    inject('Your visits: ' + n);
  }

  async function run() {
    try {
      if (!sent) {
        var r = await fetch(API + '/api/traffic', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: location.pathname || '/' }),
          keepalive: true
        });
        if (!r.ok) throw new Error('POST ' + r.status);
        sent = true;
        try { sessionStorage.setItem(SESSION_KEY, '1'); } catch (e) {}
      }
      var g = await fetch(API + '/api/traffic', { cache: 'no-store' });
      if (!g.ok) throw new Error('GET ' + g.status);
      var d = await g.json();
      var total = Number(d.total || 0);
      var today = (d.today !== undefined && d.today !== null) ? Number(d.today || 0) : null;
      inject(today === null ? ('Total visits: ' + total) : ('Total visits: ' + total + ' · Today: ' + today));
    } catch (e) {
      fallback();
    }
  }

  run();
})();
