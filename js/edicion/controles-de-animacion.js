'use strict';

const cameraEase = $('cameraEase');
const cameraVisualInputs = [
  { input: $('cameraOpacity'), property: 'opacity', factor: 100, max: 1 },
  { input: $('cameraBlur'), property: 'blur', factor: 1, max: 60 },
];
const easeOptions = () => Object.entries(easingLabels).map(([value, label]) => new Option(label, value));
cameraEase.replaceChildren(...easeOptions());

function updateCameraVisualControls(enabled, key, transform) {
  for (const { input, property, factor } of cameraVisualInputs) {
    input.disabled = !enabled;
    if (document.activeElement !== input) input.value = enabled ? Math.round(transform[property] * factor * 100) / 100 : '';
  }
  cameraEase.disabled = !key;
  cameraEase.value = key?.ease ?? 'smooth';
}

for (const { input, property, factor, max } of cameraVisualInputs) input.onchange = () => {
  const clip = editableCameraClip();
  if (!clip) return;
  const transform = compositionTransformAt(clip, state.time);
  if (Number.isFinite(input.valueAsNumber)) {
    transform[property] = clampComposition(input.valueAsNumber / factor, 0, max);
    commitCameraTransform(clip, transform);
  }
  input.value = Math.round(transform[property] * factor * 100) / 100;
};

cameraEase.onchange = () => {
  const clip = editableCameraClip();
  const key = clip && cameraKeyAt(clip, state.time);
  if (!key || (key.ease ?? 'smooth') === cameraEase.value) return;
  recordEdit();
  clip.cameraKeys = clip.cameraKeys.map(item => item === key ? { ...item, ease: cameraEase.value } : item);
  refreshCameraTimeline();
};

const presetControls = new Map();
const defaultPresetEase = type => type === 'pop' ? 'spring' : 'smooth';
for (const [property, label] of [['animIn', 'Entrada'], ['animOut', 'Salida']]) {
  const group = element('div', 'actions');
  const type = element('select');
  type.append(new Option('Ninguna', ''), ...Object.entries(animationLabels).map(([value, name]) => new Option(name, value)));
  const duration = element('input');
  Object.assign(duration, { type: 'number', min: '0.1', max: '10', step: 'any' });
  const ease = element('select');
  ease.append(...easeOptions());
  for (const [title, control] of [[label, type], ['Duración (s)', duration], ['Curva', ease]]) {
    const caption = element('label', '', title + ' ');
    caption.append(control);
    group.append(caption);
    control.onchange = () => {
      const clip = selectedPresetClip();
      if (!clip || playing || busy) return;
      const time = Number.isFinite(duration.valueAsNumber) ? clampComposition(duration.valueAsNumber, 0.1, 10) : 0.6;
      const curve = control === type ? defaultPresetEase(type.value) : ease.value;
      setClipPreset(clip, property, type.value ? { type: type.value, duration: time, ease: curve } : undefined);
    };
  }
  $('presetControls').append(group);
  presetControls.set(property, { type, duration, ease });
}

function selectedPresetClip() {
  const selected = selectedClips().filter(clip => kindOf(clip) === 'video');
  return !state.source && selected.length === 1 ? selected[0] : undefined;
}

function updatePresetControls() {
  const clip = selectedPresetClip();
  const disabled = !clip || playing || busy;
  $('previewAnimation').disabled = disabled;
  const mediaField = $('setMediaField');
  mediaField.disabled = disabled || !['image', 'video'].includes(assetOf(clip?.asset)?.kind);
  mediaField.textContent = clip?.field ? 'Campo: ' + clip.field : 'Asignar campo de archivo';
  for (const [property, { type, duration, ease }] of presetControls) {
    const preset = clip?.[property];
    type.disabled = disabled;
    type.querySelector('[value=grow]').disabled = !clip?.shape;
    duration.disabled = ease.disabled = disabled || !preset;
    type.value = preset?.type ?? '';
    if (document.activeElement !== duration) duration.value = preset ? Math.round(preset.duration * 1000) / 1000 : 0.6;
    ease.value = preset?.ease ?? 'smooth';
  }
}

function setClipPreset(clip, property, preset) {
  recordEdit();
  if (preset) clip[property] = preset;
  else delete clip[property];
  fitClipAnimations(clip);
  render();
  updatePresetControls();
}

$('previewAnimation').onclick = () => {
  const clip = selectedPresetClip();
  if (!clip || playing || busy) return;
  seek(clip.start);
  animationPreviewEnd = endOf(clip);
  togglePlayback();
};

function addAnimationShades(button, clip) {
  for (const [key, className] of [['animIn', 'animInShade'], ['animOut', 'animOutShade']]) {
    if (!clip[key]) continue;
    const shade = element('span', className);
    shade.style.width = clip[key].duration / clip.length * 100 + '%';
    shade.setAttribute('aria-hidden', 'true');
    button.append(shade);
  }
}

function bindAnimationDrop(button, clip) {
  const accepts = effect => {
    const [edge, type] = (effect ?? '').split(':');
    return ['animIn', 'animOut'].includes(edge) && Object.hasOwn(animationPresets, type) && (type !== 'grow' || clip.shape);
  };
  bindEffectDrop(button, accepts, effect => {
    if (busy || playing) return;
    const [edge, type] = effect.split(':');
    selectPaletteEffect(null);
    setClipPreset(clip, edge, { type, duration: 0.6, ease: defaultPresetEase(type) });
  });
}

function createAnimationPalette() {
  const palette = $('animationPalette');
  for (const [type, label] of Object.entries(animationLabels)) {
    for (const [edge, caption] of [['animIn', 'Entrada'], ['animOut', 'Salida']]) {
      const button = element('button', 'effectPreset', caption + ' · ' + label);
      button.type = 'button';
      button.draggable = true;
      button.ondragstart = event => {
        draggedEffect = edge + ':' + type;
        event.dataTransfer.setData(effectDragType, draggedEffect);
        event.dataTransfer.effectAllowed = 'copy';
      };
      button.ondragend = () => { draggedEffect = null; };
      button.onclick = () => {
        const clip = selectedPresetClip();
        if (clip && !busy && !playing && (type !== 'grow' || clip.shape)) {
          setClipPreset(clip, edge, { type, duration: 0.6, ease: defaultPresetEase(type) });
        }
      };
      palette.append(button);
    }
  }
}
createAnimationPalette();
