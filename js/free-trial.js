/* DocX Studio — free-trial gate (scaffolding only; never touches tool conversion logic).
 * Gives anonymous users a small number of free uses of paid tools before the paywall,
 * matching the handoff doc's free-quota gating. Counter lives in localStorage.
 * Plain (non-module) script; load BEFORE js/auth.js. auth.js guards with typeof checks. */
(() => {
  const KEY = "docx_free_trial";
  const LIMITS = { watermark: 3, pdf_editor: 3 };

  const read = () => {
    try { return JSON.parse(localStorage.getItem(KEY) || "{}"); }
    catch (_) { return {}; }
  };
  const write = (v) => {
    try { localStorage.setItem(KEY, JSON.stringify(v)); } catch (_) {}
  };

  const limit = (service) => Number(LIMITS[service] || 0);
  const used = (service) => Number(read()[service] || 0);
  const remaining = (service) => Math.max(0, limit(service) - used(service));
  // Try to consume one trial use. Returns true if a free use was available and taken.
  const mark = (service) => {
    if (remaining(service) <= 0) return false;
    const store = read();
    store[service] = (Number(store[service] || 0) + 1);
    write(store);
    return true;
  };
  const reset = (service, value = 0) => {
    const store = read();
    store[service] = Number(value);
    write(store);
  };

  window.DOCX_FREE_TRIAL = { limit, used, remaining, mark, reset, LIMITS };
})();
