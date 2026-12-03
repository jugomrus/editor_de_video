'use strict';

const volumePercent = $('volumeKeyPercent');
const addVolumeKey = $('addVolumeKey');
const removeVolumeKey = $('removeVolumeKey');
const previousVolumeKey = $('previousVolumeKey');
const nextVolumeKey = $('nextVolumeKey');

function validVolumeKeys(keys, assetDuration) {
  return Array.isArray(keys) && keys.every((key, index) => key &&
    Number.isFinite(key.time) && key.time >= 0 && key.time <= assetDuration + epsilon &&
    (!index || key.time > keys[index - 1].time + epsilon) &&
    Number.isFinite(key.volume) && key.volume >= 0 && key.volume <= 1);
}

function volumeKeyIndex(keys, time) {
  let low = 0, high = keys.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (keys[middle].time < time) low = middle + 1;
    else high = middle;
  }
  return low;
}

function clipVolumeAt(clip, time) {
  const keys = clip.volumeKeys;
  if (!keys?.length) return clipVolume(clip);
  const sourceTime = clipSourceTime(clip, time);
  const index = volumeKeyIndex(keys, sourceTime);
  if (index === 0) return keys[0].volume;
  if (index === keys.length) return keys.at(-1).volume;
  const before = keys[index - 1], after = keys[index];
  const progress = (sourceTime - before.time) / (after.time - before.time);
  return before.volume + (after.volume - before.volume) * progress;
}

function visibleVolumeKeys(clip) {
  const end = clip.offset + clipSourceLength(clip);
  return (clip.volumeKeys ?? []).filter(key => key.time >= clip.offset - epsilon && key.time <= end + epsilon);
}

function volumeKeyContext() {
  if (state.source || playing || busy) return {};
  const selected = selectedClips().filter(clip => kindOf(clip) === 'audio');
  if (selected.length !== 1) return {};
  const clip = selected[0], keys = visibleVolumeKeys(clip);
  const inside = state.time >= clip.start - epsilon && state.time <= endOf(clip) + epsilon;
  const cursor = clipSourceTime(clip, state.time);
  const time = Math.max(clip.offset, Math.min(clip.offset + clipSourceLength(clip), cursor));
  const index = inside ? keys.findIndex(key => Math.abs(key.time - time) <= epsilon) : -1;
  return { clip, inside, time, key: keys[index], index, count: keys.length,
    previous: index >= 0 ? keys[index - 1] : keys.findLast(key => key.time < cursor),
    next: index >= 0 ? keys[index + 1] : keys.find(key => key.time > cursor) };
}

function updateVolumeKeyControls() {
  const { clip, inside, key, index, count, previous, next } = volumeKeyContext();
  volumePercent.disabled = !inside;
  addVolumeKey.disabled = !inside || Boolean(key);
  addVolumeKey.textContent = key ? '◆ Clave guardada' : '◇ Añadir clave';
  removeVolumeKey.disabled = !key;
  previousVolumeKey.disabled = !previous;
  nextVolumeKey.disabled = !next;
  const value = inside ? String(Math.round(clipVolumeAt(clip, state.time) * 1000) / 10) : '';
  if (volumePercent.value !== value) volumePercent.value = value;
  const label = playing ? 'Pausa para editar' : !clip ? 'Selecciona un clip de audio' :
    !inside ? 'Sitúa el cursor dentro del clip' : key ? (index + 1) + ' de ' + count :
      count ? count + (count === 1 ? ' clave' : ' claves') : 'Sin claves';
  const status = $('volumeKeyCount');
  if (status.textContent !== label) status.textContent = label;
}

function refreshVolumeKeys() {
  renderTimeline();
  syncPreview();
}

function storeVolumeKey({ clip, time, key }, volume) {
  recordEdit();
  // Conserva los puntos del medio original al recortar o cambiar la velocidad.
  clip.volumeKeys = [...(clip.volumeKeys ?? []).filter(item => item !== key), { time: key?.time ?? time, volume }]
    .sort((a, b) => a.time - b.time);
  refreshVolumeKeys();
}

addVolumeKey.onclick = () => {
  const context = volumeKeyContext();
  if (context.inside && !context.key) storeVolumeKey(context, clipVolumeAt(context.clip, state.time));
};

removeVolumeKey.onclick = () => {
  const { clip, key } = volumeKeyContext();
  if (!key) return;
  recordEdit();
  clip.volumeKeys = clip.volumeKeys.filter(item => item !== key);
  if (!clip.volumeKeys.length) {
    delete clip.volumeKeys;
    clip.volume = key.volume;
  }
  refreshVolumeKeys();
};

volumePercent.onchange = () => {
  const context = volumeKeyContext();
  const value = volumePercent.valueAsNumber;
  if (context.inside && Number.isFinite(value)) {
    const volume = Math.max(0, Math.min(100, value)) / 100;
    if (context.clip.volumeKeys?.length) storeVolumeKey(context, volume);
    else if (volume !== clipVolume(context.clip)) {
      recordEdit();
      context.clip.volume = volume;
      refreshVolumeKeys();
    }
  }
  updateVolumeKeyControls();
};

volumePercent.onkeydown = event => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  volumePercent.blur();
};

for (const [button, direction] of [[previousVolumeKey, 'previous'], [nextVolumeKey, 'next']]) {
  button.onclick = () => {
    const context = volumeKeyContext();
    if (context[direction]) seekClipKey(context.clip, context[direction]);
  };
}

const volumeLineY = volume => 88 - volume * 66;

function drawVolumeKeys(layer, summary, clip) {
  const keys = visibleVolumeKeys(clip);
  const start = clip.start, end = endOf(clip);
  const fraction = key => Math.max(0, Math.min(1, (clipTimelineTime(clip, key.time) - clip.start) / clip.length));
  const points = [[0, clipVolumeAt(clip, start)], ...keys.map(key => [fraction(key) * 100, key.volume]),
    [100, clipVolumeAt(clip, end)]];
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const line = document.createElementNS(ns, 'polyline');
  svg.setAttribute('class', 'volumeCurve');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  line.setAttribute('points', points.map(([x, volume]) => x + ',' + volumeLineY(volume)).join(' '));
  line.setAttribute('vector-effect', 'non-scaling-stroke');
  svg.append(line);
  layer.append(svg);
  summary.textContent = audioClipSummary(clip, 'Volumen automatizado');
  for (const key of keys) {
    const marker = makeButton('◆', () => {
      if (busy) return;
      state.selection = clipSelection([clip]);
      state.active = clip.track;
      showToolsTab($('tab-audio'));
      seekClipKey(clip, key);
      updateTrackLabels();
      renderLibrary();
    }, 'volumeKeyMarker');
    marker.type = 'button';
    marker.style.left = fraction(key) * 100 + '%';
    marker.style.top = volumeLineY(key.volume) + '%';
    marker.title = 'Clave de volumen · ' + previewClockText(clipTimelineTime(clip, key.time)) +
      ' · ' + Math.round(key.volume * 1000) / 10 + ' %';
    marker.setAttribute('aria-label', marker.title);
    marker.addEventListener('keydown', event => {
      if (event.key === 'Delete') event.preventDefault();
    });
    layer.append(marker);
  }
}
