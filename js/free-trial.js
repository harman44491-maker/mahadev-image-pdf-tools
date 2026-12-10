/* DocX Studio — free-trial gate (scaffolding only; never touches tool conversion logic).
 *
 * Gives anonymous users a small number of free uses of paid tools before the paywall,
 * matching the handoff doc's free-quota gating. Counters live in localStorage.
 *
 * This script loads BEFORE js/auth.js (which is a type="module" script that runs after
 * HTML parsing). Because auth.js defines window.DOCX.auth lazily, we poll briefly for
 * it and then wrap its consume/refund/authorizeEditor methods with a trial-pass.
 * IMPORTANT: auth.js itself is never modified — only its public methods are wrapped. */
(() => {
  const KEY = "docx_free_trial";
  const LIMITS = { watermark: 3, pdf_editor: 3 };
  const trialOperationIds = new Set();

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

  const trialEnabled = (service) => !window.DOCX?.auth?.session;

  function patchAuth() {
    const root = window.DOCX;
    const auth = root && root.auth;
    if (!auth || auth.__docxTrialPatched) return false;

    const origConsume = auth.consume && auth.consume.bind(auth);
    const origRefund = auth.refund && auth.refund.bind(auth);
    const origAuthorize = auth.authorizeEditor && auth.authorizeEditor.bind(auth);

    if (origConsume) {
      auth.consume = async (service, pages) => {
        if (trialEnabled(service) && mark(service)) {
          const trialId = "trial-" + crypto.randomUUID();
          trialOperationIds.add(trialId);
          return { operation_id: trialId, trial: true, charged_paise: 0 };
        }
        return origConsume(service, pages);
      };
    }
    if (origRefund) {
      auth.refund = async (operationId) => {
        if (operationId && trialOperationIds.has(operationId)) {
          trialOperationIds.delete(operationId);
          return;
        }
        return origRefund(operationId);
      };
    }
    if (origAuthorize) {
      auth.authorizeEditor = async () => {
        if (trialEnabled("pdf_editor") && remaining("pdf_editor") > 0) return true;
        return origAuthorize();
      };
    }
    auth.__docxTrialPatched = true;
    return true;
  }

  // Poll until the auth module attaches window.DOCX.auth, then patch once.
  let attempts = 0;
  let tick;
  const startPoll = () => {
    tick = setInterval(() => {
      if (patchAuth()) { clearInterval(tick); return; }
      if (++attempts > 200) { clearInterval(tick); } // ~20s ceiling
    }, 100);
  };

  // Patch immediately if the auth module is already attached (e.g. load-order change).
  if (!patchAuth()) startPoll();

  window.DOCX_FREE_TRIAL = { limit, used, remaining, mark, reset, LIMITS };
})();
