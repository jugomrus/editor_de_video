'use strict';

const removableClipEffects = [
  ['color', 'Ajuste de color'],
  ['crop', 'Recorte y reencuadre'],
  ['layout', 'Disposición', clip => clipLayoutEffectLabel(clip)],
  ['reverse', 'Vídeo invertido'],
  ['ramp', 'Velocidad progresiva'],
  ['blurZone', 'Zona difuminada'],
  ['ducking', 'Atenuación con voz'],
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
      const detail = value ? value(clip) : clip[key];
      if (!detail) continue;
      const name = (key === 'layout' || key === 'animIn' || key === 'animOut') ? title + ' · ' + detail : title;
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
  if (endingFade) items.push({ name: 'Fundido final a negro · Todo el montaje', key: 'endingFade' });
  return items;
}

function effectAction(label, action, name = '') {
  const button = makeButton(label, action);
  button.type = 'button';
  if (name) button.setAttribute('aria-label', label + ' · ' + name);
  return button;
}

const appliedEffectsDialog = $('removeEffectsDialog');
const appliedEffectsList = $('effectsToRemove');
const removeSelectedEffects = $('applyRemoveEffects');
let displayedEffects = [];

function loadAppliedEffects() {
  displayedEffects = effectsOnClips(selectedClips());
  appliedEffectsList.replaceChildren(...displayedEffects.map((item, index) => {
    const row = element('div', 'appliedEffectRow');
    const label = element('label');
    const check = element('input');
    Object.assign(check, { type: 'checkbox', value: index });
    label.append(check, element('span', '', item.name));
    const actions = element('div', 'actions');
    actions.append(effectAction('Editar', () => openAppliedEffect(item), item.name),
      effectAction('Eliminar', () => removeAppliedEffects([item]), item.name));
    row.append(label, actions);
    return row;
  }));
  removeSelectedEffects.disabled = true;
  return displayedEffects.length;
}

function openAppliedEffects() {
  if (busy || !loadAppliedEffects()) return;
  pause();
  cancelPaletteEffect();
  appliedEffectsDialog.showModal();
}
$('openRemoveEffects').onclick = $('editTimelineEffects').onclick = openAppliedEffects;
appliedEffectsList.onchange = () => {
  removeSelectedEffects.disabled = !appliedEffectsList.querySelector('input:checked');
};
$('cancelRemoveEffects').onclick = () => appliedEffectsDialog.close();
$('removeEffectsForm').onsubmit = event => {
  event.preventDefault();
  const chosen = Array.from(appliedEffectsList.querySelectorAll('input:checked'), input => displayedEffects[Number(input.value)]);
  removeAppliedEffects(chosen);
};

function removeAppliedEffects(items) {
  if (busy || !items.length) return;
  recordEdit();
  const cuts = new Set();
  for (const { clip, key, cut } of items) {
    if (cut) cuts.add(cut.to);
    else if (key === 'endingFade') endingFade = 0;
    else if (key === 'chartGrowth') clip.chart = { ...clip.chart, growDuration: 0 };
    else if (key === 'layout') clearClipLayout(clip);
    else if (key === 'ramp') {
      for (const part of withLinkedClips([clip])) delete part.ramp;
    } else delete clip[key];
  }
  if (cuts.size) state.transitions = state.transitions.filter(cut => !cuts.has(cut.to));
  refreshProjectDirty();
  render();
  if (appliedEffectsDialog.open) {
    if (loadAppliedEffects()) appliedEffectsList.querySelector('input').focus();
    else appliedEffectsDialog.close();
  }
  notice(items.length === 1 ? 'Efecto eliminado.' : items.length + ' efectos eliminados.');
}

function openAppliedEffect(item) {
  if (busy) return;
  const { clip, key, cut } = item;
  appliedEffectsDialog.close();
  if (cut) {
    const left = state.clips.find(item => item.id === cut.from);
    const right = state.clips.find(item => item.id === cut.to);
    if (left && right) openTransition({ left, right, kind: kindOf(right), effect: cut });
  } else if (key === 'endingFade') {
    $('openEndingFade').click();
  } else if (Object.hasOwn(audioFades, key)) {
    openAudioFade(clip, key);
  } else if (key === 'color' || key === 'crop') {
    openVisualAdjustment(clip, key);
  } else if (key === 'layout') {
    openClipLayout(clip);
  } else if (key === 'reverse' || key === 'ramp') {
    openTimeEffects(clip);
  } else if (key === 'blurZone') {
    openBlurZone(clip);
  } else if (key === 'ducking') {
    openDucking(clip);
  } else if (key === 'textAnim') {
    openTextEditor(clip);
    $('removeTextAnimation').hidden = false;
    textAnimationField('textAnimation').focus();
  } else if (key === 'cameraKeys' || key === 'volumeKeys') {
    openEffectKeyframes(clip, key);
  } else {
    openEffectParameters(item);
  }
}

$('removeTextAnimation').onclick = () => {
  if (busy || !editingTextClip?.textAnim) return;
  textDialog.close();
  removeAppliedEffects([{ clip: editingTextClip, key: 'textAnim' }]);
};

function openEffectKeyframes(clip, key) {
  const movement = key === 'cameraKeys';
  state.selection = clipSelection([clip]);
  state.active = clip.track;
  const keys = movement ? visibleCameraKeys(clip) : visibleVolumeKeys(clip);
  const time = keys[0] ? clipTimelineTime(clip, keys[0].time) : clip.start;
  seek(Math.max(clip.start, time));
  updateTrackLabels();
  if (movement) $('tab-animation').click();
  else $('tab-audio').click();
  const control = $(movement ? 'cameraEase' : 'volumeKeyPercent');
  if (!control.disabled) control.focus();
}

const effectParameterDialog = element('dialog', 'editorDialog');
effectParameterDialog.id = 'effectParameterDialog';
effectParameterDialog.setAttribute('aria-labelledby', 'effectParameterTitle');
const effectParameterForm = element('form');
const effectParameterTitle = element('h2', '', 'Editar efecto');
effectParameterTitle.id = 'effectParameterTitle';
const effectParameterName = element('p', 'hint');
const effectParameterControls = element('div', 'dialogGrid');
const effectParameterActions = element('div', 'actions');
const cancelEffectParameters = effectAction('Cancelar', () => effectParameterDialog.close());
const deleteEffectParameters = effectAction('Eliminar efecto', () => {
  removeAppliedEffects([parameterEffect]);
  effectParameterDialog.close();
});
const applyEffectParameters = element('button', 'primary', 'Aplicar');
effectParameterActions.append(cancelEffectParameters, deleteEffectParameters, applyEffectParameters);
effectParameterForm.append(effectParameterTitle, effectParameterName, effectParameterControls, effectParameterActions);
effectParameterDialog.append(effectParameterForm);
document.body.append(effectParameterDialog);
let parameterEffect, saveEffectParameters;

function effectParameter(label, control) {
  const container = element('label', 'exportFormat', label);
  container.append(control);
  effectParameterControls.append(container);
  return control;
}

function effectNumber(label, value, min, max, step = 'any') {
  const input = element('input');
  Object.assign(input, { type: 'number', min, max, step, value, required: true });
  return effectParameter(label, input);
}

function effectSelect(label, options, value) {
  const select = element('select');
  select.replaceChildren(...Object.entries(options).map(([id, name]) => new Option(name, id)));
  select.value = value;
  return effectParameter(label, select);
}

function openEffectParameters(item) {
  const { clip, key } = item;
  parameterEffect = item;
  effectParameterName.textContent = item.name;
  effectParameterControls.replaceChildren();
  applyEffectParameters.hidden = key === 'normalizePeak';
  if (key === 'animIn' || key === 'animOut') {
    const preset = clip[key];
    const types = Object.fromEntries(Object.entries(animationLabels).filter(([id]) => id !== 'grow' || clip.shape));
    const type = effectSelect('Tipo', types, preset.type);
    const length = effectNumber('Duración (s)', preset.duration, Math.min(0.1, preset.duration), 10);
    const ease = effectSelect('Curva', easingLabels, preset.ease);
    type.onchange = () => { ease.value = defaultPresetEase(type.value); };
    saveEffectParameters = () => {
      clip[key] = { type: type.value, duration: length.valueAsNumber, ease: ease.value };
      fitClipAnimations(clip);
    };
  } else if (key === 'chartGrowth') {
    const duration = effectNumber('Duración (s)', clip.chart.growDuration, 0, 10);
    saveEffectParameters = () => { clip.chart = { ...clip.chart, growDuration: duration.valueAsNumber }; };
  } else if (key === 'gainDb') {
    const gain = effectNumber('Ganancia (dB)', clip.gainDb, minClipGainDb, maxClipGainDb, 0.1);
    saveEffectParameters = () => { clip.gainDb = gain.valueAsNumber; };
  } else if (key === 'noiseReduction') {
    const noise = clip.noiseReduction;
    const strength = effectNumber('Intensidad (%)', noise.strength, 0, 100, 1);
    const mode = noise.mode === 'sample' ? effectSelect('Modo', { sample: 'Con la muestra guardada', auto: 'Automático' }, noise.mode) : null;
    saveEffectParameters = () => {
      clip.noiseReduction = mode?.value === 'sample' ? { ...noise, strength: strength.valueAsNumber } :
        { mode: 'auto', strength: strength.valueAsNumber };
    };
  } else {
    saveEffectParameters = undefined;
    effectParameterControls.append(element('p', 'hint', 'La normalización de picos tiene un objetivo fijo de −1 dBFS.'));
  }
  effectParameterDialog.showModal();
}

effectParameterForm.onsubmit = event => {
  event.preventDefault();
  if (busy || !saveEffectParameters || !state.clips.includes(parameterEffect.clip)) return;
  recordEdit();
  saveEffectParameters();
  effectParameterDialog.close();
  refreshProjectDirty();
  render();
  notice('Efecto actualizado.');
};
