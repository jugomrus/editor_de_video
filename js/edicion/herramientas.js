'use strict';

const toolsPanel = $('editorTools');
const toolsMenus = $('toolMenus');
const toolButtons = [...toolsMenus.querySelectorAll('button')];
const clipZoomControl = $('cameraZoom').parentElement;
let openTool;

function placeTool() {
  if (!openTool) return;
  const { button, panel } = openTool;
  const rect = button.getBoundingClientRect();
  panel.style.left = Math.max(8, Math.min(rect.left, innerWidth - panel.offsetWidth - 8)) + 'px';
  panel.style.top = Math.max(8, Math.min(rect.bottom + 5, innerHeight - panel.offsetHeight - 8)) + 'px';
}

function closeTool(restoreFocus = false) {
  if (!openTool) return;
  const { button, panel } = openTool;
  openTool = undefined;
  button.setAttribute('aria-expanded', 'false');
  panel.hidePopover();
  if (restoreFocus) button.focus({ preventScroll: true });
}

for (const button of toolButtons) {
  const panel = $(button.getAttribute('aria-controls'));
  button.onclick = () => {
    if (openTool?.button === button) { closeTool(true); return; }
    closeTool();
    if (button.id === 'tab-image') $('imageZoomSlot').append(clipZoomControl);
    if (button.id === 'tab-animation') $('animationZoomSlot').append(clipZoomControl);
    panel.showPopover();
    button.setAttribute('aria-expanded', 'true');
    openTool = { button, panel };
    placeTool();
    panel.querySelector('button:enabled,input:enabled,select:enabled,summary')?.focus({ preventScroll: true });
  };
}

// Abre la pestaña de herramientas indicada (sin cerrarla si ya está abierta).
function showToolsTab(button) {
  if (openTool?.button !== button) button.click();
}

document.addEventListener('pointerdown', event => {
  if (!toolsMenus.contains(event.target) && !openTool?.panel.contains(event.target)) closeTool();
});
document.addEventListener('focusin', event => {
  if (!toolsMenus.contains(event.target) && !openTool?.panel.contains(event.target)) closeTool();
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return;
  if (openTool) { event.preventDefault(); closeTool(true); }
  else if (selectedEffect) { event.preventDefault(); cancelPaletteEffect(); }
});
addEventListener('resize', placeTool);
addEventListener('scroll', placeTool);

function updateToolsContext(clips) {
  const note = $('toolsSelectionNote');
  note.hidden = clips.length < 2;
  if (!note.hidden) note.textContent = 'Las acciones de grupo se aplicarán a ' + clips.length + ' clips';
  const visual = visualMediaClip(clips);
  $('adjustClipColor').disabled = $('cropClipImage').disabled = $('blurClipZone').disabled = busy || !visual;
  $('duckMusic').disabled = busy || !selectedMusicClip(clips);
  const text = clips.filter(clip => clip.text);
  $('editText').disabled = text.length !== 1 || clips.length !== 1 || busy;
  $('editShapeFromTools').disabled = busy || clips.length !== 1 || !clips[0].shape;
  for (const id of ['adjustClipColor', 'cropClipImage', 'blurClipZone', 'duckMusic', 'editText', 'editShapeFromTools']) {
    if (clips.length > 1 && $(id).disabled) $(id).title = 'Selecciona un solo clip';
    else $(id).removeAttribute('title');
  }
  $('openRemoveEffects').disabled = $('editTimelineEffects').disabled = busy || !effectsOnClips(clips).length;
}

$('editShapeFromTools').onclick = () => {
  const clip = selectedClips()[0];
  if (clip?.shape) openShapeEditor(clip);
};
$('cancelEffectTarget').onclick = () => cancelPaletteEffect();
toolsPanel.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.effect && selectedEffect) {
    closeTool(true);
    $('effectTarget').scrollIntoView({ block: 'nearest' });
  } else if (document.querySelector('dialog[open]')) closeTool();
});

const formatSettings = $('previewSettings');
document.addEventListener('pointerdown', event => {
  if (formatSettings.open && !formatSettings.contains(event.target)) formatSettings.open = false;
});
formatSettings.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !formatSettings.open) return;
  event.preventDefault();
  formatSettings.open = false;
  formatSettings.querySelector('summary').focus();
});
