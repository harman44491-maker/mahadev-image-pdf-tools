(function () {
  'use strict';

  async function getCount() {
    if (window.desktopAPI && window.desktopAPI.getVisitCount) {
      try {
        const n = await window.desktopAPI.getVisitCount();
        if (typeof n === 'number') return { n: n, label: 'App opens' };
      } catch (e) {}
    }
    let n = parseInt(localStorage.getItem('docxstudio-visits') || '0', 10);
    if (!isFinite(n)) n = 0;
    n += 1;
    try { localStorage.setItem('docxstudio-visits', String(n)); } catch (e) {}
    return { n: n, label: 'Your visits' };
  }

  function inject(n, label) {
    document.querySelectorAll('.docx-traffic-status').forEach(function (footer) {
      if (footer.querySelector('.docx-visit-count')) return;
      const span = document.createElement('span');
      span.className = 'docx-visit-count';
      span.style.cssText = 'color:#fbbf24;font-weight:700';
      span.textContent = label + ': ' + n;
      const link = footer.querySelector('a');
      if (link) footer.insertBefore(span, link);
      else footer.appendChild(span);
    });
  }

  getCount().then(function (r) { inject(r.n, r.label); });
})();
