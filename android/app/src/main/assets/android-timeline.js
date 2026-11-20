'use strict';

const androidTimeline = $('scroller');
const androidTimelineBar = element('div', 'androidTimelineBar');
const androidPosition = element('input');
androidPosition.type = 'range';
androidPosition.min = '0';
androidPosition.step = 'any';
androidPosition.setAttribute('aria-label', 'Posición en la línea de tiempo');
const androidPositionText = element('output');
const androidZoom = $('zoom');

function centerAndroidPlayhead() {
  const labelWidth = $('playheadThumb').closest('.rulerRow').firstElementChild.offsetWidth;
  androidTimeline.scrollLeft = state.time * state.zoom - (androidTimeline.clientWidth - labelWidth) / 2;
}

function seekAndroidTimeline(time, updateControls = true) {
  seek(time, updateControls);
  centerAndroidPlayhead();
}

function setAndroidTimelineZoom(scale) {
  scale = Math.round(scale);
  const next = Math.max(Number(androidZoom.min), Math.min(Number(androidZoom.max), scale));
  if (next === state.zoom) return;
  androidZoom.value = String(next);
  androidZoom.dispatchEvent(new Event('input'));
}

function zoomAndroidTimeline(factor) {
  setAndroidTimelineZoom(state.zoom * factor);
  centerAndroidPlayhead();
}

function setAndroidEditMode(editing) {
  cancelClipDrag();
  androidTimeline.classList.toggle('androidTimelinePan', !editing);
  androidEditClips.setAttribute('aria-pressed', String(editing));
}

const androidEditClips = makeButton('Editar clips', () => {
  setAndroidEditMode(androidTimeline.classList.contains('androidTimelinePan'));
});
androidEditClips.setAttribute('aria-pressed', 'false');
androidTimeline.classList.add('androidTimelinePan');

const androidFirst = makeButton('Inicio', () => seekAndroidTimeline(0));
const androidLast = makeButton('Final', () => seekAndroidTimeline(duration()));
const androidZoomOut = makeButton('−', () => zoomAndroidTimeline(1 / 1.5));
const androidZoomIn = makeButton('+', () => zoomAndroidTimeline(1.5));
androidZoomOut.setAttribute('aria-label', 'Reducir zoom de la línea de tiempo');
androidZoomIn.setAttribute('aria-label', 'Aumentar zoom de la línea de tiempo');
const androidAudio = makeButton('Efectos de audio', () => {
  if (!enhancementClip()) {
    nativeEditor.message('Toca primero un clip de audio en la línea de tiempo.');
    return;
  }
  showToolsTab($('tab-audio'));
  setToolsOpen(true);
  $('audioEffects').scrollIntoView({ block: 'start' });
});
const androidNavigation = element('div', 'actions');
androidNavigation.append(androidFirst, androidLast, androidZoomOut, androidZoomIn, androidEditClips, androidAudio);
const androidPositionRow = element('div', 'androidTimelinePosition');
androidPositionRow.append(androidPosition, androidPositionText);
androidTimelineBar.append(androidNavigation, androidPositionRow,
  element('p', 'hint', 'Desliza para recorrer el montaje, pellizca para hacer zoom y mantén pulsado un clip para editarlo.'));
androidTimeline.before(androidTimelineBar);
document.querySelector('.timelineFoot small:last-child').hidden = true;

window.updateAndroidTimelineControls = () => {
  const end = duration();
  const max = String(end);
  if (androidPosition.max !== max) androidPosition.max = max;
  const time = Math.min(state.time, end);
  if (androidPosition.valueAsNumber !== time) androidPosition.value = String(time);
  const label = previewClockText(time) + ' / ' + previewClockText(end);
  if (androidPositionText.textContent !== label) androidPositionText.textContent = label;
  androidFirst.disabled = androidLast.disabled = androidPosition.disabled = !end;
  androidZoomOut.disabled = state.zoom <= Number(androidZoom.min);
  androidZoomIn.disabled = state.zoom >= Number(androidZoom.max);
};
window.updateAndroidTimelineControls();

androidPosition.addEventListener('input', () => seekAndroidTimeline(androidPosition.valueAsNumber, false));
androidPosition.addEventListener('change', updateSelection);
androidTimeline.addEventListener('click', event => {
  if (!androidTimeline.classList.contains('androidTimelinePan')) return;
  const ruler = event.target.closest('.ruler');
  if (!ruler || event.target.closest('.playheadThumb')) return;
  seek((event.clientX - ruler.getBoundingClientRect().left) / state.zoom);
});

const androidAudioGroup = $('audioEffects').closest('.audioEffects');
const androidFadeHelp = androidAudioGroup.querySelector('.hint:last-of-type');
const androidFadeIntro = 'Selecciona un clip de audio y pulsa el fundido que quieras aplicar.';
androidFadeHelp.textContent = androidFadeIntro;
androidFadeHelp.setAttribute('aria-live', 'polite');

function androidFadeClip() {
  androidFadeHelp.textContent = androidFadeIntro;
  const clip = enhancementClip();
  if (!clip) androidFadeHelp.textContent = 'Selecciona un clip de audio en la línea de tiempo.';
  return busy ? null : clip;
}

for (const type of Object.keys(audioFades)) {
  const original = androidAudioGroup.querySelector('[data-effect=' + type + ']');
  const button = makeButton(audioFades[type], () => {
    const clip = androidFadeClip();
    if (!clip) return;
    if (audioFadeLimit(clip) < minTransitionDuration) {
      androidFadeHelp.textContent = 'El clip debe durar al menos 0,1 s para añadir este fundido.';
      return;
    }
    openAudioFade(clip, type);
  });
  original.replaceWith(button);
}

function openAndroidCrossfade(side) {
  const clip = androidFadeClip();
  if (!clip) return;
  const cuts = rebuildTransitionCuts().get(clip.track) ?? [];
  const cut = cuts.find(item => item[side].id === clip.id);
  if (!cut) {
    const neighbor = side === 'right' ? 'anterior' : 'siguiente';
    androidFadeHelp.textContent = 'Junta el clip ' + neighbor + ' con este en la misma pista para añadir el fundido.';
    return;
  }
  selectPaletteEffect(null);
  openTransition(cut, 'audioCross');
}

const androidCrossfade = androidAudioGroup.querySelector('[data-effect=audioCross]');
androidCrossfade.replaceWith(
  makeButton('Cruzar con anterior', () => openAndroidCrossfade('right')),
  makeButton('Cruzar con siguiente', () => openAndroidCrossfade('left'))
);
