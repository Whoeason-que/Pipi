(() => {
  try {
    window.__pipiPickCleanup?.();
    window.__pipiPickCleanup = null;
    window.__pipiPick = { status: 'picking' };

    const BOX_ID = '__pipi_pick_box';
    const LABEL_ID = '__pipi_pick_label';
    const box = document.createElement('div');
    box.id = BOX_ID;
    box.setAttribute('aria-hidden', 'true');
    box.style.position = 'fixed';
    box.style.zIndex = '2147483647';
    box.style.pointerEvents = 'none';
    box.style.border = '2px solid #2f80ed';
    box.style.borderRadius = '3px';
    box.style.background = 'rgba(47, 128, 237, 0.12)';
    box.style.boxShadow = '0 0 0 1px rgba(47, 128, 237, 0.35)';
    box.style.display = 'none';

    const label = document.createElement('div');
    label.id = LABEL_ID;
    label.setAttribute('aria-hidden', 'true');
    label.style.position = 'fixed';
    label.style.zIndex = '2147483647';
    label.style.pointerEvents = 'none';
    label.style.padding = '2px 6px';
    label.style.borderRadius = '4px';
    label.style.background = '#2f80ed';
    label.style.color = '#fff';
    label.style.font = '11px/1.4 system-ui, sans-serif';
    label.style.whiteSpace = 'nowrap';
    label.style.maxWidth = '80vw';
    label.style.overflow = 'hidden';
    label.style.textOverflow = 'ellipsis';
    label.style.display = 'none';

    document.documentElement.append(box, label);

    let target = null;
    let lastEvent = null;

    const escapeId = value => (window.CSS && CSS.escape
      ? CSS.escape(value)
      : value.replace(/[^a-zA-Z0-9_-]/g, '\\$&'));

    const selectorOf = el => {
      if (el.id) return ('#' + escapeId(el.id)).slice(0, 200);
      const parts = [];
      let node = el;
      for (let depth = 0; node && node.nodeType === 1 && depth < 6; depth++) {
        let part = node.tagName.toLowerCase();
        const parent = node.parentElement;
        if (parent) {
          const same = Array.from(parent.children).filter(child => child.tagName === node.tagName);
          if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(node) + 1) + ')';
        }
        parts.unshift(part);
        if (!parent || parent === document.documentElement) {
          if (parent === document.documentElement) parts.unshift('html');
          break;
        }
        node = parent;
      }
      return parts.join(' > ').slice(0, 300);
    };

    const textOf = el => (el.innerText || '').slice(0, 2000).trim().replace(/\s+/g, ' ');

    const nameOf = el => (
      el.getAttribute('aria-label') ||
      el.getAttribute('placeholder') ||
      el.getAttribute('alt') ||
      el.getAttribute('title') ||
      textOf(el)
    ).trim().replace(/\s+/g, ' ').slice(0, 160);

    const describe = el => ({
      selector: selectorOf(el),
      tag: el.tagName.toLowerCase().slice(0, 64),
      role: el.getAttribute('role') || null,
      name: nameOf(el),
      text: textOf(el).slice(0, 500),
      url: location.href.slice(0, 4096),
    });

    const paint = el => {
      if (!el || el === box || el === label || el.id === BOX_ID || el.id === LABEL_ID) return;
      target = el;
      const rect = el.getBoundingClientRect();
      box.style.display = 'block';
      box.style.left = rect.left + 'px';
      box.style.top = rect.top + 'px';
      box.style.width = Math.max(0, rect.width) + 'px';
      box.style.height = Math.max(0, rect.height) + 'px';
      const name = nameOf(el);
      label.textContent = el.tagName.toLowerCase() + (name ? ' · ' + name : '');
      label.style.display = 'block';
      label.style.left = Math.max(0, rect.left) + 'px';
      label.style.top = Math.max(0, rect.top - 22) + 'px';
    };

    const hide = () => {
      box.style.display = 'none';
      label.style.display = 'none';
    };

    const onMove = event => {
      lastEvent = event;
      const el = document.elementFromPoint(event.clientX, event.clientY);
      if (!el) {
        target = null;
        hide();
        return;
      }
      paint(el);
    };
    const onScroll = () => {
      if (target && target.isConnected) paint(target);
      else hide();
    };

    const finish = value => {
      window.__pipiPick = value;
      cleanup();
    };
    const onClick = event => {
      event.preventDefault();
      event.stopImmediatePropagation();
      let el = target;
      if (!el && lastEvent) el = document.elementFromPoint(lastEvent.clientX, lastEvent.clientY);
      if (!el && typeof event.clientX === 'number') {
        el = document.elementFromPoint(event.clientX, event.clientY);
      }
      if (!el || el === box || el === label) {
        finish({ status: 'cancelled' });
        return;
      }
      finish({ status: 'picked', element: describe(el) });
    };
    const onKey = event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      finish({ status: 'cancelled' });
    };
    const cleanup = () => {
      document.removeEventListener('mousemove', onMove, true);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
      box.remove();
      label.remove();
      window.__pipiPickCleanup = null;
    };
    window.__pipiPickCleanup = cleanup;
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return JSON.stringify({ ok: true });
  } catch (e) {
    return JSON.stringify({ ok: false, error: String(e) });
  }
})()
