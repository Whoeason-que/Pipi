(() => {
  try {
    const encoded = __PIPI_ARG__;
    const state = window.__pipiBrowserState;
    const ref = state?.refs?.[encoded];
    const el = ref?.el;
    const changed = state && (state.dirty || state.observers?.some(o => o.takeRecords().length));
    if (changed) state.dirty = true;
    if (!el || changed || state.url !== location.href || !el.isConnected ||
        !state.visible(el) || state.signature(el) !== ref.signature) {
      return JSON.stringify({ ok: false, error: 'Element is stale; take a new snapshot.' });
    }
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const rect = el.getBoundingClientRect();
    const View = el.ownerDocument.defaultView;
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    for (const type of ['mouseover', 'mouseenter', 'mousemove']) {
      el.dispatchEvent(new View.MouseEvent(type, {
        bubbles: type !== 'mouseenter',
        cancelable: true,
        composed: true,
        clientX: x,
        clientY: y,
        view: View,
      }));
    }
    return JSON.stringify({
      ok: true,
      result: 'Hover dispatched; CSS-only :hover may not follow synthetic events. Inspect the page to verify.',
    });
  } catch (e) {
    return JSON.stringify({ ok: false, error: String(e) });
  }
})()
