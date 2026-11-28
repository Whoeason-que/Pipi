(() => {
  try {
    const chord = __PIPI_ARG__;
    const parts = chord.split('+').map(part => part.trim()).filter(Boolean);
    const keyName = parts.pop() || '';
    const mods = { ctrlKey: false, altKey: false, shiftKey: false, metaKey: false };
    for (const part of parts) {
      const name = part.toLowerCase();
      if (name === 'control' || name === 'ctrl') mods.ctrlKey = true;
      else if (name === 'alt' || name === 'option') mods.altKey = true;
      else if (name === 'shift') mods.shiftKey = true;
      else if (name === 'meta' || name === 'command' || name === 'cmd') mods.metaKey = true;
    }
    const special = {
      enter: ['Enter', 'Enter'],
      return: ['Enter', 'Enter'],
      tab: ['Tab', 'Tab'],
      escape: ['Escape', 'Escape'],
      esc: ['Escape', 'Escape'],
      backspace: ['Backspace', 'Backspace'],
      delete: ['Delete', 'Delete'],
      space: [' ', 'Space'],
      arrowup: ['ArrowUp', 'ArrowUp'],
      arrowdown: ['ArrowDown', 'ArrowDown'],
      arrowleft: ['ArrowLeft', 'ArrowLeft'],
      arrowright: ['ArrowRight', 'ArrowRight'],
      home: ['Home', 'Home'],
      end: ['End', 'End'],
      pageup: ['PageUp', 'PageUp'],
      pagedown: ['PageDown', 'PageDown'],
      insert: ['Insert', 'Insert'],
    };
    const lower = keyName.toLowerCase();
    let key = keyName;
    let code = keyName;
    if (special[lower]) {
      [key, code] = special[lower];
    } else if (keyName.length === 1) {
      key = keyName;
      if (/[a-z]/i.test(keyName)) code = 'Key' + keyName.toUpperCase();
      else if (/[0-9]/.test(keyName)) code = 'Digit' + keyName;
    } else if (/^f([1-9]|1[0-2])$/i.test(keyName)) {
      key = keyName.toUpperCase();
      code = key;
    }
    const target = document.activeElement || document.body;
    if (!target || !target.dispatchEvent) {
      return JSON.stringify({ ok: false, error: 'No element can receive the key.' });
    }
    const View = target.ownerDocument?.defaultView || window;
    const init = { key, code, bubbles: true, cancelable: true, composed: true, ...mods };
    target.dispatchEvent(new View.KeyboardEvent('keydown', init));
    if (key.length === 1) target.dispatchEvent(new View.KeyboardEvent('keypress', init));
    target.dispatchEvent(new View.KeyboardEvent('keyup', init));
    return JSON.stringify({ ok: true, result: 'Key chord dispatched; inspect the page to verify.' });
  } catch (e) {
    return JSON.stringify({ ok: false, error: String(e) });
  }
})()
