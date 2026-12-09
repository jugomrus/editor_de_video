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
  const last = player.media.duration - 0.00001;
  player.media.currentTime = Math.max(0, Math.min(player.target, last));
  player.target = null;
}
function connectPlayer(player, asset, key, time, force, rate = 1, seekOnly = false) {
  if (!asset?.url) { if (player.url) resetPlayer(player); return; }
  const media = player.media, changed = player.key !== key || player.url !== asset.url;
  if (player.url !== asset.url) {
    media.src = asset.url;
    media.load();
    player.url = asset.url;
  }
  player.key = key;
  if (media.playbackRate !== rate) media.playbackRate = rate;
  if (seekOnly && !media.paused) media.pause();
  const tolerance = reversePlayback || seekOnly ? 0.5 / outputFrameRate : 0.25 * rate;
  if (changed || force || (!media.seeking && player.target === null && Math.abs(media.currentTime - time) > tolerance)) {
    player.target = time;
    positionPlayer(player);
  } else if (player.target !== null) player.target = time;
  if (playing && !reversePlayback && !seekOnly && media.paused && (changed || force)) {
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
let previewAudioContext, previewMixMeter, previewAudioPreparation;
const previewAudioAnalysis = new Map();
let previewAnalysisKey;
let previewClipped = false;

function previewAnalysisClips() {
  return state.clips.filter(clip => kindOf(clip) === 'audio' && !state.tracks[clip.track].muted &&
    assetOf(clip.asset)?.url && (clip.normalizePeak || clip.noiseReduction?.strength));
}

function currentPreviewAnalysisKey() {
  return JSON.stringify(previewAnalysisClips().map(clip => [
    clip.id, assetOf(clip.asset).url, clipRate(clip), clip.ramp, effectClipRange(clip), clip.normalizePeak, clip.noiseReduction,
  ]));
}

function checkPreviewAudioAnalysis() {
  if (previewAnalysisKey !== undefined && previewAnalysisKey !== currentPreviewAnalysisKey()) pause();
}

function cancelPreviewAudioPreparation() {
  if (!previewAudioPreparation) return;
  const preparation = previewAudioPreparation;
  previewAudioPreparation = null;
  preparation.abort();
  $('play').textContent = '▶ Reproducir';
}

function releaseAudioPlayer(player) {
  resetPlayer(player);
  player.route?.dispose();
  if (player.processedUrl) URL.revokeObjectURL(player.processedUrl);
}

function syncAudio(force) {
  const audible = new Set();
  if (!state.source && playing && !reversePlayback) {
    for (const clip of state.clips) {
      const track = state.tracks[clip.track], asset = assetOf(clip.asset);
      if (track.kind !== 'audio' || track.muted || !asset.url) continue;
      const range = effectClipRange(clip);
      if (state.time < range.start || state.time >= range.end) continue;
      const key = hasClipCrossfade(clip) ? clip.id : clip.track;
      audible.add(key);
      if (!audioPlayers.has(key)) {
        const media = element('audio');
        media.playsInline = true;
        audioPlayers.set(key, watchPlayer({ media, url: null, key: null, target: null }));
      }
      const player = audioPlayers.get(key);
      const bypass = bypassAudioEnhancement && enhancementSelectionId === clip.id;
      const analysis = bypass ? null : previewAudioAnalysis.get(clip.id);
      if (player.processedBlob !== analysis?.blob) {
        resetPlayer(player);
        if (player.processedUrl) URL.revokeObjectURL(player.processedUrl);
        player.processedBlob = analysis?.blob;
        player.processedUrl = analysis?.blob ? URL.createObjectURL(analysis.blob) : null;
      }
      const gain = clipAudioGain(clip, state.time) * enhancementGain(clip, analysis, bypass) * duckingGain(previewDucking.get(clip.id), state.time);
      if (previewAudioContext) {
        player.route ??= createClipAudioRoute(previewAudioContext, player.media, previewMixMeter.input);
        player.route.set(gain, player.key !== clip.id || force);
      } else player.media.volume = Math.min(1, gain);
      const source = player.processedUrl ? { ...asset, url: player.processedUrl } : asset;
      const time = Math.max(0, clipSourceTime(clip, state.time) - (analysis?.origin ?? 0));
      connectPlayer(player, source, clip.id, time, force, clipPlaybackRate(clip, state.time));
    }
  }
  for (const [track, player] of audioPlayers) {
    if (!audible.has(track)) { releaseAudioPlayer(player); audioPlayers.delete(track); }
  }
  const peak = playing && !state.source && previewMixMeter ? previewMixMeter.read() : 0;
  previewClipped ||= peak >= 1;
  showMixPeak(peak, previewClipped);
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
  previewFade.style.opacity = state.source ? 0 : finalFadeAt(time);
  if (document.activeElement !== exactTime) {
    exactTime.setCustomValidity('');
    exactTime.value = previewClockText(state.time);
  }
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
  $('play').textContent = playing ? (reversePlayback ? '◀ Retrocediendo · Pausar' : '❚❚ Pausar') : previewAudioPreparation ? 'Cancelar análisis' : '▶ Reproducir';
  $('previousFrame').disabled = adjacentFrame(time, frames, -1) === null;
  $('nextFrame').disabled = adjacentFrame(time, frames, 1) === null;
  const frameNumber = frames ? Math.min(frames, Math.floor(time * outputFrameRate + epsilon) + 1) : 0;
  $('previewFrameNumber').textContent = frames ? 'Fotograma ' + frameNumber + ' / ' + frames + ' · ' + outputFrameRate + ' fps' : '';
  colocarCursorLineaDeTiempo();
}
// Coloca el cursor y su tirador en state.time; también tras redibujar la línea de tiempo.
function colocarCursorLineaDeTiempo() {
  $('playhead').style.left = 'calc(var(--label) + var(--relleno-cursor, 0px) + ' + (state.time * state.zoom) + 'px)';
  const thumb = $('playheadThumb');
  thumb.style.left = state.time * state.zoom + 'px';
  thumb.setAttribute('aria-valuenow', String(state.time));
  thumb.setAttribute('aria-valuetext', previewClockText(state.time));
  window.updateAndroidTimelineControls?.();
  globalThis.alinearCursorCentrado?.();
}
watchPlayer(picture);
function playDuration() {
  const original = assetOf(state.source);
  return original ? (original.kind === 'image' ? 0 : original.duration) : duration();
}
let animationPreviewEnd;
function pause() {
  animationPreviewEnd = undefined;
  reversePlayback = false;
  cancelPreviewAudioPreparation();
  previewAudioAnalysis.clear();
  previewDucking.clear();
  previewAnalysisKey = undefined;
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
  const full = playDuration();
  const min = state.source ? 0 : Math.min(full, previewRange.in ?? 0);
  const limit = animationPreviewEnd ?? Math.min(full, state.source ? full : previewRange.out ?? full);
  const current = state.source ? sourceTime : state.time;
  const next = reversePlayback ? Math.max(min, current - elapsed) : Math.min(limit, current + elapsed);
  if (state.source) sourceTime = next;
  else state.time = next;
  if (reversePlayback ? next <= min : next >= limit) {
    if (!state.source && (animationPreviewEnd !== undefined || previewRange.out !== null)) {
      state.time = Math.max(0, (Math.ceil(limit * outputFrameRate - epsilon) - 1) / outputFrameRate);
    }
    pause();
    if (previewDuckingDraft) {
      previewDuckingDraft.status.textContent = 'Muestra terminada.';
      previewDuckingDraft.listen.textContent = 'Escuchar muestra';
    }
  }
  syncPreview();
  $('split').disabled = $('toolsSplit').disabled = !splitTargets().length;
  if (playing) frame = requestAnimationFrame(tick);
}
async function togglePlayback() {
  if (playing || previewAudioPreparation) {
    const canceled = Boolean(previewAudioPreparation);
    pause();
    syncPreview();
    if (canceled) notice('Análisis de audio cancelado.');
    return;
  }
  if (!playDuration()) return;
  if (state.source && sourceTime >= playDuration()) sourceTime = 0;
  if (!state.source) {
    const start = Math.min(duration(), previewRange.in ?? 0);
    const end = Math.min(duration(), previewRange.out ?? duration());
    if (!previewDuckingDraft && (state.time < start || state.time >= (previewRange.out === null ? end : end - 1 / outputFrameRate + epsilon))) state.time = start < end ? start : 0;
  }
  if (!state.source) {
    const controller = new AbortController();
    const { signal } = controller;
    previewAudioPreparation = controller;
    previewAnalysisKey = currentPreviewAnalysisKey();
    syncPreview();
    try {
      const AudioEngine = window.AudioContext || window.webkitAudioContext;
      const clips = state.clips.filter(clip => kindOf(clip) === 'audio' && !state.tracks[clip.track].muted &&
        assetOf(clip.asset)?.url && effectClipRange(clip).end > state.time);
      const enhanced = clips.filter(clip => !bypassAudioEnhancement || clip.id !== enhancementSelectionId);
      if (!AudioEngine && enhanced.some(clip => clip.gainDb || clip.normalizePeak || clip.noiseReduction?.strength)) {
        throw new Error('Este navegador no permite reproducir los ajustes de audio.');
      }
      if (AudioEngine && state.clips.some(clip => kindOf(clip) === 'audio')) {
        previewAudioContext ??= new AudioEngine();
        previewMixMeter ??= createMixMeter(previewAudioContext, previewAudioContext.destination);
        await previewAudioContext.resume();
      }
      previewDucking = await prepareDucking(clips, signal, message => {
        notice(message);
        if (previewDuckingDraft) previewDuckingDraft.status.textContent = message;
      }, previewDuckingDraft);
      for (const clip of enhanced) {
        if (!clip.normalizePeak && !clip.noiseReduction?.strength) continue;
        signal.throwIfAborted();
        const asset = assetOf(clip.asset);
        notice('Preparando audio de «' + asset.name + '»…');
        const analysis = await analyzeClipAudio(clip, asset, effectClipRange(clip), signal);
        signal.throwIfAborted();
        previewAudioAnalysis.set(clip.id, analysis);
      }
      signal.throwIfAborted();
      if (previewAudioAnalysis.size || previewDucking.size) notice('Audio preparado.');
      if (previewDuckingDraft) previewDuckingDraft.status.textContent = 'Reproduciendo muestra con atenuación…';
    } catch (error) {
      if (signal.aborted) return;
      previewAudioPreparation = null;
      pause();
      syncPreview();
      notice(error.message);
      if (previewDuckingDraft) previewDuckingDraft.status.textContent = error.message;
      return;
    }
    previewAudioPreparation = null;
    previewClipped = false;
  }
  playing = true;
  lastTick = performance.now();
  syncPreview(true);
  frame = requestAnimationFrame(tick);
}
