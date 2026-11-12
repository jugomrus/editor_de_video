'use strict';

function resetPlayer(player) {
  player.media.pause();
  if (player.url) {
    player.media.removeAttribute('src');
    player.media.load();
  }
  player.url = player.key = player.target = null;
}
function positionPlayer(player) {
  if (player.target === null || player.media.readyState < 1) return;
  player.media.currentTime = Math.min(player.target, player.media.duration);
  player.target = null;
}
function connectPlayer(player, asset, key, time, force, rate = 1) {
  if (!asset?.url) { if (player.url) resetPlayer(player); return; }
  const media = player.media, changed = player.key !== key;
  if (player.url !== asset.url) {
    media.src = asset.url;
    media.load();
    player.url = asset.url;
  }
  player.key = key;
  if (media.playbackRate !== rate) media.playbackRate = rate;
  if (changed || force || (!media.seeking && player.target === null && Math.abs(media.currentTime - time) > 0.25 * rate)) {
    player.target = time;
    positionPlayer(player);
  } else if (player.target !== null) player.target = time;
  if (playing && media.paused && (changed || force)) {
    media.play().catch(error => {
      if (playing && player.key === key && error.name !== 'AbortError') notice('No se ha podido reproducir: ' + asset.name);
    });
  }
}
function watchPlayer(player) {
  player.media.addEventListener('loadedmetadata', () => positionPlayer(player));
  return player;
}
function currentClip() {
  return state.source ? null : state.clips.reduce((visible, item) => {
    if (kindOf(item) === 'video' && item.start <= state.time && state.time < endOf(item) &&
        (!visible || item.track < visible.track)) return item;
    return visible;
  }, null);
}
function syncAudio(force) {
  const audible = new Set();
  if (!state.source && playing) {
    for (const clip of state.clips) {
      const track = state.tracks[clip.track], asset = assetOf(clip.asset);
      if (track.kind !== 'audio' || track.muted || !asset.url) continue;
      const range = effectClipRange(clip);
      if (state.time < range.start || state.time >= range.end) continue;
      const key = hasClipCrossfade(clip) ? clip.id : clip.track;
      audible.add(key);
      if (!audioPlayers.has(key)) {
        const media = element('video');
        media.playsInline = true;
        audioPlayers.set(key, watchPlayer({ media, url: null, key: null, target: null }));
      }
      const player = audioPlayers.get(key);
      player.media.volume = clipAudioGain(clip, state.time);
      connectPlayer(player, asset, clip.id, Math.max(0, clipSourceTime(clip, state.time)), force, clipRate(clip));
    }
  }
  for (const [track, player] of audioPlayers) {
    if (!audible.has(track)) { resetPlayer(player); audioPlayers.delete(track); }
  }
}
function previewClockText(seconds) {
  const milliseconds = Math.round(seconds * 1000);
  return clockText(Math.floor(milliseconds / 1000)) + '.' + String(milliseconds % 1000).padStart(3, '0');
}

function syncPreview(force = false) {
  const clip = currentClip();
  const asset = assetOf(state.source ?? clip?.asset);
  const time = state.source ? sourceTime : state.time;
  const hasVisual = syncComposition(force);
  syncAudio(force);
  updateVolumeKeyControls();
  $('previewStage').classList.toggle('original', Boolean(state.source));
  $('stageText').hidden = hasVisual;
  $('stageText').textContent = asset?.url ? 'Escucha del archivo de audio original.' :
    asset ? 'Vuelve a importar este archivo para vincularlo.' :
    state.clips.length ? 'Sin imagen en este punto de la línea de tiempo.' : 'Suelta aquí un vídeo o una imagen para añadirlo a la línea de tiempo.';
  $('previewMode').textContent = state.source ? 'Archivo original · ' + asset.name : 'Vista del vídeo de salida';
  const limit = playDuration();
  const frames = previewFrameCount(limit);
  $('clock').textContent = previewClockText(time) + ' / ' + previewClockText(limit);
  $('play').disabled = limit === 0;
  $('play').textContent = playing ? '❚❚ Pausar' : '▶ Reproducir';
  $('previousFrame').disabled = adjacentFrame(time, frames, -1) === null;
  $('nextFrame').disabled = adjacentFrame(time, frames, 1) === null;
  const frameNumber = frames ? Math.min(frames, Math.floor(time * outputFrameRate + epsilon) + 1) : 0;
  $('previewFrameNumber').textContent = frames ? 'Fotograma ' + frameNumber + ' / ' + frames + ' · ' + outputFrameRate + ' fps' : '';
  $('playhead').style.left = 'calc(var(--label) + ' + (state.time * state.zoom) + 'px)';
  const thumb = $('playheadThumb');
  thumb.style.left = state.time * state.zoom + 'px';
  thumb.setAttribute('aria-valuenow', String(state.time));
  thumb.setAttribute('aria-valuetext', previewClockText(state.time));
}
watchPlayer(picture);
function playDuration() {
  const original = assetOf(state.source);
  return original ? (original.kind === 'image' ? 0 : original.duration) : duration();
}
function pause() {
  playing = false;
  cancelAnimationFrame(frame);
  video.pause();
  pauseCompositionLayers();
  for (const player of audioPlayers.values()) player.media.pause();
}
function seek(time, refreshSelection = true) {
  pause(); state.source = null; state.time = Math.max(0, Math.min(time, maxTimeline));
  syncPreview(true);
  if (refreshSelection) updateSelection();
}
function previewFrameCount(limit) {
  return limit > 0 ? Math.max(1, Math.ceil(limit * outputFrameRate - epsilon)) : 0;
}
function adjacentFrame(time, frames, direction) {
  if (!frames) return null;
  const position = time * outputFrameRate;
  const index = direction < 0
    ? Math.min(frames - 1, Math.ceil(position - epsilon) - 1)
    : Math.floor(position + epsilon) + 1;
  return index >= 0 && index < frames ? index : null;
}
function stepPreviewFrame(direction) {
  const time = state.source ? sourceTime : state.time;
  const index = adjacentFrame(time, previewFrameCount(playDuration()), direction);
  if (index === null) return;
  const nextTime = index / outputFrameRate;
  if (state.source) {
    pause();
    sourceTime = nextTime;
    syncPreview(true);
  } else seek(nextTime);
}
function tick(now) {
  if (!playing) return;
  const elapsed = (now - lastTick) / 1000;
  lastTick = now;
  const limit = playDuration();
  if (state.source) sourceTime = Math.min(limit, sourceTime + elapsed);
  else state.time = Math.min(limit, state.time + elapsed);
  if ((state.source ? sourceTime : state.time) >= limit) pause();
  syncPreview();
  $('split').disabled = $('toolsSplit').disabled = !splitTargets().length;
  if (playing) frame = requestAnimationFrame(tick);
}
function togglePlayback() {
  if (playing) { pause(); syncPreview(); return; }
  if (!playDuration()) return;
  if (state.source && sourceTime >= playDuration()) sourceTime = 0;
  if (!state.source && state.time >= playDuration()) state.time = 0;
  playing = true;
  lastTick = performance.now();
  syncPreview(true);
  frame = requestAnimationFrame(tick);
}
