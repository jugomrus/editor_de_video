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

function drawGeneratedSample(canvas, surface, opacity = 1) {
  const rect = textCompositionRect(canvas.width, canvas.height, surface, defaultTransform);
  const context = canvas.getContext('2d');
  context.save();
  context.globalAlpha = opacity;
  context.translate(rect.cx, rect.cy);
  drawGeneratedClip(context, surface, rect);
  context.restore();
}

function addGeneratedClip(asset, property, value, { start = state.time, length = assetLength(asset), ...fields } = {}) {
  start = Math.max(0, start);
  length = Math.min(length, maxTimeline - start, asset.duration);
  if (length <= epsilon) { notice('Mueve el cursor a un punto anterior para añadir el clip.'); return null; }
  const track = state.tracks[state.active]?.kind === 'video' ? state.active : state.tracks.findIndex(item => item.kind === 'video');
  const clip = fitClipAnimations({ id: id(), asset: asset.id, start, offset: 0, length, track, [property]: value, ...fields });
  recordEdit();
  if (track < 0 || !canPlace([clip])) clip.track = prependVisualTrack();
  state.clips.push(clip);
  selectInsertedClip(clip);
  return clip;
}

function openGeneratedEditor(clip) {
  if (clip.text) openTextEditor(clip);
  else if (clip.shape) openShapeEditor(clip);
  else if (clip.subtitles) openSubtitleEditor(clip);
  else if (clip.chart) openChartEditor(clip);
}
