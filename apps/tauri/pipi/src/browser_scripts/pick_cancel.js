(() => {
  try {
    window.__pipiPickCleanup?.();
    window.__pipiPick = null;
    return JSON.stringify({ ok: true });
  } catch (e) {
    return JSON.stringify({ ok: false, error: String(e) });
  }
})()
