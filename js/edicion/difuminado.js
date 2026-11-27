'use strict';

const defaultBlurZone = { x: 50, y: 50, endX: 50, endY: 50, width: 23, height: 22, strength: 28 };
const blurZoneFields = {
  x: ['Centro horizontal inicial (%)', 0, 100], y: ['Centro vertical inicial (%)', 0, 100],
  endX: ['Centro horizontal final (%)', 0, 100], endY: ['Centro vertical final (%)', 0, 100],
  width: ['Ancho (%)', 2, 100], height: ['Alto (%)', 2, 100], strength: ['Desenfoque (px a 1080p)', 12, 120],
};
const blurBuffer = element('canvas');
const blurMosaic = element('canvas');

function validBlurZone(clip, asset, kind) {
  return clip.blurZone === undefined || (kind === 'video' && ['video', 'image'].includes(asset.kind) &&
    clip.blurZone && Object.entries(blurZoneFields).every(([key, [, min, max]]) =>
      Number.isFinite(clip.blurZone[key]) && clip.blurZone[key] >= min && clip.blurZone[key] <= max));
}

function blurZoneCenter(clip, time) {
  const { x, y, endX, endY } = clip.blurZone;
  const progress = clampComposition((time - clip.start) / clip.length, 0, 1);
  return { x: x + (endX - x) * progress, y: y + (endY - y) * progress };
}

function cropBlurMovement(previous, next) {
  if (!previous.blurZone) return next;
  const start = blurZoneCenter(previous, next.start);
  const end = blurZoneCenter(previous, endOf(next));
  next.blurZone = { ...previous.blurZone, ...start, endX: end.x, endY: end.y };
  return next;
}

function blurZoneRect(clip, time) {
  const zone = clip.blurZone;
  const { x, y } = blurZoneCenter(clip, time);
  return {
    x: clampComposition(x - zone.width / 2, 0, 100 - zone.width),
    y: clampComposition(y - zone.height / 2, 0, 100 - zone.height),
    width: zone.width, height: zone.height, strength: zone.strength,
  };
}

function syncBlurZones(clips, time) {
  const zones = clips.filter(clip => clip.blurZone);
  let layer = $('previewBlurZones');
  if (!zones.length) {
    layer?.replaceChildren();
    return;
  }
  if (!layer) {
    layer = element('div', 'previewBlurZones');
    layer.id = 'previewBlurZones';
    layer.setAttribute('aria-hidden', 'true');
    compositionFrame.append(layer);
  }
  while (layer.children.length > zones.length) layer.lastElementChild.remove();
  while (layer.children.length < zones.length) layer.append(element('div', 'previewBlurZone'));
  const bounds = compositionFrame.getBoundingClientRect();
  zones.forEach((clip, index) => {
    const { x, y, width, height, strength } = blurZoneRect(clip, time);
    const style = layer.children[index].style;
    Object.assign(style, { left: x + '%', top: y + '%', width: width + '%', height: height + '%' });
    style.backdropFilter = 'blur(' + strength * Math.min(bounds.width, bounds.height) / 1080 + 'px)';
  });
}

function drawBlurZone(context, canvas, zone) {
  const { width, height } = canvas;
  const x = Math.floor(zone.x * width / 100), y = Math.floor(zone.y * height / 100);
  const right = Math.min(width, Math.ceil((zone.x + zone.width) * width / 100));
  const bottom = Math.min(height, Math.ceil((zone.y + zone.height) * height / 100));
  const w = right - x, h = bottom - y;
  const blur = Math.max(1, zone.strength * Math.min(width, height) / 1080);
  const pad = Math.ceil(blur * 3);
  const left = x - pad, top = y - pad;
  const bufferWidth = w + 2 * pad, bufferHeight = h + 2 * pad;
  if (blurBuffer.width !== bufferWidth) blurBuffer.width = bufferWidth;
  if (blurBuffer.height !== bufferHeight) blurBuffer.height = bufferHeight;
  const buffer = blurBuffer.getContext('2d', { alpha: false });
  const fromX = Math.max(0, left), fromY = Math.max(0, top);
  const toX = Math.min(width, right + pad), toY = Math.min(height, bottom + pad);
  const offsetX = fromX - left, offsetY = fromY - top;
  const contentWidth = toX - fromX, contentHeight = toY - fromY;
  buffer.drawImage(canvas, fromX, fromY, contentWidth, contentHeight, offsetX, offsetY, contentWidth, contentHeight);
  if (offsetX) buffer.drawImage(blurBuffer, offsetX, offsetY, 1, contentHeight, 0, offsetY, offsetX, contentHeight);
  if (toX < left + bufferWidth) {
    const after = offsetX + contentWidth;
    buffer.drawImage(blurBuffer, after - 1, offsetY, 1, contentHeight, after, offsetY, bufferWidth - after, contentHeight);
  }
  if (offsetY) buffer.drawImage(blurBuffer, 0, offsetY, bufferWidth, 1, 0, 0, bufferWidth, offsetY);
  if (toY < top + bufferHeight) {
    const after = offsetY + contentHeight;
    buffer.drawImage(blurBuffer, 0, after - 1, bufferWidth, 1, 0, after, bufferWidth, bufferHeight - after);
  }
  context.save();
  context.beginPath();
  context.rect(x, y, w, h);
  context.clip();
  if ('filter' in context) {
    context.fillStyle = '#15181a';
    context.fillRect(x, y, w, h);
    context.filter = 'blur(' + blur + 'px)';
    context.drawImage(blurBuffer, left, top);
  } else {
    blurMosaic.width = Math.max(1, Math.round(w / Math.max(8, blur)));
    blurMosaic.height = Math.max(1, Math.round(h / Math.max(8, blur)));
    blurMosaic.getContext('2d').drawImage(blurBuffer, x - left, y - top, w, h,
      0, 0, blurMosaic.width, blurMosaic.height);
    context.imageSmoothingEnabled = false;
    context.drawImage(blurMosaic, x, y, w, h);
  }
  context.restore();
}

function openBlurZone(clip = visualMediaClip()) {
  if (!clip || busy) return;
  const asset = assetOf(clip.asset);
  if (!asset?.url) { notice('Vuelve a vincular el archivo para definir la zona.'); return; }
  pause();
  closeTool();
  const dialog = makeEditorDialog('Difuminar zona');
  dialog.classList.add('wideDialog');
  const form = dialog.querySelector('form');
  const help = element('p', 'hint', 'Coloca la zona en el inicio para mantenerla fija. Si el objeto se mueve, elige «Final del clip» y recoloca la zona.');
  const canvas = element('canvas', 'generatedSample blurZoneSample');
  canvas.setAttribute('aria-label', 'Muestra de la zona difuminada');
  const actions = element('div', 'actions');
  const controls = element('div', 'dialogGrid');
  const phase = element('select');
  phase.add(new Option('Inicio del clip', 'start'));
  phase.add(new Option('Final del clip', 'end'));
  const phaseLabel = element('label', 'exportFormat', 'Fotograma de referencia');
  phaseLabel.append(phase);
  const advanced = element('details', 'blurAdvanced');
  advanced.append(element('summary', '', 'Opciones avanzadas'), controls);
  const fields = {};
  for (const [key, [label, min, max]] of Object.entries(blurZoneFields)) {
    const field = element('label', 'exportFormat', label);
    const input = element('input');
    Object.assign(input, { type: 'number', min, max, value: (clip.blurZone ?? defaultBlurZone)[key], step: 'any', required: true });
    field.append(input);
    controls.append(field);
    fields[key] = input;
  }
  let endPositioned = fields.x.value !== fields.endX.value || fields.y.value !== fields.endY.value;
  const fixZone = effectAction('Mantener zona fija', () => {
    endPositioned = false;
    updateEndpoint(false);
    redraw();
  });
  fixZone.hidden = !endPositioned;
  function updateEndpoint(editingEnd) {
    if (editingEnd) endPositioned = true;
    if (!endPositioned) {
      fields.endX.value = fields.x.value;
      fields.endY.value = fields.y.value;
    }
    fixZone.hidden = !endPositioned;
  }
  const values = () => Object.fromEntries(Object.entries(fields).map(([key, input]) => [key, input.valueAsNumber]));
  let reader, request = 0;
  const controller = new AbortController();
  const settings = (() => { try { return readExportSettings(); } catch { return {}; } })();
  const size = exportDimensions(exportReferenceAsset(), settings);
  const scale = Math.min(1, 600 / Math.max(size.width, size.height));
  canvas.width = Math.max(1, Math.round(size.width * scale));
  canvas.height = Math.max(1, Math.round(size.height * scale));
  const moment = () => phase.value === 'end' ? Math.max(clip.start, endOf(clip) - 1 / outputFrameRate) : clip.start;
  const redraw = () => {
    if (!reader?.ready || !form.checkValidity()) return;
    const sample = { ...clip, animIn: undefined, animOut: undefined, blurZone: undefined };
    const context = canvas.getContext('2d');
    drawExportFrame(context, canvas, [{ clip: sample, asset, media: reader.media }], settings.fit, moment(), settings.frameRate, { isolated: true });
    const marked = { ...clip, blurZone: values() };
    const zone = blurZoneRect(marked, phase.value === 'end' ? endOf(clip) : clip.start);
    drawBlurZone(context, canvas, zone);
    context.strokeStyle = '#ffd477';
    context.lineWidth = 2;
    context.strokeRect(zone.x * canvas.width / 100, zone.y * canvas.height / 100, zone.width * canvas.width / 100, zone.height * canvas.height / 100);
  };
  async function loadFrame() {
    const current = ++request;
    reader?.dispose();
    const active = createExportReader({ clip, asset, offset: visualSourceTime(clip, moment()) }, null, controller.signal);
    reader = active;
    await active.prepared;
    if (current !== request || controller.signal.aborted) return;
    if (active.error) { help.textContent = active.error.message; return; }
    redraw();
  }
  function moveZone(event) {
    const bounds = canvas.getBoundingClientRect();
    const end = phase.value === 'end';
    fields[end ? 'endX' : 'x'].value = Math.round(clampComposition((event.clientX - bounds.left) / bounds.width * 100, 0, 100));
    fields[end ? 'endY' : 'y'].value = Math.round(clampComposition((event.clientY - bounds.top) / bounds.height * 100, 0, 100));
    updateEndpoint(end);
    redraw();
  }
  canvas.onpointerdown = event => { canvas.setPointerCapture(event.pointerId); moveZone(event); };
  canvas.onpointermove = event => { if (canvas.hasPointerCapture(event.pointerId)) moveZone(event); };
  form.oninput = event => {
    const input = event.target;
    if (input === fields.x || input === fields.y || input === fields.endX || input === fields.endY) {
      updateEndpoint(input === fields.endX || input === fields.endY);
    }
    redraw();
  };
  phase.onchange = loadFrame;
  actions.append(effectAction('Cancelar', () => dialog.close()), fixZone);
  if (clip.blurZone) actions.append(effectAction('Eliminar efecto', () => {
    dialog.close();
    removeAppliedEffects([{ clip, key: 'blurZone' }]);
  }));
  actions.append(element('button', 'primary', 'Aplicar'));
  form.append(help, phaseLabel, canvas, advanced, actions);
  form.onsubmit = event => {
    event.preventDefault();
    const blurZone = values();
    if (!validBlurZone({ blurZone }, asset, 'video')) return;
    recordEdit();
    clip.blurZone = blurZone;
    dialog.close();
    editClips(state.clips, 'Zona difuminada aplicada.');
  };
  dialog.addEventListener('close', () => { controller.abort(); reader?.dispose(); }, { once: true });
  dialog.showModal();
  loadFrame();
}

$('blurClipZone').onclick = () => openBlurZone();
