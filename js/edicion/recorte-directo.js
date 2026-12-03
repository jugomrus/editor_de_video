'use strict';

const cropEdges = {
  top: ['superior', false, -1], bottom: ['inferior', false, 1],
  left: ['izquierdo', true, -1], right: ['derecho', true, 1],
};
const cropGhost = element('div', 'cropGhost');
const cropWindow = element('span', 'cropGhostWindow');
cropGhost.hidden = true;
cropGhost.setAttribute('aria-hidden', 'true');
cropGhost.append(cropWindow);

function cropEdgeAxis(rect, edge) {
  const [, horizontal, direction] = cropEdges[edge];
  const { cos, sin, flipX, flipY } = rect;
  return horizontal ? { horizontal, sign: direction * flipX, x: cos * flipX, y: sin * flipY } :
    { horizontal, sign: direction * flipY, x: -sin * flipX, y: cos * flipY };
}

function canCropDirectly(layer) {
  const clip = layer?.clip;
  return clip && !busy && !playing && !state.source && state.selection.has(clip.id) &&
    selectedClips().every(item => item === clip || (clip.linkId && item.linkId === clip.linkId)) &&
    ['video', 'image'].includes(assetOf(clip.asset)?.kind) && !clip.brandLogoWidth && !clip.cameraKeys?.length &&
    Boolean(layer.rect.drawWidth && layer.rect.drawHeight && clipCropBounds(fullCrop, layer.source));
}

function cropEdgeGesture(layer, cropEdge, point) {
  if (!canCropDirectly(layer)) return null;
  const { clip, rect, box, source } = layer;
  const bounds = clipCropBounds(clip.crop ?? fullCrop, source);
  const preset = clipLayoutAt(clip, state.time)?.preset;
  const fit = box ? (preset.startsWith('split') ? 'cover' : 'contain') : compositionFit;
  return { clip, rect, box, source, fit, bounds, cropEdge, point,
    pixelScale: rect.drawWidth / bounds.w, original: compositionTransformAt(clip, state.time) };
}

function cropEdgeDraft(gesture, point) {
  const axis = cropEdgeAxis(gesture.rect, gesture.cropEdge);
  const dx = point.x - gesture.point.x, dy = point.y - gesture.point.y;
  return cropEdgeDraftBy(gesture, (dx * axis.x + dy * axis.y) / gesture.pixelScale);
}

function cropEdgeDraftBy(gesture, distance, reset = false) {
  const { clip, bounds, rect, original, source, fit, pixelScale } = gesture;
  const axis = cropEdgeAxis(rect, gesture.cropEdge);
  const [origin, size, total] = axis.horizontal ? ['x', 'w', 'width'] : ['y', 'h', 'height'];
  const start = bounds[origin], length = bounds[size], end = start + length;
  const span = bounds[total], minimum = Math.min(length, span * cropFields[total][1] / 100);
  const from = axis.sign < 0 ? (reset ? 0 : clampComposition(start + distance, 0, end - minimum)) : start;
  const to = axis.sign > 0 ? (reset ? span : clampComposition(end + distance, start + minimum, span)) : end;
  const unchanged = { crop: clip.crop, transform: original, bounds, changed: false };
  if (Math.abs(from - start) < epsilon && Math.abs(to - end) < epsilon) return unchanged;

  const crop = cropFromBounds({ ...bounds, [origin]: from, [size]: to - from });
  if (crop && !validVisualAdjustments({ crop }, assetOf(clip.asset), 'video')) return null;
  const next = clipCropBounds(crop ?? fullCrop, source);
  if (['x', 'y', 'w', 'h'].every(key => Math.abs(next[key] - bounds[key]) < epsilon)) return unchanged;

  const { width, height } = gesture.box ?? compositionSize;
  // Conserva los píxeles por unidad de origen cuando cambia el factor de encaje.
  const unitFit = area => compositionRect(width, height, { videoWidth: area.w, videoHeight: area.h }, fit,
    { ...defaultTransform, rotation: rect.rotation }).drawWidth / area.w;
  const dx = (next.x + next.w / 2 - bounds.x - bounds.w / 2) * pixelScale;
  const dy = (next.y + next.h / 2 - bounds.y - bounds.h / 2) * pixelScale;
  const transform = {
    ...original,
    scale: original.scale * unitFit(bounds) / unitFit(next),
    x: original.x + rect.flipX * (dx * rect.cos - dy * rect.sin) / width,
    y: original.y + rect.flipY * (dx * rect.sin + dy * rect.cos) / height,
  };
  if (!validCompositionTransform(transform)) return null;
  return { crop, transform, bounds: next, changed: true, shrinking: next[size] < length };
}

function commitCropEdge(clip, draft) {
  if (!draft?.changed) return false;
  recordEdit();
  if (draft.crop) clip.crop = draft.crop;
  else delete clip.crop;
  clip.transform = draft.transform;
  updateCompositionGeometry();
  notice('Recorte del clip actualizado.');
  return true;
}

function updateCropGhost(layer, gesture) {
  const draft = gesture?.cropDraft;
  cropGhost.hidden = !draft?.shrinking;
  if (cropGhost.hidden) return;
  const { bounds, rect } = gesture;
  const next = draft.bounds;
  const pct = (value, total) => Math.max(0, value * 100 / total) + '%';
  placeCompositionNode(cropGhost, { x: rect.cx - rect.drawWidth / 2, y: rect.cy - rect.drawHeight / 2,
    width: rect.drawWidth, height: rect.drawHeight });
  cropGhost.style.transform = 'scale(' + rect.flipX + ', ' + rect.flipY + ') rotate(' + rect.rotation + 'deg)';
  Object.assign(cropWindow.style, {
    left: pct(next.x - bounds.x, bounds.w), right: pct(bounds.x + bounds.w - next.x - next.w, bounds.w),
    top: pct(next.y - bounds.y, bounds.h), bottom: pct(bounds.y + bounds.h - next.y - next.h, bounds.h),
  });
  const parent = layer.frame ?? compositionFrame;
  if (cropGhost.parentElement !== parent) parent.append(cropGhost);
}

const cropArrowDirections = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};

const cropEdgeHandles = Object.entries(cropEdges).map(([edge, [label, horizontal]]) => {
  const handle = element('button', 'cropEdgeHandle' + (horizontal ? ' vertical' : ''));
  handle.type = 'button';
  handle.hidden = true;
  handle.dataset.cropEdge = edge;
  handle.title = 'Recortar el borde ' + label + ' · Arrastra o usa las flechas · Doble clic para restablecer';
  handle.setAttribute('aria-label', handle.title);

  const getGesture = () => {
    if (!compositionGesture) return cropEdgeGesture(compositionLayers.get(selectedCompositionClip()?.id), edge);
  };
  handle.addEventListener('keydown', event => {
    const direction = cropArrowDirections[event.key];
    if (!direction) return;
    const gesture = getGesture();
    if (!gesture) return;
    event.preventDefault();
    const axis = cropEdgeAxis(gesture.rect, edge);
    const projection = direction[0] * axis.x + direction[1] * axis.y;
    if (Math.abs(projection) < epsilon) return;
    const span = axis.horizontal ? gesture.bounds.width : gesture.bounds.height;
    commitCropEdge(gesture.clip, cropEdgeDraftBy(gesture, Math.sign(projection) * span * (event.shiftKey ? 0.05 : 0.01)));
  });
  handle.addEventListener('dblclick', event => {
    event.preventDefault();
    const gesture = getGesture();
    if (gesture) commitCropEdge(gesture.clip, cropEdgeDraftBy(gesture, 0, true));
  });
  compositionFrame.append(handle);
  return handle;
});

function updateCropEdgeHandles(layer, enabled) {
  const visible = Boolean(enabled && canCropDirectly(layer));
  const keyed = Boolean(layer?.clip.cameraKeys?.length);
  $('cropClipImage').title = keyed ? 'Para clips con fotogramas clave de cámara, usa este diálogo de recorte.' : '';
  const gesture = compositionGesture?.cropEdge && compositionGesture.clip === layer?.clip ? compositionGesture : null;
  updateCropGhost(layer, visible ? gesture : null);
  for (const handle of cropEdgeHandles) {
    handle.hidden = !visible;
    if (!visible) continue;
    const { rect, box } = layer;
    const { width, height } = compositionSize;
    const axis = cropEdgeAxis(rect, handle.dataset.cropEdge);
    const span = axis.sign * (axis.horizontal ? rect.drawWidth : rect.drawHeight) / 2;
    const x = box ? clampComposition(rect.cx + span * axis.x, box.x, box.x + box.width) : rect.cx + span * axis.x;
    const y = box ? clampComposition(rect.cy + span * axis.y, box.y, box.y + box.height) : rect.cy + span * axis.y;
    handle.style.left = 'clamp(12px, ' + x * 100 / width + '%, calc(100% - 12px))';
    handle.style.top = 'clamp(12px, ' + y * 100 / height + '%, calc(100% - 12px))';
    handle.style.setProperty('--crop-angle', rect.rotation * rect.flipX * rect.flipY + 'deg');
    handle.style.cursor = Math.abs(axis.x) > Math.abs(axis.y) ? 'ew-resize' : 'ns-resize';
  }
  return visible;
}
