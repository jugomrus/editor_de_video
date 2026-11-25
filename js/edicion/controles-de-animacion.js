'use strict';

const cameraEase = $('cameraEase');
const cameraVisualInputs = [
  { input: $('cameraOpacity'), property: 'opacity', factor: 100, max: 1 },
  { input: $('cameraBlur'), property: 'blur', factor: 1, max: 60 },
];
const easeOptions = () => Object.entries(easingLabels).map(([value, label]) => new Option(label, value));
cameraEase.replaceChildren(...easeOptions());

function updateCameraVisualControls(enabled, key, transform, hasKeys) {
  const message = hasKeys ? 'Ajustar opacidad o desenfoque guarda una clave en la posición del cursor.' :
    'Sin claves, la opacidad y el desenfoque se aplican a todo el clip.';
  if ($('cameraVisualMode').textContent !== message) $('cameraVisualMode').textContent = message;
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
  const mediaField = $('setMediaField');
  mediaField.disabled = disabled || !['image', 'video'].includes(assetOf(clip?.asset)?.kind);
  mediaField.textContent = clip?.field ? 'Editar campo de archivo · ' + clip.field : 'Asignar campo de archivo…';
  $('previewAnimation').disabled = disabled || !(clip.animIn || clip.animOut || clip.cameraKeys?.length || clip.textAnim || clip.chart?.growDuration);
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

function drawAnimationTile(canvas, clip, time) {
  const { x, y, opacity, scale, rotation, reveal, grow, blur } = presetModifier(clip, time);
  const ctx = canvas.getContext('2d');
  const { width, height } = canvas;
  ctx.clearRect(0, 0, width, height);
  ctx.save();
  ctx.translate(width * (0.5 + x), height * (0.5 + y));
  ctx.rotate(rotation * Math.PI / 180);
  ctx.scale(scale, scale);
  ctx.beginPath();
  ctx.rect(-20, -10, 40 * clampComposition(Math.min(reveal, grow), 0, 1), 20);
  ctx.clip();
  ctx.globalAlpha = clampComposition(opacity, 0, 1);
  ctx.filter = blur ? 'blur(' + blur / 6 + 'px)' : 'none';
  ctx.fillStyle = '#a3eb99';
  ctx.beginPath();
  ctx.roundRect(-20, -10, 40, 20, 3);
  ctx.fill();
  ctx.fillStyle = '#203427';
  ctx.fillRect(-13, -2, 16, 4);
  ctx.fillRect(7, -2, 6, 4);
  ctx.restore();
}

function animationTile(edge, type, label) {
  const button = element('button', 'effectPreset');
  const canvas = element('canvas');
  canvas.width = 92;
  canvas.height = 46;
  canvas.setAttribute('aria-hidden', 'true');
  button.append(canvas, element('span', '', label));
  button.type = 'button';
  button.title = type === 'grow' ? 'Crecer · para clips de forma' : label;
  button.draggable = true;
  const preset = { type, duration: 0.6, ease: defaultPresetEase(type) };
  const sample = { start: 0, length: preset.duration, [edge]: preset };
  const rest = sample.length * (edge === 'animIn' ? 0.36 : 0.64);
  let frame, restTimer;
  const reset = () => {
    cancelAnimationFrame(frame);
    clearTimeout(restTimer);
    drawAnimationTile(canvas, sample, rest);
  };
  const preview = () => {
    cancelAnimationFrame(frame);
    clearTimeout(restTimer);
    const start = performance.now();
    function draw(now) {
      const time = Math.min((now - start) / 1000, sample.length);
      drawAnimationTile(canvas, sample, time);
      if (time < sample.length) frame = requestAnimationFrame(draw);
      else if (edge === 'animOut') restTimer = setTimeout(reset, 220);
    }
    frame = requestAnimationFrame(draw);
  };
  drawAnimationTile(canvas, sample, rest);
  button.onpointerenter = button.onfocus = preview;
  button.onpointerleave = button.onblur = reset;
  button.ondragstart = event => {
    draggedEffect = edge + ':' + type;
    event.dataTransfer.setData(effectDragType, draggedEffect);
    event.dataTransfer.effectAllowed = 'copy';
  };
  button.ondragend = () => { draggedEffect = null; };
  button.onclick = () => {
    const clip = selectedPresetClip();
    if (!clip || busy || playing) return;
    if (type === 'grow' && !clip.shape) { notice('La animación Crecer se aplica a las formas.'); return; }
    setClipPreset(clip, edge, { ...preset });
  };
  return button;
}

function createAnimationPalette() {
  const palette = $('animationPalette');
  const tabs = element('div', 'actions animationTabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'Tipo de animación');
  const panels = [];
  function select(index, focus = false) {
    panels.forEach(({ tab, grid }, i) => {
      tab.setAttribute('aria-selected', String(i === index));
      tab.tabIndex = i === index ? 0 : -1;
      grid.hidden = i !== index;
    });
    if (focus) panels[index].tab.focus();
  }
  palette.append(tabs);
  for (const [index, [edge, caption]] of [['animIn', 'Entrada'], ['animOut', 'Salida']].entries()) {
    const tab = makeButton(caption, () => select(index));
    const grid = element('div', 'animationTiles');
    tab.type = 'button';
    tab.id = 'animation-tab-' + edge;
    grid.id = 'animation-grid-' + edge;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', grid.id);
    grid.setAttribute('role', 'tabpanel');
    grid.setAttribute('aria-labelledby', tab.id);
    tab.onkeydown = event => {
      const target = { ArrowLeft: 1 - index, ArrowRight: 1 - index, Home: 0, End: 1 }[event.key];
      if (target === undefined) return;
      event.preventDefault();
      select(target, true);
    };
    for (const [type, label] of Object.entries(animationLabels)) grid.append(animationTile(edge, type, label));
    tabs.append(tab);
    palette.append(grid);
    panels.push({ tab, grid });
  }
  select(0);
}
createAnimationPalette();
