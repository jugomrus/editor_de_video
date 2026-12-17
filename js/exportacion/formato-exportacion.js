'use strict';

const exportSizePresets = new Map([[480, 854], [720, 1280], [1080, 1920], [1440, 2560], [2160, 3840]]);
const previewOptionIds = ['exportOrientation', 'exportResolution', 'exportFit', 'exportWidth', 'exportHeight', 'exportFrameRate'];
const evenExportSize = value => Math.max(2, 2 * Math.round(value / 2));
const hasVideoDimensions = media =>
  [media?.videoWidth, media?.videoHeight].every(value => Number.isSafeInteger(value) && value > 0);

const standardFrameRates = [24, 25, 30, 48, 50, 60];
// El MP4 necesita una frecuencia entera: las enteras se respetan (16, 48…) y las fraccionarias (23,976, 29,97…)
// se llevan a la estándar más cercana.
function standardFrameRate(rate) {
  if (!Number.isFinite(rate) || rate <= 0) return 30;
  if (Number.isInteger(rate) && rate <= 240) return rate;
  return standardFrameRates.reduce((nearest, fps) => Math.abs(fps - rate) < Math.abs(nearest - rate) ? fps : nearest);
}

// Irregularidad del reparto de fotogramas de una fuente a `source` fps dentro de una salida a `output` fps.
// 0 = cadencia uniforme (cada imagen dura lo mismo); cuanto mayor, más tirones se perciben.
const cadenceCosts = new Map();
function frameCadenceCost(source, output) {
  const key = source.toFixed(3) + ':' + output;
  if (cadenceCosts.has(key)) return cadenceCosts.get(key);
  const frames = output * 4, ratio = source / output;
  const index = frame => Math.floor(frame * ratio + 0.02);
  let cost;
  if (ratio <= 1) {
    const holds = [];
    let run = 1;
    for (let frame = 1; frame <= frames; frame++) {
      if (index(frame) === index(frame - 1)) run++;
      else { holds.push(run); run = 1; }
    }
    cost = holds.length ? (Math.max(...holds) - Math.min(...holds)) / (frames / holds.length) : 1;
  } else {
    const steps = [];
    for (let frame = 1; frame <= frames; frame++) steps.push(index(frame) - index(frame - 1));
    cost = (Math.max(...steps) - Math.min(...steps)) / ratio;
  }
  cadenceCosts.set(key, cost);
  return cost;
}

// Elige sola la frecuencia de salida mirando a qué velocidad se ven realmente los vídeos del montaje
// (frecuencia del archivo × velocidad del clip), ponderando por lo que dura cada uno en pantalla.
// Busca la que reparte los fotogramas de forma uniforme sin perder fluidez: 16 fps → 48, 15 → 30, 25 → 25…
function automaticFrameRate(limit = 60) {
  const sources = new Map();
  for (const clip of state.clips) {
    if (isGeneratedClip(clip) || state.tracks[clip.track]?.kind === 'audio') continue;
    const asset = assetOf(clip.asset);
    if (asset?.kind !== 'video' || !(asset.frameRate > 0)) continue;
    let rate = asset.frameRate * clipRate(clip);
    // 23,976 / 29,97 / 59,94 equivalen a 24 / 30 / 60: el desfase de 1/1000 no se nota.
    if (Math.abs(rate - Math.round(rate)) / rate < 0.0015) rate = Math.round(rate);
    const key = rate.toFixed(3);
    sources.set(key, { rate, weight: (sources.get(key)?.weight ?? 0) + Math.max(0.01, endOf(clip) - clip.start) });
  }
  if (!sources.size) return Math.min(30, limit);
  const candidates = new Set(standardFrameRates.filter(rate => rate <= limit));
  for (const { rate } of sources.values()) {
    const native = Math.round(rate);
    if (Math.abs(rate - native) < 0.01 && native >= 12 && native <= limit) candidates.add(native);
  }
  const total = [...sources.values()].reduce((sum, { weight }) => sum + weight, 0);
  let best, bestScore = Infinity;
  for (const output of candidates) {
    let score = 0;
    for (const { rate, weight } of sources.values()) {
      const smoothness = Math.min(rate, limit);
      const lost = Math.max(0, smoothness - output) / smoothness;
      score += weight / total * (frameCadenceCost(rate, output) * 100 + lost * 20);
    }
    if (!standardFrameRates.includes(output)) score += 0.4;
    if (output < 24) score += 0.4;
    score += output / 1000;
    if (score < bestScore) { best = output; bestScore = score; }
  }
  return best;
}

function exportErrorMessage(error) {
  if (/invalid video frame rate|frame rate.*positive integer/i.test(error.message)) {
    const choices = new Intl.ListFormat('es', { type: 'disjunction' }).format(standardFrameRates.map(String));
    return 'El formato necesita una frecuencia compatible. En Formato de salida → Fotogramas por segundo, elige ' +
      choices + ' fps y vuelve a exportar.';
  }
  return error.message;
}

function readExportSettings() {
  const orientation = $('exportOrientation').value;
  const resolution = $('exportResolution').value;
  const fit = $('exportFit').value;
  const chosen = Number($('exportFrameRate').value);
  const automatic = !chosen;
  const frameRate = automatic ? automaticFrameRate() : standardFrameRate(chosen);
  if (resolution !== 'custom') return { orientation, resolution, fit, frameRate, automaticFrameRate: automatic };

  const width = Number($('exportWidth').value), height = Number($('exportHeight').value);
  if (![width, height].every(value => Number.isInteger(value) && value >= 2 && value <= 3840 && value % 2 === 0)) {
    throw new Error('Introduce un ancho y un alto pares entre 2 y 3840 píxeles.');
  }
  if (width * height > 3840 * 2160) throw new Error('La resolución personalizada supera los 8,29 megapíxeles.');
  if ((orientation === 'square' && width !== height) || (orientation === 'landscape' && width <= height) || (orientation === 'portrait' && height <= width)) {
    throw new Error('Ajusta el ancho y el alto a la orientación elegida.');
  }
  return { orientation, resolution, fit, width, height, frameRate, automaticFrameRate: automatic };
}

function exportDimensions(first, settings = {}) {
  const { orientation = 'original', resolution = 'auto' } = settings;
  if (resolution === 'custom') return { width: settings.width, height: settings.height };

  const hasSourceSize = hasVideoDimensions(first);
  const sourceWidth = hasSourceSize ? first.videoWidth : 1280;
  const sourceHeight = hasSourceSize ? first.videoHeight : 720;
  const landscape = orientation === 'landscape' || (orientation === 'original' && sourceWidth >= sourceHeight);
  const preset = Number(resolution);
  const shortSide = exportSizePresets.has(preset) ? preset : 1080;
  const longSide = exportSizePresets.get(shortSide);
  const maxWidth = landscape ? longSide : shortSide;
  const maxHeight = landscape || orientation === 'square' ? shortSide : longSide;

  if (orientation !== 'original') {
    const factor = resolution === 'auto' ? Math.min(1, Math.min(sourceWidth, sourceHeight) / shortSide) : 1;
    return { width: evenExportSize(maxWidth * factor), height: evenExportSize(maxHeight * factor) };
  }

  const factor = Math.min(maxWidth / sourceWidth, maxHeight / sourceHeight, resolution === 'auto' ? 1 : Infinity);
  return { width: evenExportSize(sourceWidth * factor), height: evenExportSize(sourceHeight * factor) };
}

function sizeExportCanvas(canvas, first, settings) {
  const { width, height } = exportDimensions(first, settings);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
}

function drawExportFrame(context, canvas, layers, fit = 'contain', time = 0, frameRate = outputFrameRate, { isolated = false } = {}) {
  context.fillStyle = '#000';
  context.fillRect(0, 0, canvas.width, canvas.height);
  const visible = layers.filter(Boolean).sort((a, b) => b.clip.track - a.clip.track || a.clip.start - b.clip.start);
  for (const layer of visible) {
    const { media, clip, asset } = layer;
    const generated = isGeneratedClip(clip);
    if (!generated && !(media?.naturalWidth > 0 || (media?.readyState >= 2 && hasVideoDimensions(media)))) continue;
    const source = hasVideoDimensions(asset) ? asset : media;
    const { visual, surface, rect, crop, box } = visualLayerAt(clip, source, canvas.width, canvas.height, fit, time);
    if (generated && !surface) continue;
    context.save();
    if (box) {
      context.beginPath();
      context.rect(box.x, box.y, box.width, box.height);
      context.clip();
    }
    context.globalAlpha = visual.opacity;
    if ('filter' in context) context.filter = clipImageFilter(visual, canvas.width, canvas.height) || 'none';
    context.translate(rect.cx, rect.cy);
    context.scale(rect.flipX, rect.flipY);
    context.rotate(rect.radians);
    if (visual.reveal < 1) {
      context.beginPath();
      context.rect(-rect.drawWidth / 2, -rect.drawHeight / 2, rect.drawWidth * visual.reveal, rect.drawHeight);
      context.clip();
    }
    if (surface) drawGeneratedClip(context, surface, rect);
    else if (crop) context.drawImage(media, crop.x, crop.y, crop.w, crop.h,
      -rect.drawWidth / 2, -rect.drawHeight / 2, rect.drawWidth, rect.drawHeight);
    else context.drawImage(media, -rect.drawWidth / 2, -rect.drawHeight / 2, rect.drawWidth, rect.drawHeight);
    context.restore();
    const effect = isolated ? null : transitionFrame(clip.track, time);
    if (effect) {
      context.save();
      context.fillStyle = effect.color;
      context.globalAlpha = effect.opacity;
      context.fillRect(effect.left * canvas.width, 0, effect.width * canvas.width, canvas.height);
      context.restore();
    }
  }
  for (const { clip } of visible) {
    if (clip.blurZone) drawBlurZone(context, canvas, blurZoneRect(clip, time));
  }
  const fade = isolated ? 0 : finalFadeAt(time, frameRate);
  if (fade) {
    context.save();
    context.fillStyle = '#000';
    context.globalAlpha = fade;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.restore();
  }
}

const privacyCanvas = element('canvas');

// Conserva el encuadre del proyecto si un destino cambia la relación de aspecto de un fotograma con zonas protegidas.
function drawExportFrameWithLayout(context, canvas, layers, settings, time) {
  const layout = settings.privacyLayout;
  if (!layout) {
    drawExportFrame(context, canvas, layers, settings.fit, time, settings.frameRate);
    return;
  }
  const scale = Math.min(canvas.width / layout.width, canvas.height / layout.height);
  const width = Math.max(1, Math.min(canvas.width, Math.round(layout.width * scale)));
  const height = Math.max(1, Math.min(canvas.height, Math.round(layout.height * scale)));
  if (privacyCanvas.width !== width) privacyCanvas.width = width;
  if (privacyCanvas.height !== height) privacyCanvas.height = height;
  drawExportFrame(privacyCanvas.getContext('2d', { alpha: false }), privacyCanvas, layers, layout.fit, time, settings.frameRate);
  context.fillStyle = '#000';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(privacyCanvas, Math.floor((canvas.width - width) / 2), Math.floor((canvas.height - height) / 2));
}

function orientCustomExportSize() {
  const orientation = $('exportOrientation').value;
  const width = $('exportWidth'), height = $('exportHeight');
  const w = Number(width.value), h = Number(height.value);
  if (orientation === 'square' && Number.isFinite(w) && w >= 2) height.value = width.value;
  if ((orientation === 'landscape' && w < h) || (orientation === 'portrait' && h < w)) {
    [width.value, height.value] = [height.value, width.value];
  }
}

function setExportOptionsDisabled(disabled) {
  $('exportFormat').disabled = disabled;
  $('exportDestination').disabled = disabled;
  $('exportThumbnail').disabled = disabled;
  $('exportSrt').disabled = disabled;
  $('editExportFrame').disabled = disabled;
  $('startExport').disabled = disabled;
  $('sampleExport').disabled = disabled;
}

function exportReferenceAsset() {
  let firstVideo, firstImage;
  const earlier = (clip, reference) => !reference || clip.start < reference.start ||
    (clip.start === reference.start && clip.track < reference.track);
  for (const clip of state.clips) {
    if (kindOf(clip) !== 'video') continue;
    const asset = assetOf(clip.asset);
    if (asset?.kind === 'video' && earlier(clip, firstVideo)) firstVideo = clip;
    if (asset?.kind === 'image' && earlier(clip, firstImage)) firstImage = clip;
  }
  return assetOf((firstVideo ?? firstImage)?.asset);
}

function exportSizeLabel(width, height) { return width + ' × ' + height + ' px'; }

function updatePreviewFrame() {
  $('exportCustomSize').hidden = $('exportResolution').value !== 'custom';
  let settings;
  try { settings = readExportSettings(); }
  catch (error) { $('previewDimensions').textContent = error.message; return; }
  outputFrameRate = settings.frameRate;
  const { width, height } = exportDimensions(exportReferenceAsset(), settings);
  const frameStyle = $('previewFrame').style;
  frameStyle.setProperty('--preview-ratio', String(width / height));
  frameStyle.setProperty('--preview-fit', settings.fit || 'contain');
  setCompositionLayout(width, height, settings.fit);
  $('previewDimensions').textContent = exportSizeLabel(width, height) + ' · ' + formatFrameRate(settings.frameRate) + ' fps';
}

for (const id of previewOptionIds) {
  $(id).addEventListener(id === 'exportWidth' || id === 'exportHeight' ? 'input' : 'change', () => {
    if (id === 'exportOrientation' || id === 'exportResolution') orientCustomExportSize();
    updatePreviewFrame();
    refreshProjectDirty();
    if (id === 'exportFrameRate') { syncPreview(); renderTimeline(); }
    else if (state.source) seek(state.time);
  });
}
