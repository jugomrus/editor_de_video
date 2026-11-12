'use strict';

const toolsPanel = $('editorTools');
const toolsToggle = $('toggleTools');
const toolsTabs = [...toolsPanel.querySelectorAll('[role=tab]')];
const clipZoomControl = $('cameraZoom').parentElement;
let toolsTab = toolsTabs[0];
let toolsContext;

function showToolsTab(tab) {
  if (tab === toolsTab) return;
  const oldPanel = $(toolsTab.getAttribute('aria-controls'));
  const moveFocus = toolsTab === document.activeElement || oldPanel.contains(document.activeElement);
  if (oldPanel.querySelector('[data-effect]')) cancelPaletteEffect();

  toolsTab.setAttribute('aria-selected', 'false');
  toolsTab.tabIndex = -1;
  oldPanel.hidden = true;

  toolsTab = tab;
  toolsTab.setAttribute('aria-selected', 'true');
  toolsTab.tabIndex = 0;
  $(toolsTab.getAttribute('aria-controls')).hidden = false;
  if (tab.id === 'tab-image') $('imageZoomSlot').append(clipZoomControl);
  if (tab.id === 'tab-animation') $('animationZoomSlot').append(clipZoomControl);
  if (moveFocus) toolsTab.focus({ preventScroll: true });
}

function updateToolsContext(clips) {
  const first = clips[0];
  const linkedPair = clips.length === 2 && first.linkId && first.linkId === clips[1].linkId;
  const single = clips.length === 1 || linkedPair;
  const active = single ? clips.find(clip => clip.track === state.active) ?? first : null;
  const next = active ? (active.text ? 'text' : kindOf(active) === 'audio' ? 'audio' : 'image') : first ? 'multiple' : 'empty';
  const label = single ? clipDisplayName(first) + (linkedPair ? ' · Audio vinculado' : '') :
    first ? clips.length + ' clips seleccionados' : 'Sin clips seleccionados';
  $('editText').disabled = !active?.text || busy;
  const description = $('toolsContext');
  if (description.textContent !== label) {
    description.textContent = label;
    description.title = label;
  }

  if (next === toolsContext) return;
  toolsContext = next;
  const tab = active ? next : 'montage';
  if (!selectedEffect && !draggedEffect) showToolsTab($('tab-' + tab));
}

function setToolsOpen(open) {
  toolsPanel.hidden = !open;
  toolsToggle.setAttribute('aria-expanded', String(open));
  if (open) {
    toolsTab.focus({ preventScroll: true });
    toolsPanel.scrollIntoView({ block: 'nearest' });
  } else {
    cancelPaletteEffect();
    toolsToggle.focus();
  }
  renderTimeline();
  syncPreview();
}

toolsToggle.onclick = () => setToolsOpen(toolsPanel.hidden);
$('closeTools').onclick = () => setToolsOpen(false);
for (const tab of toolsTabs) tab.onclick = () => showToolsTab(tab);

toolsPanel.querySelector('[role=tablist]').addEventListener('keydown', event => {
  const index = toolsTabs.indexOf(event.target);
  if (index < 0) return;
  const last = toolsTabs.length - 1;
  const next = {
    ArrowLeft: index === 0 ? last : index - 1,
    ArrowRight: index === last ? 0 : index + 1,
    Home: 0,
    End: last,
  }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  showToolsTab(toolsTabs[next]);
});

toolsPanel.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  event.preventDefault();
  setToolsOpen(false);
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
