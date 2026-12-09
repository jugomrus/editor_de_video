'use strict';

let reversePlayback = false;
const previewRange = { in: null, out: null };

function setPreviewMark(which) {
  if (busy || state.source || !duration()) return;
  const time = Math.min(state.time, duration());
  previewRange[which] = time;
  if (previewRange.in !== null && previewRange.out !== null && previewRange.in >= previewRange.out) {
    previewRange[which === 'in' ? 'out' : 'in'] = null;
  }
  showPreviewMarks();
  notice((which === 'in' ? 'Entrada' : 'Salida') + ' marcada en ' + previewClockText(time) + '.');
}

function clearPreviewMarks() {
  previewRange.in = previewRange.out = null;
  showPreviewMarks();
}

function showPreviewMarks() {
  const { in: start, out: end } = previewRange;
  $('rangeStatus').textContent = [start !== null && 'Entrada ' + previewClockText(start),
    end !== null && 'Salida ' + previewClockText(end)].filter(Boolean).join(' · ');
  $('clearPreviewMarks').hidden = start === null && end === null;
}

function startReversePlayback() {
  if (busy || !playDuration() || reversePlayback) return;
  pause();
  if (state.source && sourceTime <= epsilon) sourceTime = Math.max(0, playDuration() - 1 / outputFrameRate);
  if (!state.source && state.time <= (previewRange.in ?? 0) + epsilon) {
    state.time = Math.max(0, Math.min(duration(), previewRange.out ?? duration()) - 1 / outputFrameRate);
  }
  reversePlayback = true;
  playing = true;
  lastTick = performance.now();
  syncPreview(true);
  frame = requestAnimationFrame(tick);
}

function duplicateSelection() {
  const clips = withLinkedClips(selectedClips());
  if (busy || !clips.length) return;
  const anchor = clips.find(clip => clip.track === state.active)?.track ?? clips[0].track;
  const start = Math.min(...clips.map(clip => clip.start));
  const end = Math.max(...clips.map(endOf));
  const savedClipboard = clipboard;
  clipboard = clipboardFromClips(clips, anchor);
  try {
    if (pasteClips(anchor, end, true) || (duration() + end - start <= maxTimeline && pasteClips(anchor, duration(), true))) {
      notice('Selección duplicada.');
    } else notice('No hay espacio para duplicar la selección.');
  } finally { clipboard = savedClipboard; }
}

function zoomTimelineBy(amount) {
  const control = $('zoom');
  control.value = deslizadorDesdeZoom(state.zoom * amount);
  control.dispatchEvent(new Event('input'));
}

const shortcutRows = [
  ['Espacio', 'Reproducir o pausar'], ['J / K / L', 'Retroceder sin audio, pausar y reproducir hacia delante'],
  ['← / → o , / .', 'Fotograma anterior o siguiente'], ['I / O', 'Marcar entrada y salida para reproducir un tramo'],
  ['S', 'Dividir en el cursor'], ['M', 'Añadir o editar un marcador'], ['Supr / Mayús + Supr', 'Eliminar clips o eliminar y cerrar hueco'],
  ['Mayús + Intro sobre un clip', 'Añadir o quitar de la selección'], ['F2 sobre un clip', 'Editar texto o elemento generado, o mover un archivo a un tiempo exacto'],
  ['Arrastrar desde una pista vacía', 'Seleccionar por área. Mayús añade y Ctrl o Cmd alterna la selección'],
  ['Arrastrar un borde en la vista previa', 'Recortar ese lado. Doble clic lo restablece y las flechas lo ajustan'],
  ['Ctrl + A / Cmd + A', 'Seleccionar todos los clips'],
  ['Ctrl + D', 'Duplicar la selección'], ['+ / −', 'Ampliar o reducir la línea de tiempo'],
  ['Ctrl + X / C / V', 'Cortar, copiar y pegar'], ['Ctrl + Z / Y', 'Deshacer y rehacer'],
  ['Esc', 'Cerrar o cancelar'], ['?', 'Abrir esta hoja de atajos'],
];

function showShortcutHelp() {
  const dialog = makeEditorDialog('Atajos de teclado');
  const list = element('dl', 'keyboardShortcuts');
  for (const [key, action] of shortcutRows) list.append(element('dt', '', key), element('dd', '', action));
  const form = dialog.querySelector('form');
  form.append(list, effectAction('Cerrar', () => dialog.close()));
  dialog.showModal();
}

function runEditorShortcut(event, key, modifier) {
  if (busy || event.altKey || event.target.isContentEditable) return false;
  if (modifier) {
    if (key !== 'd' || event.shiftKey) return false;
    duplicateSelection();
    return true;
  }
  if (!event.shiftKey || ['?', '+', '='].includes(key)) {
    const action = {
      j: startReversePlayback,
      k: () => { pause(); syncPreview(); },
      l: () => { if (reversePlayback) pause(); if (!playing && !previewAudioPreparation) togglePlayback(); },
      arrowleft: () => stepPreviewFrame(-1), arrowright: () => stepPreviewFrame(1),
      m: () => editTimelineMarker(),
      i: () => setPreviewMark('in'), o: () => setPreviewMark('out'),
      '+': () => zoomTimelineBy(1.25), '=': () => zoomTimelineBy(1.25), '-': () => zoomTimelineBy(0.8),
      '?': showShortcutHelp,
    }[key];
    if (action) { action(); return true; }
  }
  return false;
}

$('shortcutHelp').onclick = showShortcutHelp;
$('clearPreviewMarks').onclick = clearPreviewMarks;
