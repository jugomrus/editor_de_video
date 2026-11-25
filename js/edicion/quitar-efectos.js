'use strict';

const removableClipEffects = [
  ['animIn', 'Animación de entrada', clip => animationLabels[clip.animIn?.type]],
  ['animOut', 'Animación de salida', clip => animationLabels[clip.animOut?.type]],
  ['textAnim', 'Animación del texto'],
  ['chartGrowth', 'Crecimiento del gráfico', clip => clip.chart?.growDuration],
  ['fadeIn', 'Fundido de entrada'],
  ['fadeOut', 'Fundido de salida'],
  ['gainDb', 'Ganancia'],
  ['normalizePeak', 'Normalización de picos'],
  ['noiseReduction', 'Reducción de ruido', clip => clip.noiseReduction?.strength],
  ['cameraKeys', 'Fotogramas clave de movimiento', clip => clip.cameraKeys?.length],
  ['volumeKeys', 'Fotogramas clave de volumen', clip => clip.volumeKeys?.length],
];

function effectsOnClips(clips) {
  const items = [];
  for (const clip of clips) {
    for (const [key, title, value] of removableClipEffects) {
      if (!(value ? value(clip) : clip[key])) continue;
      const name = (key === 'animIn' || key === 'animOut') ? title + ' · ' + value(clip) : title;
      const target = [clipDisplayName(clip), state.tracks[clip.track].name, previewClockText(clip.start)].join(' · ');
      items.push({ name: name + ' · ' + target, clip, key });
    }
  }
  const ids = new Set(clips.map(clip => clip.id));
  for (const cut of state.transitions) {
    if (!ids.has(cut.from) && !ids.has(cut.to)) continue;
    const destination = state.clips.find(clip => clip.id === cut.to);
    if (destination) items.push({ name: transitionTypes[cut.type] + ' · Corte en ' + previewClockText(destination.start), cut });
  }
  return items;
}

const removeEffectsDialog = $('removeEffectsDialog');
let pendingEffectRemoval = [];
$('openRemoveEffects').onclick = () => {
  if (busy) return;
  pause();
  pendingEffectRemoval = effectsOnClips(selectedClips());
  if (!pendingEffectRemoval.length) return;
  const controls = $('effectsToRemove');
  controls.replaceChildren(...pendingEffectRemoval.map(({ name }, index) => {
    const label = element('label', 'actions');
    const check = element('input');
    Object.assign(check, { type: 'checkbox', value: index });
    label.append(check, element('span', '', name));
    return label;
  }));
  $('applyRemoveEffects').disabled = true;
  removeEffectsDialog.showModal();
};
$('effectsToRemove').onchange = () => {
  $('applyRemoveEffects').disabled = !$('effectsToRemove').querySelector('input:checked');
};
$('cancelRemoveEffects').onclick = () => removeEffectsDialog.close();
$('removeEffectsForm').onsubmit = event => {
  event.preventDefault();
  const chosen = Array.from($('effectsToRemove').querySelectorAll('input:checked'), input => pendingEffectRemoval[Number(input.value)]);
  if (busy || !chosen.length) return;
  recordEdit();
  const cuts = new Set();
  for (const { clip, key, cut } of chosen) {
    if (cut) cuts.add(cut.to);
    else if (key === 'chartGrowth') clip.chart = { ...clip.chart, growDuration: 0 };
    else delete clip[key];
  }
  if (cuts.size) state.transitions = state.transitions.filter(cut => !cuts.has(cut.to));
  removeEffectsDialog.close();
  render();
  notice(chosen.length === 1 ? 'Efecto retirado.' : chosen.length + ' efectos retirados.');
};
