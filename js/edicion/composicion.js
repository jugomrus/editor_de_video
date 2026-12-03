'use strict';

const defaultTransform = Object.freeze({ x: 0.5, y: 0.5, scale: 1, rotation: 0, opacity: 1, blur: 0, flipX: false, flipY: false });
const compositionLayers = new Map();
const compositionFrame = $('previewFrame');
const compositionOutline = $('compositionOutline');
const rotationHandle = $('compositionRotateHandle');
const angleLabel = $('compositionAngle');
const angleFormat = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 });
const previewImage = $('previewImage');
const rotationButtons = [['rotateLeft', -90], ['rotateRight', 90], ['rotateHalf', 180]];
const flipButtons = [['flipHorizontal', 'flipX'], ['flipVertical', 'flipY']];
let compositionSize = { width: 1280, height: 720 };
let compositionFit = 'contain';
let compositionGesture;

function readStillImage(url) {
  return new Promise((resolve, reject) => {
    const image = element('img');
    image.onload = () => resolve({
      duration: maxAssetLength, kind: 'image', videoWidth: image.naturalWidth, videoHeight: image.naturalHeight,
    });
    image.onerror = () => reject(new Error('No se pudo abrir la imagen.'));
    image.src = url;
  });
}

function validCompositionTransform(value) {
  return Boolean(value && Number.isFinite(value.x) && value.x >= 0 && value.x <= 1 &&
    Number.isFinite(value.y) && value.y >= 0 && value.y <= 1 &&
    Number.isFinite(value.scale) && value.scale >= 0.05 && value.scale <= 8 &&
    (value.rotation === undefined || (Number.isFinite(value.rotation) && value.rotation >= 0 && value.rotation < 360)) &&
    (value.opacity === undefined || (Number.isFinite(value.opacity) && value.opacity >= 0 && value.opacity <= 1)) &&
    (value.blur === undefined || (Number.isFinite(value.blur) && value.blur >= 0 && value.blur <= 60)) &&
    (value.flipX === undefined || typeof value.flipX === 'boolean') &&
    (value.flipY === undefined || typeof value.flipY === 'boolean'));
}

function compositionRect(width, height, source, fit, transform = defaultTransform) {
  const mediaWidth = source?.naturalWidth || source?.videoWidth || width;
  const mediaHeight = source?.naturalHeight || source?.videoHeight || height;
  const rotation = transform.rotation ?? 0;
  const radians = rotation * Math.PI / 180;
  const cos = Math.cos(radians), sin = Math.sin(radians);
  const c = Math.abs(cos) < epsilon ? 0 : Math.abs(cos);
  const s = Math.abs(sin) < epsilon ? 0 : Math.abs(sin);
  const orientedWidth = c * mediaWidth + s * mediaHeight;
  const orientedHeight = s * mediaWidth + c * mediaHeight;
  const fitScale = fit === 'actual' ? 1 : fit === 'cover'
    ? Math.max((c * width + s * height) / mediaWidth, (s * width + c * height) / mediaHeight)
    : Math.min(width / orientedWidth, height / orientedHeight);
  const scale = fitScale * transform.scale;
  const w = orientedWidth * scale, h = orientedHeight * scale;
  const cx = width * transform.x, cy = height * transform.y;
  return { x: cx - w / 2, y: cy - h / 2, width: w, height: h, cx, cy,
    drawWidth: mediaWidth * scale, drawHeight: mediaHeight * scale, rotation, radians, cos, sin,
    flipX: transform.flipX ? -1 : 1, flipY: transform.flipY ? -1 : 1 };
}

function pointOnComposition(rect, point) {
  const x = (point.x - rect.cx) * rect.flipX;
  const y = (point.y - rect.cy) * rect.flipY;
  return Math.abs(x * rect.cos + y * rect.sin) <= rect.drawWidth / 2 + epsilon &&
    Math.abs(y * rect.cos - x * rect.sin) <= rect.drawHeight / 2 + epsilon;
}

function setCompositionLayout(width, height, fit) {
  compositionSize = { width, height };
  compositionFit = fit || 'contain';
  if (!state.source) updateCompositionGeometry();
}

function activeCompositionClips() {
  return state.clips.filter(clip => kindOf(clip) === 'video' && clip.start <= state.time && state.time < endOf(clip))
    .sort((a, b) => b.track - a.track);
}

function placeCompositionNode(node, rect) {
  const { width, height } = compositionSize;
  node.style.left = rect.x * 100 / width + '%';
  node.style.top = rect.y * 100 / height + '%';
  node.style.width = rect.width * 100 / width + '%';
  node.style.height = rect.height * 100 / height + '%';
}

function updateCompositionGeometry() {
  const visible = state.source ? [] : [...compositionLayers.values()].map(layer => layer.clip);
  let selected;
  const bounds = compositionFrame.getBoundingClientRect();
  for (const clip of visible) {
    const layer = compositionLayers.get(clip.id);
    if (!layer) continue;
    const gesture = compositionGesture?.clip === clip ? compositionGesture : null;
    const draft = gesture?.cropEdge && (playing || busy) ? undefined : gesture?.draft;
    const asset = assetOf(clip.asset);
    const source = hasVideoDimensions(asset) ? asset : layer.media;
    const { width, height } = compositionSize;
    const { shapeDraft } = gesture ?? {};
    const cropDraft = playing || busy ? undefined : gesture?.cropDraft;
    const visualClip = cropDraft ? { ...clip, crop: cropDraft.crop } : shapeDraft ? { ...clip, shape: shapeDraft } : clip;
    let { visual, surface, rect, crop, box } = visualLayerAt(visualClip, source, width, height, compositionFit, state.time, draft);
    if (!playing && state.selection.has(clip.id) && clip.animIn && state.time - clip.start < 1 / outputFrameRate &&
        (visual.opacity <= 0.01 || visual.reveal <= 0.01 || visual.grow <= 0.01)) {
      // La ayuda de edición se dibuja solo en la vista previa detenida.
      const still = { ...visualClip, animIn: undefined, animOut: undefined, textAnim: undefined };
      ({ visual, surface, rect, crop, box } = visualLayerAt(still, source, width, height, compositionFit, state.time, draft));
      visual.opacity *= 0.45;
    }
    layer.media.style.opacity = visual.opacity;
    layer.media.style.filter = clipImageFilter(visual, bounds.width, bounds.height);
    if (isGeneratedClip(clip)) updateGeneratedCompositionLayer(layer, surface);
    layer.rect = rect;
    layer.box = box;
    layer.source = source;
    syncClipLayoutFrame(layer, box, width, height);
    const { cx, cy, drawWidth, drawHeight, rotation, flipX, flipY } = layer.rect;
    if (cropDraft?.shrinking) placeCroppedPreview(layer.media, gesture.rect, gesture.bounds, visual.reveal);
    else if (crop) placeCroppedPreview(layer.media, rect, crop, visual.reveal);
    else {
      layer.media.style.transformOrigin = '';
      layer.media.style.clipPath = visual.reveal < 1 ? 'inset(0 ' + (1 - visual.reveal) * 100 + '% 0 0)' : '';
      placeCompositionNode(layer.media, { x: cx - drawWidth / 2, y: cy - drawHeight / 2, width: drawWidth, height: drawHeight });
    }
    layer.media.style.transform = 'scale(' + flipX + ', ' + flipY + ') rotate(' + rotation + 'deg)';
    if (state.selection.has(clip.id) && clip.start <= state.time && state.time < endOf(clip)) selected = layer;
  }
  const { width, height } = compositionSize;
  const rect = selected?.rect;
  const x = Math.max(0, rect?.x ?? 0), y = Math.max(0, rect?.y ?? 0);
  const w = rect ? Math.min(width, rect.x + rect.width) - x : 0;
  const h = rect ? Math.min(height, rect.y + rect.height) - y : 0;
  compositionOutline.hidden = playing || !selected || w <= 0 || h <= 0;
  rotationHandle.hidden = compositionOutline.hidden;
  updateFrameResizeHandles(rect, !compositionOutline.hidden && !busy && selected.clip.shape?.type === 'fullFrame');
  const cropping = updateCropEdgeHandles(selected, !compositionOutline.hidden);
  if (!compositionOutline.hidden) {
    placeCompositionNode(compositionOutline, { x, y, width: w, height: h });
    const pointer = compositionGesture?.rotationPoint;
    const below = rect.cy < height * 0.2;
    const handleX = (pointer?.x ?? x + w * (cropping ? 0.7 : 0.5)) * 100 / width;
    const handleY = (pointer?.y ?? (below ? y + h : y)) * 100 / height;
    const offset = pointer ? 0 : below ? 17 : -17;
    rotationHandle.style.left = 'clamp(15px, ' + handleX + '%, calc(100% - 15px))';
    rotationHandle.style.top = 'clamp(15px, calc(' + handleY + '% + (' + offset + 'px)), calc(100% - 15px))';
  }
  angleLabel.hidden = !selected;
  if (selected) {
    const angle = normalizeCompositionAngle(rect.rotation * rect.flipX * rect.flipY);
    const text = 'Giro ' + angleFormat.format(angle > 180 ? angle - 360 : angle) + '°';
    if (angleLabel.textContent !== text) angleLabel.textContent = text;
  }
  const clip = selected?.clip;
  updateCameraControls(clip, clip && (compositionGesture?.draft ?? compositionTransformAt(clip, state.time)));
  $('resetComposition').disabled = !clip?.transform && !clip?.cameraKeys?.length;
  for (const [button] of rotationButtons) $(button).disabled = !selected;
  for (const [button, axis] of flipButtons) {
    $(button).disabled = !selected;
    $(button).setAttribute('aria-pressed', Boolean(selected?.clip.transform?.[axis]));
  }
}

function pauseCompositionLayers() {
  for (const layer of compositionLayers.values()) {
    if (layer.player && layer.player !== picture) layer.media.pause();
  }
}

function compositionClipsAt(time) {
  return state.clips.filter(clip => {
    if (kindOf(clip) !== 'video' || (!isGeneratedClip(clip) && !assetOf(clip.asset)?.url)) return false;
    const range = effectClipRange(clip);
    return range.start <= time && time < range.end;
  }).sort((a, b) => b.track - a.track || a.start - b.start);
}

function syncComposition(force) {
  const clips = state.source ? [] : compositionClipsAt(state.time);
  const primary = clips.find(clip => compositionLayers.get(clip.id)?.player === picture && assetOf(clip.asset).kind === 'video') ??
    clips.findLast(clip => assetOf(clip.asset).kind === 'video' && !compositionLayers.has(clip.id));
  const preloads = playing || state.source ? [] : cutPreloadClips(clips, state.time);
  const preloadTimes = new Map(preloads.map(item => [item.clip.id, item.time]));
  const desired = new Map(clips.map(clip => [clip.id, clip === primary]));
  // Un clip precargado conserva su reproductor, salvo que el principal lo necesite otro clip.
  for (const { clip } of preloads) desired.set(clip.id, null);
  for (const [key, layer] of compositionLayers) {
    const wanted = desired.get(key);
    if (desired.has(key) && (wanted === null ? layer.player !== picture || !primary : wanted === (layer.player === picture))) continue;
    if (layer.player && layer.player !== picture) resetPlayer(layer.player);
    if (layer.media === video && layer.frame) compositionFrame.append(video);
    else if (layer.media !== video) layer.media.remove();
    layer.frame?.remove();
    compositionLayers.delete(key);
  }

  const original = assetOf(state.source);
  previewImage.hidden = original?.kind !== 'image' || !original.url;
  if (!previewImage.hidden && previewImage.dataset.url !== original.url) {
    previewImage.dataset.url = original.url;
    previewImage.src = original.url;
  } else if (previewImage.hidden && previewImage.dataset.url) {
    delete previewImage.dataset.url;
    previewImage.removeAttribute('src');
  }

  if (original?.kind === 'video' || original?.kind === 'audio') {
    connectPlayer(picture, original, original.id, sourceTime, force);
  } else if (!primary && !preloads.some(({ clip }) => compositionLayers.get(clip.id)?.player === picture)) resetPlayer(picture);
  video.hidden = !primary && !(original?.url && original.kind === 'video');
  video.muted = !state.source;
  if (original) {
    for (const key of ['left', 'top', 'width', 'height', 'zIndex', 'visibility', 'transform', 'transformOrigin', 'opacity', 'filter', 'clipPath']) video.style[key] = '';
  }

  for (const clip of clips.concat(preloads.map(item => item.clip))) {
    const asset = assetOf(clip.asset);
    const preload = preloadTimes.has(clip.id);
    const time = preload ? preloadTimes.get(clip.id) : state.time;
    let layer = compositionLayers.get(clip.id);
    if (!layer) {
      const tag = isGeneratedClip(clip) ? 'canvas' : asset.kind === 'image' ? 'img' : 'video';
      const media = clip === primary ? video : element(tag, 'compositionMedia');
      media.draggable = false;
      let player;
      if (clip === primary) player = picture;
      else {
        if (isGeneratedClip(clip)) media.setAttribute('aria-hidden', 'true');
        else if (asset.kind === 'image') media.alt = '';
        else {
          media.muted = true;
          media.playsInline = true;
          media.preload = 'auto';
          player = watchPlayer({ media, url: null, key: null, target: null });
        }
        compositionFrame.append(media);
      }
      layer = { media, player };
      compositionLayers.set(clip.id, layer);
    }
    layer.clip = clip;
    const blend = clipCrossfade(clip, state.time);
    layer.depth = String((state.tracks.length - clip.track) * 2 + Number(Boolean(blend?.incoming)));
    if (layer.player) {
      const proxy = playing ? proxyFor(asset) : null;
      connectPlayer(layer.player, proxy ?? asset, clip.id, visualSourceTime(clip, time), force, clipPlaybackRate(clip, time), preload || Boolean(clip.reverse));
    }
    else if (!isGeneratedClip(clip) && layer.url !== asset.url) { layer.url = asset.url; layer.media.src = asset.url; }
    layer.media.style.visibility = preload ? 'hidden' : '';
  }
  updateCompositionGeometry();
  syncTransitionLayers(clips, state.time);
  syncBlurZones(clips, state.time);
  return clips.length > 0 || !video.hidden || !previewImage.hidden;
}

function compositionPoint(event) {
  const bounds = compositionFrame.getBoundingClientRect();
  return { x: (event.clientX - bounds.left) * compositionSize.width / bounds.width,
    y: (event.clientY - bounds.top) * compositionSize.height / bounds.height };
}

function clampComposition(value, min, max) { return Math.max(min, Math.min(max, value)); }

function normalizeCompositionAngle(degrees) {
  const tenths = Math.round(degrees * 10);
  return ((tenths % 3600 + 3600) % 3600) / 10;
}

function rotateComposition(transform, degrees) {
  // Con un solo volteo, el giro guardado tiene el sentido opuesto al visible.
  const direction = Boolean(transform.flipX) === Boolean(transform.flipY) ? 1 : -1;
  transform.rotation = normalizeCompositionAngle((transform.rotation ?? 0) + direction * degrees);
}

function moveCompositionTransform(gesture, point) {
  const { width, height } = gesture.box ?? compositionSize;
  const dx = point.x - gesture.point.x, dy = point.y - gesture.point.y;
  const { x, y, scale } = gesture.original;
  let moveX = dx, moveY = dy, nextScale = scale;
  if (gesture.corner) {
    const vx = gesture.corner[0] * gesture.rect.width;
    const vy = gesture.corner[1] * gesture.rect.height;
    const ratio = 1 + (dx * vx + dy * vy) / (vx * vx + vy * vy);
    nextScale = clampComposition(scale * ratio, 0.05, 8);
    moveX = vx * (nextScale / scale - 1) / 2;
    moveY = vy * (nextScale / scale - 1) / 2;
  }
  return { ...gesture.original, x: clampComposition(x + moveX / width, 0, 1),
    y: clampComposition(y + moveY / height, 0, 1), scale: nextScale };
}

function endCompositionGesture(cancel = false) {
  if (!compositionGesture) return;
  const { pointerId, clip, draft, shapeDraft, cropEdge, cropDraft, capture = compositionFrame } = compositionGesture;
  compositionGesture = null;
  if (capture.hasPointerCapture(pointerId)) capture.releasePointerCapture(pointerId);
  if (cropEdge) {
    if (!cancel && canCropDirectly(compositionLayers.get(clip.id)) && commitCropEdge(clip, cropDraft)) return;
    updateCompositionGeometry();
    return;
  }
  if (!cancel && shapeDraft) {
    recordEdit();
    clip.shape = shapeDraft;
  }
  if (!cancel && draft && commitCameraTransform(clip, draft)) return;
  updateCompositionGeometry();
}

const compositionCorners = { nw: [-1, -1], ne: [1, -1], sw: [-1, 1], se: [1, 1] };
for (const corner of Object.keys(compositionCorners)) {
  const handle = element('span', 'compositionHandle ' + corner);
  handle.dataset.corner = corner;
  compositionOutline.append(handle);
}

compositionFrame.addEventListener('pointerdown', event => {
  if (event.button !== 0 || state.source || compositionGesture) return;
  const point = compositionPoint(event);
  if (busy) return;
  const cropEdge = event.target.dataset.cropEdge;
  if (cropEdge) {
    const gesture = cropEdgeGesture(compositionLayers.get(selectedCompositionClip()?.id), cropEdge, point);
    if (!gesture) return;
    event.preventDefault();
    cancelClipDrag();
    const capture = event.target;
    compositionGesture = { ...gesture, capture, pointerId: event.pointerId };
    capture.focus({ preventScroll: true });
    try { capture.setPointerCapture(event.pointerId); } catch { /* Los eventos simulados no tienen captura. */ }
    return;
  }
  const corner = compositionCorners[event.target.dataset.corner];
  const frameAxis = event.target.dataset.frameAxis;
  const rotating = event.target === rotationHandle;
  const hit = rotating || corner || frameAxis ? selectedCompositionClip() : activeCompositionClips().findLast(clip => {
    const { rect, box } = compositionLayers.get(clip.id) ?? {};
    return rect && (!box || (point.x >= box.x && point.x <= box.x + box.width &&
      point.y >= box.y && point.y <= box.y + box.height)) && pointOnComposition(rect, point);
  });
  if (!hit) return;
  event.preventDefault();
  cancelClipDrag();
  pause();
  state.selection = clipSelection([hit]);
  state.active = hit.track;
  updateTrackLabels();
  updateSelection();
  renderLibrary();
  syncPreview();
  const { rect, box } = compositionLayers.get(hit.id);
  compositionGesture = { clip: hit, point, corner, rotating, frameAxis, rect, box,
    original: compositionTransformAt(hit, state.time), pointerId: event.pointerId };
  if (rotating || frameAxis) event.target.focus({ preventScroll: true });
  compositionFrame.setPointerCapture(event.pointerId);
});
function updateCompositionGesture(event) {
  const gesture = compositionGesture;
  if (!gesture || gesture.pointerId !== event.pointerId) return;
  const point = compositionPoint(event);
  const previous = gesture.draft ?? gesture.original;
  if (gesture.cropEdge) {
    const next = cropEdgeDraft(gesture, point);
    if (!next) return;
    gesture.cropDraft = next.changed ? next : undefined;
    gesture.draft = next.changed ? next.transform : undefined;
  } else if (gesture.frameAxis) {
    const axis = gesture.frameAxis, { rect } = gesture;
    const dx = (point.x - gesture.point.x) * rect.flipX;
    const dy = (point.y - gesture.point.y) * rect.flipY;
    const basis = axis === 'width' ? rect.drawWidth : rect.drawHeight;
    const projection = axis === 'width' ? dx * rect.cos + dy * rect.sin : dy * rect.cos - dx * rect.sin;
    const original = shapeDimension(gesture.clip.shape, axis);
    gesture.shapeDraft = resizedBackground(gesture.clip.shape, axis, 2 * projection * original / basis);
  } else if (gesture.rotating) {
    const { cx, cy } = gesture.rect;
    if (Math.hypot(point.x - cx, point.y - cy) < Math.min(compositionSize.width, compositionSize.height) / 100) return;
    const delta = Math.atan2(point.y - cy, point.x - cx) - Math.atan2(gesture.point.y - cy, gesture.point.x - cx);
    const next = { ...gesture.original };
    rotateComposition(next, delta * 180 / Math.PI);
    gesture.rotationPoint = point;
    if (next.rotation !== previous.rotation) gesture.draft = next;
  } else {
    const next = moveCompositionTransform(gesture, point);
    if (['x', 'y', 'scale'].every(key => Math.abs(next[key] - previous[key]) < epsilon)) return;
    gesture.draft = next;
  }
  updateCompositionGeometry();
}
compositionFrame.addEventListener('pointermove', updateCompositionGesture);
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  compositionFrame.addEventListener(type, event => {
    if (compositionGesture?.pointerId !== event.pointerId) return;
    if (type === 'pointerup') updateCompositionGesture(event);
    endCompositionGesture(type !== 'pointerup');
  });
}
function resizedBackground(shape, axis, increment) {
  const current = shapeDimension(shape, axis);
  const value = Math.round(clampComposition(current + increment, 1, 100) * 10) / 10;
  if (!Number.isFinite(value) || current === value) return undefined;
  return { ...shape, customSize: true, width: shapeDimension(shape, 'width'), height: shapeDimension(shape, 'height'), [axis]: value };
}

const frameResizeHandles = ['width', 'height'].map(axis => {
  const horizontal = axis === 'width';
  const handle = element('button', 'frameResizeHandle');
  handle.type = 'button';
  handle.hidden = true;
  handle.dataset.frameAxis = axis;
  handle.style.cursor = horizontal ? 'ew-resize' : 'ns-resize';
  handle.title = horizontal ? 'Ajustar el ancho del fondo' : 'Ajustar el alto del fondo';
  handle.setAttribute('aria-label', handle.title + ' · Arrastra o usa las flechas');
  handle.addEventListener('keydown', event => {
    const negative = horizontal ? 'ArrowLeft' : 'ArrowUp';
    const positive = horizontal ? 'ArrowRight' : 'ArrowDown';
    if (event.key !== negative && event.key !== positive) return;
    const clip = selectedCompositionClip();
    if (busy || playing || clip?.shape?.type !== 'fullFrame') return;
    event.preventDefault();
    const shape = resizedBackground(clip.shape, axis, (event.key === negative ? -1 : 1) * (event.shiftKey ? 5 : 1));
    if (!shape) return;
    recordEdit();
    clip.shape = shape;
    updateCompositionGeometry();
  });
  compositionFrame.append(handle);
  return { handle, horizontal };
});

function updateFrameResizeHandles(rect, enabled) {
  const { width, height } = compositionSize;
  for (const { handle, horizontal } of frameResizeHandles) {
    handle.hidden = !enabled;
    if (!enabled) continue;
    const span = horizontal ? rect.drawWidth / 2 : rect.drawHeight / 2;
    const x = rect.cx + span * (horizontal ? rect.cos : -rect.sin) * rect.flipX;
    const y = rect.cy + span * (horizontal ? rect.sin : rect.cos) * rect.flipY;
    handle.style.left = 'clamp(10px, ' + x * 100 / width + '%, calc(100% - 10px))';
    handle.style.top = 'clamp(10px, ' + y * 100 / height + '%, calc(100% - 10px))';
  }
}

function selectedCompositionClip() {
  return activeCompositionClips().findLast(clip => state.selection.has(clip.id) && compositionLayers.has(clip.id));
}
function rotateSelectedComposition(degrees) {
  const clip = editableCameraClip();
  if (!clip) return;
  const transform = compositionTransformAt(clip, state.time);
  rotateComposition(transform, degrees);
  commitCameraTransform(clip, transform);
}
for (const [button, degrees] of rotationButtons) {
  $(button).onclick = () => rotateSelectedComposition(degrees);
}
rotationHandle.addEventListener('keydown', event => {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  if (compositionGesture) return;
  const degrees = (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 0.1 : 1);
  rotateSelectedComposition(degrees);
});
for (const [button, axis] of flipButtons) {
  $(button).onclick = () => {
    const clip = editableCameraClip();
    if (!clip) return;
    recordEdit();
    clip.transform = { ...defaultTransform, ...clip.transform, [axis]: !clip.transform?.[axis] };
    updateCompositionGeometry();
  };
}
$('resetComposition').onclick = () => {
  endCompositionGesture(true);
  const clip = selectedCompositionClip();
  if (!clip || (!clip.transform && !clip.cameraKeys?.length)) return;
  recordEdit();
  delete clip.transform;
  delete clip.cameraKeys;
  refreshCameraTimeline();
};
