'use strict';

$('clearSelectionChip').onclick = () => $('clear').click();

if (!window.EditorAndroid) {
  const board = $('board');
  board.closest('.timeline').classList.add('touchSelectionEnabled');
  const hintKey = 'editor-touch-selection-hint-seen';
  let hintSeen = false;
  let touch;

  try { hintSeen = localStorage.getItem(hintKey) === '1'; } catch {}

  function markHintSeen() {
    hintSeen = true;
    try { localStorage.setItem(hintKey, '1'); } catch {}
  }

  function cancelTouch() {
    clearTimeout(touch?.timer);
    touch = null;
  }

  document.addEventListener('pointerdown', event => {
    if (touch?.held && !touch.released) return;
    cancelTouch();
    const button = event.target.closest('button.clip');
    if (!board.contains(button) || event.pointerType !== 'touch' || !event.isPrimary ||
        event.button !== 0 || busy) return;
    const { pointerId, clientX, clientY } = event;
    touch = { button, pointerId, clientX, clientY };
    touch.timer = setTimeout(() => {
      const clip = state.clips.find(item => item.id === button.dataset.clip);
      if (!board.contains(button) || !clip || busy) return cancelTouch();
      touch.held = true;
      // Conserva la captura hasta que el navegador genere el clic al levantar el dedo.
      cancelClipDrag({ keepCapture: true });
      // En el modo desplazar del móvil, sin otros clips elegidos, la pulsación larga pasa a editar
      // (js/edicion/gestos-tactiles.js); si ya hay otros clips seleccionados, alterna este.
      if (!globalThis.pulsacionLargaParaEditar?.(clip)) chooseClip(clip, true, { keepPlayhead: true });
      markHintSeen();
      navigator.vibrate?.(15);
    }, 500);
  }, true);

  document.addEventListener('pointermove', event => {
    if (touch?.pointerId !== event.pointerId || touch.held || touch.released) return;
    if (Math.hypot(event.clientX - touch.clientX, event.clientY - touch.clientY) >= clipDragThreshold) cancelTouch();
  }, true);

  document.addEventListener('pointerup', event => {
    if (touch?.pointerId !== event.pointerId) return;
    clearTimeout(touch.timer);
    touch.released = true;
    touch.timer = setTimeout(cancelTouch, 400);
  }, true);

  document.addEventListener('pointercancel', event => {
    if (touch?.pointerId === event.pointerId) cancelTouch();
  }, true);
  board.addEventListener('lostpointercapture', event => {
    if (touch?.pointerId === event.pointerId && !touch.held && !touch.released) cancelTouch();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) cancelTouch();
  });

  board.addEventListener('click', event => {
    if (!touch?.released || event.detail === 0 ||
        (event.pointerId > 0 && event.pointerId !== touch.pointerId)) return;
    const { held, button } = touch;
    cancelTouch();
    if (held) {
      event.preventDefault();
      event.stopImmediatePropagation();
    } else if (!hintSeen && button.contains(event.target) && state.selection.size &&
        !state.selection.has(button.dataset.clip)) {
      markHintSeen();
      notice('Mantén pulsado un clip para añadirlo a la selección.');
    }
  }, true);

  board.addEventListener('contextmenu', event => {
    if (event.target.closest('button.clip') &&
        (event.pointerType === 'touch' || touch?.button.contains(event.target))) event.preventDefault();
  });
}
