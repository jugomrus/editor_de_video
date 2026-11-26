'use strict';

function generatedAssetOf(key) {
  return [textAsset, shapeAsset, subtitleAsset, chartAsset].find(asset => asset.id === key);
}

function isGeneratedClip(clip) {
  return Boolean(clip.text || clip.shape || clip.subtitles || clip.chart);
}

function isStillKind(kind) {
  return ['image', 'text', 'shape', 'chart'].includes(kind);
}

function generatedSurface(clip, width, height, time, visual) {
  const elapsed = Math.max(0, time - clip.start);
  if (clip.text) return textSurface(clip.text, width, height, clip.textAnim, elapsed);
  if (clip.shape) return shapeSurface(clip.shape, width, height, visual.grow);
  if (clip.subtitles) return subtitleSurface(clip, width, height, time);
  return chartSurface(clip.chart, width, height, elapsed);
}

function drawGeneratedClip(context, surface, rect) {
  if (surface) context.drawImage(surface.canvas, -rect.drawWidth / 2, -rect.drawHeight / 2, rect.drawWidth, rect.drawHeight);
}

function updateGeneratedCompositionLayer(layer, surface) {
  if (layer.surface === surface) return;
  layer.surface = surface;
  const canvas = layer.media;
  canvas.width = surface?.canvas.width ?? 1;
  canvas.height = surface?.canvas.height ?? 1;
  if (surface) canvas.getContext('2d').drawImage(surface.canvas, 0, 0);
}

function drawGeneratedSample(canvas, surface, opacity = 1, transform = defaultTransform) {
  const rect = textCompositionRect(canvas.width, canvas.height, surface, transform || defaultTransform);
  const context = canvas.getContext('2d');
  context.save();
  context.globalAlpha = opacity;
  context.translate(rect.cx, rect.cy);
  context.scale(rect.flipX, rect.flipY);
  context.rotate(rect.radians);
  drawGeneratedClip(context, surface, rect);
  context.restore();
}

function addGeneratedClip(asset, property, value, { start = state.time, length, ...fields } = {}) {
  start = Math.max(0, start);
  const end = duration();
  const defaultLength = end > start ? Math.min(assetLength(asset), end - start) : assetLength(asset);
  length = Math.min(length ?? defaultLength, maxTimeline - start, asset.duration);
  if (length <= epsilon) { notice('Mueve el cursor a un punto anterior para añadir el clip.'); return null; }
  if (end > 0 && start + length > end + epsilon &&
      !confirm('Este clip amplía el montaje hasta ' + previewClockText(start + length) + '. ¿Añadirlo?')) return null;
  const clip = fitClipAnimations({ id: id(), asset: asset.id, start, offset: 0, length, track: 0, [property]: value, ...fields });
  // Reutiliza una pista libre por encima de las capas que coinciden en el tiempo.
  const overlap = state.clips.filter(item => kindOf(item) === 'video' && item.start < endOf(clip) - epsilon && endOf(item) > start + epsilon);
  const limit = overlap.reduce((top, item) => Math.min(top, item.track), state.tracks.length);
  const free = state.tracks.findIndex((item, index) => item.kind === 'video' && index < limit);
  recordEdit();
  clip.track = free < 0 ? prependVisualTrack() : free;
  state.clips.push(clip);
  selectInsertedClip(clip);
  if (end > start && length < assetLength(asset) - epsilon && isStillKind(asset.kind)) {
    notice('Duración ajustada al final del montaje · ' + previewClockText(length) + '.');
  }
  return clip;
}

function openGeneratedEditor(clip) {
  if (clip.text) openTextEditor(clip);
  else if (clip.shape) openShapeEditor(clip);
  else if (clip.subtitles) openSubtitleEditor(clip);
  else if (clip.chart) openChartEditor(clip);
}
