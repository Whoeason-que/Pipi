(() => {
  try {
    const value = window.__pipiPick;
    if (!value || typeof value !== 'object') {
      return JSON.stringify({ ok: true, status: 'picking' });
    }
    if (value.status === 'picked' || value.status === 'cancelled') {
      window.__pipiPick = null;
    }
    return JSON.stringify({ ok: true, ...value });
  } catch (e) {
    return JSON.stringify({ ok: false, error: String(e) });
  }
})()
