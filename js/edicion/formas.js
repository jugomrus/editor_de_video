'use strict';

const shapeAsset = Object.freeze({ id: '@forma', name: 'Forma', kind: 'shape', duration: maxAssetLength });
const shapeTypes = { rect: 'Rectángulo', ellipse: 'Círculo o elipse', line: 'Línea', fullFrame: 'Fondo' };
const shapeFills = { solid: 'Sólido', linear: 'Degradado lineal', radial: 'Degradado radial', none: 'Sin relleno' };
const defaultShape = Object.freeze({
  type: 'rect', width: 40, height: 12, radius: 8, fill: { kind: 'solid', colors: ['#0b5394'], angle: 90 },
  stroke: 0, strokeColor: '#ffffff', opacity: 100, progress: 100,
});
const shapeRanges = { width: [1, 100], height: [1, 100], radius: [0, 250], stroke: [0, 80], opacity: [0, 100], progress: [0, 100] };
const shapeSurfaces = new WeakMap();
const validColor = value => typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);

function shapeDimension(shape, axis) {
  return shape.type === 'fullFrame' && !shape.customSize ? 100 : shape[axis];
}

function validClipShape(shape) {
  return Boolean(shape && Object.hasOwn(shapeTypes, shape.type) && shape.fill && Object.hasOwn(shapeFills, shape.fill.kind) &&
    (shape.customSize === undefined || typeof shape.customSize === 'boolean') &&
    Array.isArray(shape.fill.colors) && shape.fill.colors.length >= (['linear', 'radial'].includes(shape.fill.kind) ? 2 : 1) &&
    shape.fill.colors.length <= 4 && shape.fill.colors.every(color => validColor(color) || isTemplateMarker(color)) &&
    Number.isFinite(shape.fill.angle) && shape.fill.angle >= 0 && shape.fill.angle <= 360 && validColor(shape.strokeColor) &&
    Object.entries(shapeRanges).every(([key, [min, max]]) => Number.isFinite(shape[key]) && shape[key] >= min && shape[key] <= max));
}

function shapeSurface(shape, frameWidth, frameHeight, grow = 1) {
  const aspect = frameWidth / frameHeight;
  const cached = shapeSurfaces.get(shape);
  if (cached?.aspect === aspect && cached.grow === grow) return cached;
  const full = shape.type === 'fullFrame';
  const width = 1080 * Math.max(1, aspect) * shapeDimension(shape, 'width') / 100;
  const height = 1080 * Math.max(1, 1 / aspect) * shapeDimension(shape, 'height') / 100;
  const canvas = element('canvas');
  const raster = Math.min(1, 4096 / Math.max(width, height), Math.sqrt(4000000 / (width * height)));
  canvas.width = Math.max(1, Math.ceil(width * raster));
  canvas.height = Math.max(1, Math.ceil(height * raster));
  const ctx = canvas.getContext('2d');
  ctx.scale(canvas.width / width, canvas.height / height);
  const edge = Math.min(shape.stroke / 2, width / 2, height / 2);
  ctx.lineWidth = Math.max(1, edge * 2);
  ctx.strokeStyle = shape.strokeColor;
  const colors = shape.fill.colors.map(color => validColor(color) ? color : '#0b5394');
  ctx.fillStyle = colors[0];
  if (['linear', 'radial'].includes(shape.fill.kind)) {
    const angle = shape.fill.angle * Math.PI / 180;
    const dx = Math.sin(angle), dy = -Math.cos(angle);
    const extent = (Math.abs(dx) * width + Math.abs(dy) * height) / 2;
    const x = width / 2, y = height / 2;
    const gradient = shape.fill.kind === 'linear' ? ctx.createLinearGradient(x - dx * extent, y - dy * extent,
      x + dx * extent, y + dy * extent) : ctx.createRadialGradient(x, y, 0, x, y, Math.hypot(x, y));
    colors.forEach((color, index) => gradient.addColorStop(index / (colors.length - 1), color));
    ctx.fillStyle = gradient;
  }

  ctx.beginPath();
  ctx.rect(0, 0, width * shape.progress / 100 * grow, height);
  ctx.clip();
  ctx.beginPath();
  if (shape.type === 'ellipse') ctx.ellipse(width / 2, height / 2, width / 2 - edge, height / 2 - edge, 0, 0, Math.PI * 2);
  else if (shape.type === 'line') {
    ctx.moveTo(edge, height / 2);
    ctx.lineTo(width - edge, height / 2);
  } else if (!full && typeof ctx.roundRect === 'function') ctx.roundRect(edge, edge, width - 2 * edge, height - 2 * edge, shape.radius);
  else ctx.rect(edge, edge, width - 2 * edge, height - 2 * edge);
  if (shape.type !== 'line' && shape.fill.kind !== 'none') ctx.fill();
  if (shape.stroke || shape.type === 'line') ctx.stroke();
  const surface = { canvas, width, height, aspect, grow };
  shapeSurfaces.set(shape, surface);
  return surface;
}

const shapePresets = {
  rect: {}, ellipse: { type: 'ellipse', width: 20, height: 35.56 }, line: { type: 'line', height: 3, stroke: 8 },
  solid: { type: 'fullFrame' }, gradient: { type: 'fullFrame', fill: { kind: 'linear', colors: ['#0b5394', '#3d85c6'], angle: 90 } },
  progress: { height: 4 },
};
const shapeForm = $('shapeForm'), shapeDialog = $('shapeDialog');
let editingShape, selectedShapePreset;
const shapeInput = name => shapeForm.elements.namedItem(name);

const shapeColors = colorEditor($('shapeColors'), 'Colores del relleno', '#0b5394', drawShapeSample);

function fillShapeForm() {
  const type = shapeInput('type'), kind = shapeInput('kind');
  type.append(...Object.entries(shapeTypes).map(([key, label]) => new Option(label, key)));
  kind.append(...Object.entries(shapeFills).map(([key, label]) => new Option(label, key)));
  const controls = $('shapeNumbers');
  for (const [key, label] of Object.entries({
    width: 'Ancho (%)', height: 'Alto (%)', radius: 'Radio de esquinas (px)', stroke: 'Grosor del contorno (px)',
    opacity: 'Opacidad (%)', progress: 'Porción visible (%)', angle: 'Ángulo (°)',
  })) {
    const [min, max] = shapeRanges[key] ?? [0, 360];
    const caption = element('label', 'exportFormat', label);
    const input = element('input');
    Object.assign(input, { name: key, type: 'number', min, max, step: 'any', required: true });
    caption.append(input);
    if (key === 'progress') input.setAttribute('aria-describedby', 'shapeProgressHint');
    controls.append(caption);
  }
}

function formShape() {
  const shape = { type: shapeInput('type').value, strokeColor: shapeInput('strokeColor').value };
  for (const key of Object.keys(shapeRanges)) {
    const input = shapeInput(key);
    const [min, max] = shapeRanges[key];
    const value = input.valueAsNumber;
    shape[key] = input.disabled && !(value >= min && value <= max) ? defaultShape[key] : value;
  }
  if (shape.type === 'fullFrame') shape.customSize = true;
  const angle = shapeInput('angle');
  shape.fill = { kind: shapeInput('kind').value, angle: angle.disabled && !(angle.valueAsNumber >= 0 && angle.valueAsNumber <= 360) ? defaultShape.fill.angle : angle.valueAsNumber,
    colors: shapeColors.read() };
  return shape;
}

function openShapeEditor(clip = null, preset = 'rect') {
  if (busy) return;
  pause();
  syncPreview();
  editingShape = clip;
  selectedShapePreset = preset;
  const shape = clip?.shape ?? { ...defaultShape, ...shapePresets[preset] };
  for (const key of ['type', 'strokeColor', ...Object.keys(shapeRanges)]) shapeInput(key).value = shape[key];
  for (const axis of ['width', 'height']) shapeInput(axis).value = shapeDimension(shape, axis);
  shapeInput('kind').value = shape.fill.kind;
  shapeInput('angle').value = shape.fill.angle;
  shapeColors.set(shape.fill.colors);
  $('shapeStatus').textContent = '';
  shapeDialog.showModal();
  drawShapeSample();
}

function drawShapeSample() {
  const type = shapeInput('type').value, kind = shapeInput('kind').value;
  const hasStroke = type === 'line' || shapeInput('stroke').valueAsNumber > 0;
  const gradient = ['linear', 'radial'].includes(kind);
  shapeColors.limits(gradient ? 2 : 1, gradient ? 4 : 1);
  $('shapeColors').hidden = type === 'line' || kind === 'none';
  const fields = { kind: type !== 'line', angle: type !== 'line' && kind === 'linear',
    radius: type === 'rect', height: type !== 'line',
    strokeColor: hasStroke };
  for (const [name, visible] of Object.entries(fields)) {
    const input = shapeInput(name);
    input.disabled = !visible;
    input.closest('label').hidden = !visible;
  }
  const shape = formShape();
  const { width, height } = compositionSize;
  const sample = $('shapeSample');
  sample.width = Math.round(420 * Math.min(1, width / height));
  sample.height = Math.round(420 * Math.min(1, height / width));
  if (!validClipShape(shape)) return;
  const surface = shapeSurface(shape, width, height);
  drawGeneratedSample(sample, surface, shape.opacity / 100, editingShape && compositionTransformAt(editingShape, state.time));
}

fillShapeForm();
shapeForm.oninput = event => {
  if (event.target === shapeInput('type') && event.target.value === 'fullFrame') {
    for (const axis of ['width', 'height']) shapeInput(axis).value = 100;
  }
  drawShapeSample();
};
shapeForm.onsubmit = event => {
  event.preventDefault();
  const shape = formShape();
  if (!validClipShape(shape)) {
    $('shapeStatus').textContent = 'Revisa los valores. Usa entre dos y cuatro colores para un degradado.';
    return;
  }
  if (editingShape) {
    recordEdit();
    editingShape.shape = shape;
    render();
  } else {
    const animIn = selectedShapePreset === 'progress' ? { type: 'grow', duration: 0.6, ease: 'smooth' } : undefined;
    if (!addGeneratedClip(shapeAsset, 'shape', shape, animIn ? { animIn } : {})) {
      $('shapeStatus').textContent = 'Mueve el cursor a un punto anterior para añadir la forma.';
      return;
    }
  }
  shapeDialog.close();
};
$('cancelShape').onclick = () => shapeDialog.close();
$('shapeMenu').onclick = event => {
  const preset = event.target.closest('[data-shape]')?.dataset.shape;
  if (!preset) return;
  openShapeEditor(null, preset);
};
