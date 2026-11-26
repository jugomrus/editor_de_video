'use strict';

const colorFields = {
  brightness: ['Brillo', -100, 100], contrast: ['Contraste', -100, 100],
  saturation: ['Saturación', -100, 200], temperature: ['Temperatura', -100, 100],
};
const cropFields = {
  x: ['Centro horizontal (%)', 0, 100], y: ['Centro vertical (%)', 0, 100],
  width: ['Ancho conservado (%)', 5, 100], height: ['Alto conservado (%)', 5, 100],
};
const neutralColor = { brightness: 0, contrast: 0, saturation: 0, temperature: 0 };
const fullCrop = { format: 'manual', x: 50, y: 50, width: 100, height: 100 };
const cropFormats = { manual: 'Manual', portrait: 'Vertical · 9:16', square: 'Cuadrado · 1:1', landscape: 'Horizontal · 16:9' };
const effectAspect = { portrait: 9 / 16, square: 1, landscape: 16 / 9 };

function validVisualAdjustments(clip, asset, trackKind) {
  const { color, crop } = clip;
  if (color === undefined && crop === undefined) return true;
  const valid = (value, fields) => value && Object.entries(fields).every(([key, [, min, max]]) =>
    Number.isFinite(value[key]) && value[key] >= min && value[key] <= max);
  return trackKind === 'video' && ['video', 'image'].includes(asset.kind) &&
    (color === undefined || valid(color, colorFields)) &&
    (crop === undefined || (valid(crop, cropFields) && Object.hasOwn(cropFormats, crop.format)));
}

function clipImageFilter(visual, width, height) {
  const result = [visualBlur(visual, width, height)];
  if (visual.color) {
    const { brightness, contrast, saturation, temperature } = visual.color;
    result.push('brightness(' + (1 + brightness / 100) + ')', 'contrast(' + (1 + contrast / 100) + ')');
    if (Math.round(temperature)) result.push(temperatureFilter(Math.round(temperature)));
    result.push('saturate(' + (1 + saturation / 100) + ')');
  }
  return result.filter(Boolean).join(' ');
}

const temperatureFilters = new Map();
let colorFilterDefinitions;

function temperatureFilter(value) {
  if (temperatureFilters.has(value)) return temperatureFilters.get(value);
  const svgNode = (tag, attributes) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, setting] of Object.entries(attributes)) node.setAttribute(name, setting);
    return node;
  };
  if (!colorFilterDefinitions) {
    const svg = svgNode('svg', { width: 0, height: 0, 'aria-hidden': 'true' });
    colorFilterDefinitions = svgNode('defs', {});
    svg.append(colorFilterDefinitions);
    document.body.append(svg);
  }
  const name = 'temperature-' + value;
  const filter = svgNode('filter', { id: name, 'color-interpolation-filters': 'sRGB' });
  const transfer = svgNode('feComponentTransfer', {});
  transfer.append(svgNode('feFuncR', { type: 'linear', slope: 1 + value * 0.0018 }),
    svgNode('feFuncB', { type: 'linear', slope: 1 - value * 0.0026 }));
  filter.append(transfer);
  colorFilterDefinitions.append(filter);
  const css = 'url(#' + name + ')';
  temperatureFilters.set(value, css);
  return css;
}

function clipCropBounds(crop, source) {
  const width = source?.naturalWidth || source?.videoWidth;
  const height = source?.naturalHeight || source?.videoHeight;
  if (!crop || !width || !height) return null;
  const ratio = effectAspect[crop.format];
  const limitWidth = width * crop.width / 100;
  const limitHeight = height * crop.height / 100;
  const w = ratio ? Math.min(limitWidth, limitHeight * ratio) : limitWidth;
  const h = ratio ? w / ratio : limitHeight;
  const x = clampComposition(width * crop.x / 100 - w / 2, 0, width - w);
  const y = clampComposition(height * crop.y / 100 - h / 2, 0, height - h);
  return { x, y, w, h, width, height };
}

function placeCroppedPreview(media, rect, crop, reveal) {
  const { cx, cy, drawWidth, drawHeight } = rect;
  const { x, y, w, h, width, height } = crop;
  const sx = drawWidth / w, sy = drawHeight / h;
  placeCompositionNode(media, { x: cx - (x + w / 2) * sx, y: cy - (y + h / 2) * sy, width: width * sx, height: height * sy });
  media.style.transformOrigin = (x + w / 2) / width * 100 + '% ' + (y + h / 2) / height * 100 + '%';
  const edges = [y / height, 1 - (x + w * reveal) / width, 1 - (y + h) / height, x / width];
  media.style.clipPath = 'inset(' + edges.map(edge => edge * 100 + '%').join(' ') + ')';
}

function autoClipColor(media) {
  const canvas = element('canvas');
  canvas.width = canvas.height = 64;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(media, 0, 0, 64, 64);
  const { data } = context.getImageData(0, 0, 64, 64);
  const values = [];
  let delta = 0, neutral = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
    values.push(0.213 * r + 0.715 * g + 0.072 * b);
    if (Math.max(r, g, b) - Math.min(r, g, b) < 45) { delta += b - r; neutral++; }
  }
  if (!values.length) return { ...neutralColor };
  values.sort((a, b) => a - b);
  const percentile = fraction => values[Math.floor((values.length - 1) * fraction)];
  return {
    brightness: Math.round(clampComposition((125 - percentile(0.5)) * 0.33, -24, 28)),
    contrast: Math.round(clampComposition((165 - (percentile(0.95) - percentile(0.05))) * 0.23, -12, 25)),
    saturation: 5,
    temperature: neutral ? Math.round(clampComposition(delta / neutral, -20, 20)) : 0,
  };
}

function visualMediaClip(clips = selectedClips()) {
  const items = clips.filter(clip => kindOf(clip) === 'video' && ['video', 'image'].includes(assetOf(clip.asset)?.kind));
  return items.length === 1 ? items[0] : null;
}

async function withClipFrame(clip, asset, time, signal, operation) {
  const reader = createExportReader({ clip, asset, offset: Math.max(0, clipSourceTime(clip, time)) }, null, signal);
  try {
    await reader.prepared;
    signal.throwIfAborted();
    if (reader.error) throw reader.error;
    return await operation(reader.media);
  } finally { reader.dispose(); }
}

function openVisualAdjustment(clip, key) {
  if (busy || !clip) return;
  const asset = assetOf(clip.asset);
  if (!asset?.url) { notice('Vuelve a vincular el archivo para ver una muestra.'); return; }
  pause();
  closeTool();
  const isColor = key === 'color';
  const defaults = isColor ? neutralColor : fullCrop;
  const fields = isColor ? colorFields : cropFields;
  const title = isColor ? 'Ajustar color' : 'Recortar y reencuadrar';
  const dialog = makeEditorDialog(title);
  const form = dialog.querySelector('form');
  const canvas = element('canvas', 'generatedSample');
  canvas.setAttribute('aria-label', 'Vista previa del ajuste');
  const controls = element('div', 'dialogGrid');
  const actions = element('div', 'actions');
  const footer = element('div', 'adjustmentActions');
  const status = element('p', 'hint', 'Preparando fotograma…');
  status.setAttribute('role', 'status');
  const inputs = {};
  const initial = clip[key] ?? defaults;
  const time = clampComposition(state.time, clip.start, Math.max(clip.start, endOf(clip) - 1 / outputFrameRate));
  let media, comparing = false, presetSize;
  let manualSize = initial.format === 'manual' ? { width: initial.width, height: initial.height } : fullCrop;
  if (!isColor) {
    inputs.format = element('select');
    inputs.format.replaceChildren(...Object.entries(cropFormats).map(([id, label]) => new Option(label, id)));
    inputs.format.value = initial.format;
    inputs.format = adjustmentField('Formato', inputs.format);
  }
  for (const [name, [label, min, max]] of Object.entries(fields)) {
    const input = element('input');
    Object.assign(input, { type: 'number', value: initial[name], min, max, step: 1, required: true });
    inputs[name] = adjustmentField(label, input);
  }
  function adjustmentField(label, input) {
    const field = element('label', 'exportFormat', label);
    field.append(input);
    controls.append(field);
    return input;
  }
  if (!isColor) {
    presetSize = element('input');
    Object.assign(presetSize, { type: 'number', min: 5, max: 100, step: 'any', required: true, value: 100 });
    adjustmentField('Tamaño del recorte (%)', presetSize);
    const full = clipCropBounds({ ...fullCrop, format: initial.format }, asset);
    const current = clipCropBounds(initial, asset);
    if (initial.format !== 'manual' && full && current) presetSize.value = clampComposition(100 * current.w / full.w, 5, 100);
  }
  const value = () => {
    const result = Object.fromEntries(Object.entries(inputs).map(([name, input]) =>
      [name, name === 'format' ? input.value : input.valueAsNumber]));
    if (presetSize && result.format !== 'manual') result.width = result.height = presetSize.valueAsNumber;
    return result;
  };
  let formatShown = initial.format;
  function updateCropReadout() {
    const preset = inputs.format.value !== 'manual';
    const changedFormat = formatShown !== inputs.format.value;
    presetSize.parentElement.hidden = !preset;
    presetSize.disabled = !preset;
    inputs.width.readOnly = inputs.height.readOnly = preset;
    if (preset) {
      const crop = presetSize.checkValidity() ? clipCropBounds(value(), media ?? asset) : null;
      inputs.width.value = crop ? +(100 * crop.w / crop.width).toFixed(2) : '';
      inputs.height.value = crop ? +(100 * crop.h / crop.height).toFixed(2) : '';
    } else if (changedFormat) {
      inputs.width.value = manualSize.width;
      inputs.height.value = manualSize.height;
    } else if (inputs.width.checkValidity() && inputs.height.checkValidity()) {
      manualSize = { width: inputs.width.valueAsNumber, height: inputs.height.valueAsNumber };
    }
    formatShown = inputs.format.value;
  }
  const fill = data => {
    for (const [name, input] of Object.entries(inputs)) input.value = data[name];
    if (presetSize) {
      presetSize.value = 100;
      manualSize = fullCrop;
    }
    redraw();
  };
  function redraw() {
    if (!isColor) updateCropReadout();
    if (!media || !form.checkValidity()) return;
    const changes = value();
    let settings;
    try { settings = readExportSettings(); } catch { settings = {}; }
    if (!isColor && changes.format !== 'manual') Object.assign(settings, { orientation: changes.format, resolution: '1080' });
    const size = exportDimensions(asset, settings);
    const scale = Math.min(1, 480 / Math.max(size.width, size.height));
    canvas.width = Math.round(size.width * scale);
    canvas.height = Math.round(size.height * scale);
    const sample = { ...clip, animIn: undefined, animOut: undefined, [key]: comparing ? undefined : changes };
    drawExportFrame(canvas.getContext('2d'), canvas, [{ clip: sample, asset, media }], settings.fit, time,
      settings.frameRate, { isolated: true });
  }
  const compare = effectAction('Ver antes', () => {
    comparing = !comparing;
    compare.textContent = comparing ? 'Ver después' : 'Ver antes';
    compare.setAttribute('aria-pressed', String(comparing));
    redraw();
  });
  compare.classList.add('compareAdjustment');
  compare.setAttribute('aria-pressed', 'false');
  const automatic = effectAction('Automático', () => { if (media) fill(autoClipColor(media)); });
  automatic.disabled = true;
  const apply = element('button', 'primary', 'Aplicar');
  const remove = effectAction('Eliminar efecto', () => {
    dialog.close();
    removeAppliedEffects([{ clip, key }]);
  });
  actions.append(effectAction('Cancelar', () => dialog.close()), compare);
  if (isColor) actions.append(automatic);
  actions.append(effectAction('Restablecer', () => fill(defaults)));
  if (clip[key]) actions.append(remove);
  footer.append(actions, apply);
  form.append(canvas, controls, status, footer);
  form.oninput = form.onchange = redraw;
  redraw();
  form.onsubmit = event => {
    event.preventDefault();
    const next = value();
    if (!validVisualAdjustments({ [key]: next }, asset, 'video')) return;
    const format = !isColor && next.format !== 'manual' ? next.format : null;
    recordEdit(undefined, Boolean(format));
    if (Object.keys(defaults).every(name => defaults[name] === next[name])) delete clip[key];
    else clip[key] = next;
    if (format) {
      $('exportOrientation').value = format;
      if ($('exportResolution').value === 'custom') $('exportResolution').value = '1080';
    }
    dialog.close();
    editClips(state.clips, title + ' · ajuste guardado.');
  };
  const controller = new AbortController();
  const closed = new Promise(resolve => dialog.addEventListener('close', () => {
    controller.abort();
    resolve();
  }, { once: true }));
  dialog.showModal();
  withClipFrame(clip, asset, time, controller.signal, image => {
    media = image;
    automatic.disabled = false;
    status.textContent = isColor ? 'Automático analiza este fotograma.' : 'El centro determina qué zona queda dentro del recorte. Los formatos predefinidos también ajustan la salida del proyecto.';
    redraw();
    return closed;
  }).catch(error => { if (!controller.signal.aborted) status.textContent = error.message; });
}

async function capturePreviewPng() {
  const button = $('captureClip');
  if (busy || button.disabled) return;
  const original = assetOf(state.source);
  const time = original ? sourceTime : state.time;
  const clips = original ? [] : compositionClipsAt(time);
  if (original ? !original.url || !['video', 'image'].includes(original.kind) : !clips.length) {
    notice('Sitúa el cursor donde se vea una imagen en la vista previa para capturarla.');
    return;
  }
  pause();
  syncPreview();
  const canvas = element('canvas');
  const controller = new AbortController();
  const readers = [];
  button.disabled = true;
  try {
    const context = canvas.getContext('2d');
    if (original) {
      const clip = { asset: original.id, track: 0, start: 0, offset: 0, length: original.duration };
      await withClipFrame(clip, original, time, controller.signal, media => {
        canvas.width = media.naturalWidth || media.videoWidth;
        canvas.height = media.naturalHeight || media.videoHeight;
        context.drawImage(media, 0, 0);
      });
    } else {
      const settings = readExportSettings();
      sizeExportCanvas(canvas, exportReferenceAsset(), settings);
      const layers = await Promise.all(clips.map(async clip => {
        const asset = assetOf(clip.asset);
        if (isGeneratedClip(clip)) return { clip, asset, media: null };
        const reader = createExportReader({ clip, asset, offset: Math.max(0, clipSourceTime(clip, time)) }, null, controller.signal);
        readers.push(reader);
        await reader.prepared;
        if (reader.error) throw reader.error;
        return { clip, asset, media: reader.media };
      }));
      drawExportFrame(context, canvas, layers, settings.fit, time, settings.frameRate);
    }
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('No se pudo generar el PNG.');
    const name = original?.name.replace(/\.[^.]+$/, '') ?? ($('projectName').value.trim() || 'Proyecto');
    downloadLocalFile(blob, name + '_fotograma_' + Math.round(time * 1000) + 'ms.png');
    notice('Fotograma de la vista previa guardado como PNG.');
  } catch (error) { notice(error.message); }
  finally {
    controller.abort();
    for (const reader of readers) reader.dispose();
    button.disabled = false;
  }
}

$('adjustClipColor').onclick = () => openVisualAdjustment(visualMediaClip(), 'color');
$('cropClipImage').onclick = () => openVisualAdjustment(visualMediaClip(), 'crop');
$('captureClip').onclick = capturePreviewPng;
