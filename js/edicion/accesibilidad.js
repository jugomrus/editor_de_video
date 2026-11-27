'use strict';

const contrastButton = $('toggleContrast');
const contrastKey = 'editor-video-contraste';
function activateContrast(enabled) {
  document.documentElement.classList.toggle('highContrast', enabled);
  contrastButton.setAttribute('aria-pressed', String(enabled));
}
let rememberedContrast;
try { rememberedContrast = localStorage.getItem(contrastKey); } catch { /* Preferencia temporal. */ }
activateContrast(rememberedContrast === null || rememberedContrast === undefined
  ? matchMedia('(prefers-contrast: more)').matches : rememberedContrast === 'true');
contrastButton.onclick = () => {
  const enabled = !document.documentElement.classList.contains('highContrast');
  activateContrast(enabled);
  try { localStorage.setItem(contrastKey, String(enabled)); } catch { /* Preferencia temporal. */ }
  notice(enabled ? 'Alto contraste activado.' : 'Alto contraste desactivado.');
};

function selectGeneratedClipForEditing(clip) {
  if (!clip || busy || !isGeneratedClip(clip)) return;
  chooseClip(clip, false);
  openGeneratedEditor(clip);
}

function openExactClipMove() {
  const clips = selectedClips();
  if (busy || !clips.length) return;
  pause();
  syncPreview();
  const start = Math.min(...clips.map(clip => clip.start));
  const dialog = makeEditorDialog('Mover clips a un tiempo exacto');
  const form = dialog.querySelector('form');
  const label = element('label', 'exportFormat', 'Nuevo inicio de la selección');
  const input = element('input');
  Object.assign(input, { value: previewClockText(start), inputMode: 'decimal', required: true });
  label.append(input);
  const hint = element('p', 'hint', 'Indica segundos o mm:ss.mmm. Si hay varios clips seleccionados, se conserva la distancia entre ellos.');
  const error = element('p', 'hint');
  error.setAttribute('role', 'alert');
  const actions = element('div', 'actions');
  actions.append(effectAction('Cancelar', () => dialog.close()), element('button', 'primary', 'Mover'));
  form.append(label, hint, error, actions);
  form.onsubmit = event => {
    event.preventDefault();
    const time = exactSeconds(input.value);
    if (!Number.isFinite(time)) { error.textContent = 'Introduce un tiempo válido.'; return; }
    if (Math.abs(time - start) < epsilon) { dialog.close(); return; }
    const next = clips.map(clip => ({ ...clip, start: clip.start + time - start }));
    if (!canMoveClips(next, clips)) {
      error.textContent = 'El espacio está ocupado o queda fuera de la línea de tiempo.';
      return;
    }
    dialog.close();
    if (moveClips(next)) $('board').querySelector('.clip[data-clip="' + CSS.escape(clips[0].id) + '"]')?.focus();
  };
  dialog.showModal();
  input.select();
}

function handleTimelineClipKey(event, clip) {
  const addSelection = event.shiftKey && event.key === 'Enter';
  if (!addSelection && event.key !== 'F2') return;
  event.preventDefault();
  if (busy) return;
  if (addSelection) chooseClip(clip, true);
  else if (isGeneratedClip(clip)) selectGeneratedClipForEditing(clip);
  else {
    if (!state.selection.has(clip.id)) chooseClip(clip, false);
    openExactClipMove();
  }
}

$('moveTimeExact').onclick = openExactClipMove;
