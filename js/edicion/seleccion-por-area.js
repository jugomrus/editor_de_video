'use strict';

const areaSelectionConsumedClick = (() => {
  const board = $('board'), scroller = $('scroller');
  let drag, consumed;

  function cleanup() {
    const current = drag;
    drag = null;
    if (activeClipDrag === cancel) activeClipDrag = null;
    cancelAnimationFrame(current.frame);
    current.overlay?.remove();
    board.classList.remove('selectingArea');
    for (const button of current.buttons ?? []) button.classList.remove('areaHit');
    if (board.hasPointerCapture(current.id)) board.releasePointerCapture(current.id);
  }

  function cancel() {
    const { selection, originalSelection } = drag;
    cleanup();
    if (state.selection === originalSelection) {
      state.selection = selection;
      updateSelection();
    }
  }

  function visibleLanes() {
    const view = scroller.getBoundingClientRect();
    return {
      left: view.left + board.firstElementChild.firstElementChild.offsetWidth,
      right: view.left + scroller.clientWidth,
      top: view.top + board.firstElementChild.offsetHeight,
      bottom: view.top + scroller.clientHeight,
    };
  }

  function preview(view) {
    const bounds = board.getBoundingClientRect();
    const x = Math.max(view.left, Math.min(view.right, bounds.right, drag.x)) - bounds.left;
    const y = Math.max(view.top, Math.min(view.bottom, bounds.bottom, drag.y)) - bounds.top;
    const left = Math.min(x, drag.anchorX), right = Math.max(x, drag.anchorX);
    const top = Math.min(y, drag.anchorY), bottom = Math.max(y, drag.anchorY);
    Object.assign(drag.overlay.style, { left: left + 'px', top: top + 'px',
      width: (right - left) + 'px', height: (bottom - top) + 'px' });

    const hits = new Set();
    for (const button of drag.buttons) {
      const rect = button.getBoundingClientRect();
      if (rect.right > left + bounds.left && rect.left < right + bounds.left &&
          rect.bottom > top + bounds.top && rect.top < bottom + bounds.top) hits.add(button.dataset.clip);
    }
    const touched = clipSelection(state.clips.filter(clip => hits.has(clip.id)));
    const result = drag.extend || drag.toggle ? new Set(drag.selection) : new Set();
    for (const id of touched) {
      if (drag.toggle && drag.selection.has(id)) result.delete(id);
      else result.add(id);
    }
    drag.result = result;
    for (const button of drag.buttons) button.classList.toggle('areaHit', result.has(button.dataset.clip));
  }

  function scrollNearEdge() {
    if (busy) { cancel(); return; }
    const view = visibleLanes(), edge = 28, speed = 10;
    const { x, y } = drag;
    if (x >= view.left && x <= view.right && y >= view.top && y <= view.bottom) {
      if (x < view.left + edge) scroller.scrollLeft -= speed;
      else if (x > view.right - edge) scroller.scrollLeft += speed;
      if (y < view.top + edge) scroller.scrollTop -= speed;
      else if (y > view.bottom - edge) scroller.scrollTop += speed;
    }
    drag.frame = requestAnimationFrame(scrollNearEdge);
  }

  scroller.addEventListener('scroll', () => { if (drag?.overlay) preview(visibleLanes()); });
  document.addEventListener('pointerdown', event => {
    consumed = null;
    if (drag?.id === event.pointerId && !drag.overlay) drag = null;
  }, true);
  board.addEventListener('pointerdown', event => {
    if (busy || drag || event.button !== 0 || !event.target.classList.contains('lane') ||
        !['mouse', 'pen'].includes(event.pointerType)) return;
    const { clientX: x, clientY: y, pointerId: id } = event;
    const bounds = board.getBoundingClientRect();
    drag = { id, lane: event.target, originX: x, originY: y, anchorX: x - bounds.left, anchorY: y - bounds.top,
      selection: new Set(state.selection), originalSelection: state.selection,
      extend: event.shiftKey, toggle: event.ctrlKey || event.metaKey };
  });
  document.addEventListener('pointermove', event => {
    if (!drag || drag.id !== event.pointerId) return;
    if (busy || !board.contains(drag.lane)) { if (drag.overlay) cancel(); else drag = null; return; }
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (!drag.overlay) {
      if (Math.hypot(drag.x - drag.originX, drag.y - drag.originY) <= 5) return;
      cancelClipDrag();
      activeClipDrag = cancel;
      consumed = { id: drag.id, until: Infinity };
      drag.buttons = [...board.querySelectorAll('button.clip')];
      drag.overlay = element('div', 'areaSelection');
      drag.overlay.setAttribute('aria-hidden', 'true');
      board.append(drag.overlay);
      board.classList.add('selectingArea');
      try { board.setPointerCapture(drag.id); } catch { /* Los eventos simulados no tienen captura. */ }
      drag.frame = requestAnimationFrame(scrollNearEdge);
    }
    event.preventDefault();
    preview(visibleLanes());
  });
  document.addEventListener('pointerup', event => {
    if (consumed?.id === event.pointerId) consumed.until = performance.now() + 400;
    if (!drag || drag.id !== event.pointerId) return;
    if (!drag.overlay) { drag = null; return; }
    if (busy) { cancel(); return; }
    drag.x = event.clientX;
    drag.y = event.clientY;
    preview(visibleLanes());
    const selection = drag.result;
    cleanup();
    state.selection = selection;
    updateSelection();
    notice(selection.size + (selection.size === 1 ? ' clip seleccionado' : ' clips seleccionados'));
  });
  for (const type of ['pointercancel', 'lostpointercapture']) {
    document.addEventListener(type, event => {
      if (consumed?.id === event.pointerId) consumed.until = performance.now() + 400;
      if (!drag || drag.id !== event.pointerId) return;
      // Al transferir la captura implícita del lápiz, la pista pierde su propia captura.
      if (type === 'lostpointercapture' && drag.overlay && event.target !== board) return;
      if (drag.overlay) cancel();
      else drag = null;
    });
  }

  return event => {
    if (!event.detail || !consumed || performance.now() > consumed.until ||
        (event.pointerId > 0 && event.pointerId !== consumed.id)) return false;
    consumed = null;
    return true;
  };
})();
