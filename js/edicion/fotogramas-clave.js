'use strict';

const cameraProperties = ['x', 'y', 'scale', 'opacity', 'blur'];
const cameraZoom = $('cameraZoom');
const addCameraKey = $('addCameraKey');
const removeCameraKey = $('removeCameraKey');
const previousCameraKey = $('previousCameraKey');
const nextCameraKey = $('nextCameraKey');
const cameraKeyCount = $('cameraKeyCount');

function validCameraKeys(keys, assetDuration) {
  return Array.isArray(keys) && keys.every((key, index) => key &&
    Number.isFinite(key.time) && key.time >= 0 && key.time <= assetDuration + epsilon &&
    (!index || key.time > keys[index - 1].time + epsilon) &&
    (key.ease === undefined || validEase(key.ease)) && validCompositionTransform(key));
}

function compositionTransformAt(clip, time) {
  const base = { ...defaultTransform, ...clip.transform };
  const keys = clip.cameraKeys;
  if (!keys?.length) return base;
  const sourceTime = clipSourceTime(clip, time);
  let low = 0, high = keys.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (keys[middle].time < sourceTime) low = middle + 1;
    else high = middle;
  }
  const before = keys[Math.max(0, low - 1)];
  const after = keys[Math.min(low, keys.length - 1)];
  const progress = before === after ? 0 : (sourceTime - before.time) / (after.time - before.time);
  const smooth = animationProgress(before.ease ?? 'smooth', progress);
  for (const name of cameraProperties) {
    const start = before[name] ?? base[name], end = after[name] ?? base[name];
    base[name] = start + (end - start) * smooth;
  }
  base.x = clampComposition(base.x, 0, 1);
  base.y = clampComposition(base.y, 0, 1);
  base.scale = clampComposition(base.scale, 0.05, 8);
  base.opacity = clampComposition(base.opacity, 0, 1);
  base.blur = clampComposition(base.blur, 0, 60);
  const startAngle = before.rotation ?? base.rotation;
  const endAngle = after.rotation ?? base.rotation;
  const difference = endAngle - startAngle;
  const shortest = Math.abs(difference) <= 180 ? difference : difference - Math.sign(difference) * 360;
  base.rotation = (startAngle + shortest * smooth + 360) % 360;
  return base;
}

function visibleCameraKeys(clip) {
  const end = clip.offset + clipSourceLength(clip);
  const keys = (clip.cameraKeys ?? []).filter(key => clip.reverse ? key.time > clip.offset && key.time <= end + epsilon :
    key.time >= clip.offset - epsilon && key.time < end);
  return clip.reverse ? keys.reverse() : keys;
}

function cameraKeyAt(clip, time) {
  const sourceTime = clipSourceTime(clip, time);
  // Un ajuste cerca del mismo fotograma actualiza el punto en lugar de duplicarlo.
  let nearest, distance = 0.5 * clipPlaybackRate(clip, time) / outputFrameRate + epsilon;
  for (const key of visibleCameraKeys(clip)) {
    const delta = Math.abs(key.time - sourceTime);
    if (delta >= distance) continue;
    nearest = key;
    distance = delta;
  }
  return nearest;
}

function storeCameraKey(clip, time, transform) {
  const previous = cameraKeyAt(clip, time);
  const key = { time: previous?.time ?? clipSourceTime(clip, time),
    x: transform.x, y: transform.y, scale: transform.scale, rotation: transform.rotation };
  for (const name of ['opacity', 'blur']) {
    if (transform[name] !== defaultTransform[name] || previous?.[name] !== undefined ||
        clip.transform?.[name] !== undefined || clip.cameraKeys?.some(item => item[name] !== undefined)) key[name] = transform[name];
  }
  if (previous?.ease) key.ease = previous.ease;
  clip.cameraKeys = [...(clip.cameraKeys ?? []).filter(item => item !== previous), key]
    .sort((a, b) => a.time - b.time);
}

function refreshCameraTimeline() {
  renderTimeline();
  syncPreview();
}

function commitCameraTransform(clip, transform) {
  const current = compositionTransformAt(clip, state.time);
  if (current.rotation === transform.rotation &&
      cameraProperties.every(name => Math.abs(current[name] - transform[name]) <= epsilon)) return false;
  recordEdit();
  if (clip.cameraKeys?.length) {
    storeCameraKey(clip, state.time, transform);
    refreshCameraTimeline();
  } else {
    clip.transform = transform;
    updateCompositionGeometry();
  }
  return true;
}

function cameraKeyNavigation(visibleClip) {
  if (state.source || !state.selection.size) return {};
  const selected = visibleClip ? [] : selectedClips().filter(clip => kindOf(clip) === 'video');
  const clip = visibleClip ?? (selected.length === 1 ? selected[0] : undefined);
  if (!clip) return {};
  const keys = visibleCameraKeys(clip);
  const time = clipSourceTime(clip, state.time);
  const index = keys.findIndex(key => Math.abs(key.time - time) <= epsilon * clipRate(clip));
  const direction = clip.reverse ? -1 : 1;
  return {
    clip, count: keys.length, index,
    previous: index >= 0 ? keys[index - 1] : keys.findLast(key => (key.time - time) * direction < 0),
    next: index >= 0 ? keys[index + 1] : keys.find(key => (key.time - time) * direction > 0),
  };
}

function updateCameraNavigation(visibleClip) {
  const { clip, count, index, previous, next } = cameraKeyNavigation(visibleClip);
  previousCameraKey.disabled = playing || busy || !previous;
  nextCameraKey.disabled = playing || busy || !next;
  const text = !clip ? 'Selecciona un clip' : index >= 0 ? (index + 1) + ' de ' + count :
    count ? count + (count === 1 ? ' clave' : ' claves') : 'Sin claves';
  if (cameraKeyCount.textContent !== text) cameraKeyCount.textContent = text;
}

function seekClipKey(clip, key) {
  seek(Math.max(clip.start, Math.min(endOf(clip), clipTimelineTime(clip, key.time))));
  const scroller = $('scroller');
  const labelWidth = $('board').firstElementChild.firstElementChild.offsetWidth;
  const width = scroller.clientWidth - labelWidth;
  const position = state.time * state.zoom;
  if (width > 0 && (position < scroller.scrollLeft || position >= scroller.scrollLeft + width)) {
    scroller.scrollLeft = Math.max(0, position - width / 2);
  }
}

function navigateCameraKey(direction) {
  if (playing || busy || compositionGesture) return;
  const navigation = cameraKeyNavigation(selectedCompositionClip());
  const key = navigation[direction];
  if (key) seekClipKey(navigation.clip, key);
}

previousCameraKey.onclick = () => navigateCameraKey('previous');
nextCameraKey.onclick = () => navigateCameraKey('next');

function updateCameraControls(clip, transform) {
  updateCameraNavigation(clip);
  const enabled = Boolean(clip) && !playing && !busy;
  const key = enabled && cameraKeyAt(clip, state.time);
  cameraZoom.disabled = !enabled;
  updateCameraVisualControls(enabled, key, transform, clip?.cameraKeys?.length);
  updatePresetControls(clip, enabled);
  addCameraKey.disabled = !enabled || Boolean(key);
  removeCameraKey.disabled = !key;
  $('cameraFirstFrame').disabled = $('cameraLastFrame').disabled = !enabled;
  addCameraKey.textContent = key ? '◆ Clave guardada' : '◇ Añadir clave';
  const value = enabled ? String(Math.round(transform.scale * 1000) / 10) : '';
  if (document.activeElement !== cameraZoom && cameraZoom.value !== value) cameraZoom.value = value;
}

function editableCameraClip() {
  return playing || busy || compositionGesture ? undefined : selectedCompositionClip();
}

cameraZoom.onchange = () => {
  const clip = editableCameraClip();
  if (!clip) return;
  const transform = compositionTransformAt(clip, state.time);
  const value = cameraZoom.valueAsNumber;
  if (Number.isFinite(value)) {
    transform.scale = clampComposition(value / 100, 0.05, 8);
    commitCameraTransform(clip, transform);
  }
  cameraZoom.value = String(Math.round(transform.scale * 1000) / 10);
};

addCameraKey.onclick = () => {
  const clip = editableCameraClip();
  if (!clip || cameraKeyAt(clip, state.time)) return;
  const transform = compositionTransformAt(clip, state.time);
  recordEdit();
  storeCameraKey(clip, state.time, transform);
  refreshCameraTimeline();
  notice('Fotograma clave guardado.');
};

removeCameraKey.onclick = () => {
  const clip = editableCameraClip();
  const key = clip && cameraKeyAt(clip, state.time);
  if (!key) return;
  const transform = compositionTransformAt(clip, state.time);
  recordEdit();
  clip.cameraKeys = clip.cameraKeys.filter(item => item !== key);
  if (!clip.cameraKeys.length) {
    delete clip.cameraKeys;
    clip.transform = transform;
  }
  refreshCameraTimeline();
  notice('Fotograma clave eliminado.');
};

$('cameraFirstFrame').onclick = () => {
  const clip = editableCameraClip();
  if (clip) seek(clip.start);
};
$('cameraLastFrame').onclick = () => {
  const clip = editableCameraClip();
  if (!clip) return;
  const frame = Math.ceil(endOf(clip) * outputFrameRate - epsilon) - 1;
  seek(Math.max(clip.start, frame / outputFrameRate));
};

function drawCameraKeys(lane, clip, scale) {
  for (const key of visibleCameraKeys(clip)) {
    const time = Math.max(clip.start, clipTimelineTime(clip, key.time));
    const marker = makeButton('◆', () => {
      state.selection = clipSelection([clip]);
      state.active = clip.track;
      seekClipKey(clip, key);
      updateTrackLabels();
      renderLibrary();
    }, 'cameraKeyMarker');
    marker.type = 'button';
    marker.style.left = time * scale + 'px';
    marker.title = 'Fotograma clave · ' + previewClockText(time);
    marker.setAttribute('aria-label', marker.title);
    lane.append(marker);
  }
}
