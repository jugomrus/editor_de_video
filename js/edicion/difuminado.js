'use strict';

const defaultBlurZone = { x: 50, y: 50, endX: 50, endY: 50, width: 23, height: 22, strength: 28 };
const blurZoneFields = {
  x: ['Centro horizontal inicial (%)', 0, 100], y: ['Centro vertical inicial (%)', 0, 100],
  endX: ['Centro horizontal final (%)', 0, 100], endY: ['Centro vertical final (%)', 0, 100],
  width: ['Ancho (%)', 2, 100], height: ['Alto (%)', 2, 100], strength: ['Desenfoque (px a 1080p)', 12, 120],
};
const blurBuffer = element('canvas');
const blurMosaic = element('canvas');

const blurKeyFields = ['x', 'y', 'width', 'height', 'strength'];
const maxBlurKeys = 300;

function validBlurZone(clip, asset, kind) {
  const zone = clip.blurZone;
  if (zone === undefined) return true;
  const inRange = (value, [, min, max]) => Number.isFinite(value) && value >= min && value <= max;
  return kind === 'video' && ['video', 'image'].includes(asset.kind) && Boolean(zone) &&
    Object.entries(blurZoneFields).every(([key, field]) => inRange(zone[key], field)) &&
    (zone.keys === undefined || (Array.isArray(zone.keys) && zone.keys.length >= 1 && zone.keys.length <= maxBlurKeys &&
      zone.keys.every((key, index, keys) => key && Number.isFinite(key.time) && key.time >= 0 &&
        key.time <= asset.duration + epsilon && (!index || key.time > keys[index - 1].time) &&
        blurKeyFields.every(name => inRange(key[name], blurZoneFields[name])))));
}

function blurZoneCenter(clip, time) {
  const { x, y, endX, endY } = clip.blurZone;
  const progress = clampComposition((time - clip.start) / clip.length, 0, 1);
  return { x: x + (endX - x) * progress, y: y + (endY - y) * progress };
}

// Los puntos clave usan el tiempo del archivo, como los de cámara: siguen al contenido al recortar o cambiar la velocidad.
function blurZoneAt(clip, time) {
  const zone = clip.blurZone;
  const pick = key => Object.fromEntries(blurKeyFields.map(name => [name, key[name]]));
  if (!zone.keys) return { ...pick(zone), ...blurZoneCenter(clip, time) };
  const source = clipSourceTime(clip, time), keys = zone.keys;
  const next = keys.findIndex(key => key.time > source);
  if (next === 0) return pick(keys[0]);
  if (next < 0) return pick(keys.at(-1));
  const before = keys[next - 1], after = keys[next];
  const progress = (source - before.time) / (after.time - before.time);
  return Object.fromEntries(blurKeyFields.map(name => [name, before[name] + (after[name] - before[name]) * progress]));
}

function withBlurKeys(zone, keys) {
  const first = keys[0], last = keys.at(-1);
  return { x: first.x, y: first.y, endX: last.x, endY: last.y, width: first.width, height: first.height,
    strength: first.strength, keys };
}

function keyedBlurZone(clip, zone) {
  if (zone.keys) return zone;
  const legacy = { ...clip, blurZone: zone };
  const ends = [clip.start, endOf(clip)].map(time => ({ time: clipSourceTime(clip, time), ...blurZoneAt(legacy, time) }))
    .sort((a, b) => a.time - b.time);
  if (ends[1].time - ends[0].time <= epsilon) ends.pop();
  return withBlurKeys(zone, ends);
}

function blurKeyIndex(zone, source, clip, time) {
  const tolerance = 0.5 * clipPlaybackRate(clip, time) / outputFrameRate;
  return zone.keys?.findIndex(key => Math.abs(key.time - source) < tolerance) ?? -1;
}

function upsertBlurKey(clip, zone, time, values) {
  const keyed = keyedBlurZone(clip, zone);
  const source = clipSourceTime(clip, time);
  const keys = [...keyed.keys];
  const index = blurKeyIndex(keyed, source, clip, time);
  const key = { time: index >= 0 ? keys[index].time : source, ...Object.fromEntries(blurKeyFields.map(name => [name, values[name]])) };
  if (index >= 0) keys[index] = key;
  else if (keys.length < maxBlurKeys) keys.push(key);
  return withBlurKeys(keyed, keys.sort((a, b) => a.time - b.time));
}

function cropBlurMovement(previous, next) {
  if (!previous.blurZone) return next;
  if (previous.blurZone.keys) return next;
  const start = blurZoneCenter(previous, next.start);
  const end = blurZoneCenter(previous, endOf(next));
  next.blurZone = { ...previous.blurZone, ...start, endX: end.x, endY: end.y };
  return next;
}

function blurZoneRect(clip, time) {
  const zone = blurZoneAt(clip, time);
  return {
    x: clampComposition(zone.x - zone.width / 2, 0, 100 - zone.width),
    y: clampComposition(zone.y - zone.height / 2, 0, 100 - zone.height),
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
  const help = element('p', 'hint');
  const canvas = element('canvas', 'generatedSample blurZoneSample');
  canvas.setAttribute('aria-label', 'Muestra de la zona difuminada');
  const actions = element('div', 'actions');
  const controls = element('div', 'dialogGrid');
  const lastFrame = Math.max(clip.start, endOf(clip) - 1 / outputFrameRate);
  const inside = time => Math.min(Math.max(time, clip.start), lastFrame);
  let draft = clip.blurZone ? structuredClone(clip.blurZone) : { ...defaultBlurZone };
  let cursor = inside(state.time);
  const phase = element('select');
  phase.add(new Option('Inicio del clip', 'start'));
  phase.add(new Option('Final del clip', 'end'));
  phase.add(new Option('Momento elegido (punto clave)', 'cursor'));
  phase.value = draft.keys ? 'cursor' : 'start';
  const phaseLabel = element('label', 'exportFormat', 'Fotograma de referencia');
  phaseLabel.append(phase);
  const timeline = element('input');
  Object.assign(timeline, { type: 'range', min: clip.start, max: lastFrame, step: 'any', value: cursor });
  const timeLabel = element('label', 'exportFormat', 'Momento del clip');
  const timeText = element('span');
  timeLabel.append(timeline, timeText);
  const keyStatus = element('p', 'hint');
  keyStatus.setAttribute('role', 'status');
  const keyActions = element('div', 'actions');
  const advanced = element('details', 'blurAdvanced');
  advanced.append(element('summary', '', 'Opciones avanzadas'), controls);
  const fields = {}, wrappers = {};
  for (const [key, [label, min, max]] of Object.entries(blurZoneFields)) {
    const field = element('label', 'exportFormat', label);
    const input = element('input');
    Object.assign(input, { type: 'number', min, max, step: 'any', required: true });
    field.append(input);
    controls.append(field);
    fields[key] = input;
    wrappers[key] = field;
  }
  const keyed = () => Boolean(draft.keys) || phase.value === 'cursor';
  const moment = () => phase.value === 'end' ? lastFrame : phase.value === 'cursor' ? cursor : clip.start;
  const marked = () => ({ ...clip, blurZone: draft });
  // Sin puntos clave, el final se dibuja en el límite exacto del clip, como en la versión anterior.
  const zoneMoment = () => !keyed() && phase.value === 'end' ? endOf(clip) : moment();
  const keyIndex = () => draft.keys ? blurKeyIndex(draft, clipSourceTime(clip, moment()), clip, moment()) : -1;
  let endPositioned = draft.x !== draft.endX || draft.y !== draft.endY;
  const fixZone = effectAction('Mantener zona fija', () => {
    endPositioned = false;
    Object.assign(draft, { endX: draft.x, endY: draft.y });
    refresh();
    redraw();
  });
  const neighbour = direction => {
    const times = (draft.keys ?? []).map(key => clipTimelineTime(clip, key.time))
      .filter(time => time >= clip.start - epsilon && time <= endOf(clip) + epsilon);
    const sorted = times.map(inside).sort((a, b) => a - b);
    const now = moment();
    return direction < 0 ? sorted.findLast(time => time < now - 1e-6) : sorted.find(time => time > now + 1e-6);
  };
  const goTo = time => { phase.value = 'cursor'; cursor = inside(time); timeline.value = cursor; refresh(); loadFrame(); };
  const previousKey = effectAction('◀ Punto anterior', () => { const time = neighbour(-1); if (time !== undefined) goTo(time); });
  const nextKey = effectAction('Punto siguiente ▶', () => { const time = neighbour(1); if (time !== undefined) goTo(time); });
  const addKey = effectAction('Añadir punto aquí', () => {
    draft = upsertBlurKey(clip, draft, moment(), blurZoneAt(marked(), moment()));
    refresh();
    redraw();
  });
  const removeKey = effectAction('Eliminar punto', () => {
    const index = keyIndex();
    if (index < 0 || draft.keys.length < 2) return;
    draft = withBlurKeys(draft, draft.keys.filter((_, position) => position !== index));
    refresh();
    redraw();
  });
  keyActions.append(previousKey, nextKey, addKey, removeKey);
  previousKey.setAttribute('aria-label', 'Ir al punto clave anterior');
  nextKey.setAttribute('aria-label', 'Ir al punto clave siguiente');
  function refresh() {
    const isKeyed = keyed();
    const zone = blurZoneAt(marked(), zoneMoment());
    for (const key of Object.keys(fields)) {
      const value = isKeyed && key in zone ? zone[key] : draft[key];
      if (Number.isFinite(value) && document.activeElement !== fields[key]) fields[key].value = Math.round(value * 100) / 100;
    }
    wrappers.endX.hidden = wrappers.endY.hidden = isKeyed;
    wrappers.x.firstChild.textContent = isKeyed ? 'Centro horizontal (%)' : blurZoneFields.x[0];
    wrappers.y.firstChild.textContent = isKeyed ? 'Centro vertical (%)' : blurZoneFields.y[0];
    timeLabel.hidden = phase.value !== 'cursor';
    timeText.textContent = ' ' + previewClockText(cursor);
    keyActions.hidden = keyStatus.hidden = !isKeyed;
    const count = draft.keys?.length ?? 0, index = keyIndex();
    keyStatus.textContent = count ? 'Puntos clave: ' + count + (index >= 0 ? ' · Este fotograma tiene un punto.' : ' · Entre puntos, la zona se interpola.') :
      'Coloca la zona: al cambiarla se crea un punto clave en este momento.';
    previousKey.disabled = neighbour(-1) === undefined;
    nextKey.disabled = neighbour(1) === undefined;
    removeKey.disabled = index < 0 || count < 2;
    fixZone.hidden = isKeyed || !endPositioned;
    help.textContent = isKeyed ? 'Elige un momento, coloca la zona y repite cuando el objeto cambie de dirección, tamaño o velocidad.' :
      'Coloca la zona en el inicio para mantenerla fija. Si el objeto se mueve, elige «Final del clip» o un momento concreto.';
  }
  function edit(values, editingEnd = false) {
    if (keyed()) {
      draft = upsertBlurKey(clip, draft, moment(), { ...blurZoneAt(marked(), moment()), ...values });
    } else {
      if (editingEnd) {
        endPositioned = true;
        Object.assign(draft, { endX: values.x ?? draft.endX, endY: values.y ?? draft.endY });
        delete values.x;
        delete values.y;
      }
      Object.assign(draft, values);
      if (!endPositioned) Object.assign(draft, { endX: draft.x, endY: draft.y });
    }
    refresh();
    redraw();
  }
  let reader, request = 0;
  const controller = new AbortController();
  const settings = (() => { try { return readExportSettings(); } catch { return {}; } })();
  const size = exportDimensions(exportReferenceAsset(), settings);
  const scale = Math.min(1, 600 / Math.max(size.width, size.height));
  canvas.width = Math.max(1, Math.round(size.width * scale));
  canvas.height = Math.max(1, Math.round(size.height * scale));
  const redraw = () => {
    if (!reader?.ready || !form.checkValidity()) return;
    const sample = { ...clip, animIn: undefined, animOut: undefined, blurZone: undefined };
    const context = canvas.getContext('2d');
    drawExportFrame(context, canvas, [{ clip: sample, asset, media: reader.media }], settings.fit, moment(), settings.frameRate, { isolated: true });
    const zone = blurZoneRect(marked(), zoneMoment());
    drawBlurZone(context, canvas, zone);
    context.strokeStyle = keyIndex() >= 0 ? '#ff7ac8' : '#ffd477';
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
    edit({ x: Math.round(clampComposition((event.clientX - bounds.left) / bounds.width * 100, 0, 100)),
      y: Math.round(clampComposition((event.clientY - bounds.top) / bounds.height * 100, 0, 100)) },
    !keyed() && phase.value === 'end');
  }
  canvas.onpointerdown = event => { canvas.setPointerCapture(event.pointerId); moveZone(event); };
  canvas.onpointermove = event => { if (canvas.hasPointerCapture(event.pointerId)) moveZone(event); };
  form.oninput = event => {
    const input = event.target;
    if (input === timeline) { cursor = inside(timeline.valueAsNumber); refresh(); return; }
    const key = Object.keys(fields).find(name => fields[name] === input);
    if (!key || !input.checkValidity()) return;
    if (key === 'endX' || key === 'endY') edit({ [key === 'endX' ? 'x' : 'y']: input.valueAsNumber }, true);
    else edit({ [key]: input.valueAsNumber });
  };
  timeline.onchange = loadFrame;
  phase.onchange = () => { refresh(); loadFrame(); };
  actions.append(effectAction('Cancelar', () => dialog.close()), fixZone);
  if (clip.blurZone) actions.append(effectAction('Eliminar efecto', () => {
    dialog.close();
    removeAppliedEffects([{ clip, key: 'blurZone' }]);
  }));
  actions.append(element('button', 'primary', 'Aplicar'));
  form.append(help, phaseLabel, timeLabel, canvas, keyStatus, keyActions, advanced, actions);
  form.onsubmit = event => {
    event.preventDefault();
    if (!validBlurZone({ blurZone: draft }, asset, 'video')) return;
    recordEdit();
    clip.blurZone = draft;
    dialog.close();
    editClips(state.clips, draft.keys ? 'Zona difuminada aplicada · ' + draft.keys.length + ' puntos clave.' : 'Zona difuminada aplicada.');
  };
  dialog.addEventListener('close', () => { controller.abort(); reader?.dispose(); }, { once: true });
  refresh();
  dialog.showModal();
  loadFrame();
}

$('blurClipZone').onclick = () => openBlurZone();
