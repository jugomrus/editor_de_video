'use strict';

const clipVolume = clip => clip.volume ?? 1;
function clipGainLabel(clip) {
  const db = clip.gainDb ?? 0;
  return db ? (db > 0 ? '+' : '−') + Math.abs(db).toLocaleString('es-ES') + ' dB' : '';
}

function audioClipSummary(clip, volume) {
  return [clipGainLabel(clip), lengthOf(clip).toFixed(2) + ' s', volume].filter(Boolean).join(' · ');
}

const waveforms = new WeakMap();

const maxWaveformDuration = 60 * 60;
let waveformQueue = Promise.resolve();

function readWaveform(asset) {
  const file = asset.file;
  if (!file || typeof file.arrayBuffer !== 'function') return Promise.resolve(null);
  if (waveforms.has(file)) return waveforms.get(file);

  const result = waveformQueue.then(async () => {
    const Decoder = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!Decoder || asset.duration > maxWaveformDuration) return null;
    const source = await audioDecodeSource(asset, largeAudioSource - Math.ceil(asset.duration * 8000) * 8);
    const decoder = new Decoder(1, 1, 8000);
    const audio = await decoder.decodeAudioData(await source.arrayBuffer());
    const samplesPerPeak = Math.max(64, Math.ceil(audio.length / 65536));
    const peaks = new Float32Array(Math.ceil(audio.length / samplesPerPeak));
    for (let channel = 0; channel < audio.numberOfChannels; channel++) {
      const samples = audio.getChannelData(channel);
      for (let i = 0; i < samples.length; i++) {
        const bin = Math.floor(i / samplesPerPeak);
        peaks[bin] = Math.max(peaks[bin], Math.abs(samples[i]));
      }
    }
    return { peaks, secondsPerPeak: samplesPerPeak / audio.sampleRate, voice: measureVoiceLevel(audio) };
  }).catch(() => null);

  waveforms.set(file, result);
  waveformQueue = result.then(() => undefined);
  return result;
}

function waveformPath(clip, waveform, columns) {
  const { peaks, secondsPerPeak } = waveform;
  const gain = enhancementGain(clip);
  const first = clip.offset / secondsPerPeak;
  const step = clipSourceLength(clip) / secondsPerPeak / columns;
  const upper = [], lower = [];
  for (let i = 0; i < columns; i++) {
    const start = Math.floor(first + i * step);
    const end = Math.min(peaks.length, Math.ceil(first + (i + 1) * step));
    let peak = 0;
    for (let j = start; j < end; j++) peak = Math.max(peak, peaks[j]);
    const y = Math.min(peak * gain, 1) * 22;
    upper.push(i + ' ' + (24 - y).toFixed(2));
    lower.push(i + ' ' + (24 + y).toFixed(2));
  }
  return 'M' + upper.join(' L') + ' L' + lower.reverse().join(' L') + ' Z';
}

function drawWaveform(button, clip, asset, width) {
  if (!asset.file) return;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const columns = Math.min(4096, Math.max(2, Math.ceil(width / 2)));
  const path = document.createElementNS(ns, 'path');
  svg.setAttribute('class', 'waveform');
  svg.setAttribute('viewBox', '0 0 ' + (columns - 1) + ' 48');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.append(path);
  button.append(svg);
  readWaveform(asset).then(waveform => {
    if (!button.isConnected) return;
    if (waveform) path.setAttribute('d', waveformPath(clip, waveform, columns));
    else button.title += ' · Forma de onda no disponible para este archivo';
  });
}

function decorateAudioClip(lane, button, summary, clip, asset, scale) {
  const width = Math.max(1, lengthOf(clip) * scale);
  const gain = clipGainLabel(clip);
  if (gain) {
    const label = ' · Ganancia ' + gain;
    button.title += label;
    button.setAttribute('aria-label', button.getAttribute('aria-label') + label);
  }
  drawWaveform(button, clip, asset, width);

  const layer = element('div', 'volumeLayer');
  layer.style.left = button.style.left;
  layer.style.width = button.style.width;
  lane.append(layer);
  if (clip.volumeKeys?.length) {
    layer.classList.add('automated');
    drawVolumeKeys(layer, summary, clip);
    return;
  }
  const line = element('div', 'volumeLine');
  line.tabIndex = 0;
  line.setAttribute('role', 'slider');
  line.setAttribute('aria-label', 'Volumen de ' + asset.name);
  line.setAttribute('aria-orientation', 'vertical');
  line.setAttribute('aria-valuemin', '0');
  line.setAttribute('aria-valuemax', '100');
  layer.append(line);

  function display() {
    const percent = Math.round(clipVolume(clip) * 1000) / 10;
    const label = percent + ' %';
    line.style.top = volumeLineY(clipVolume(clip)) + '%';
    line.title = 'Volumen ' + label + ' · Arrastra arriba o abajo';
    line.setAttribute('aria-valuenow', percent);
    line.setAttribute('aria-valuetext', label);
    summary.textContent = audioClipSummary(clip, label);
  }
  function setVolume(value) {
    const volume = Math.max(0, Math.min(100, Math.round(value))) / 100;
    if (volume === clipVolume(clip)) return;
    if (!drag) recordEdit();
    clip.volume = volume;
    display();
    updateVolumeKeyControls();
    if (playing && !state.source) syncAudio();
  }

  let drag;
  function stop(cancel = true) {
    const { id, original, value } = drag;
    const volume = clipVolume(clip);
    drag = null;
    activeClipDrag = null;
    if (original === undefined) delete clip.volume;
    else clip.volume = original;
    if (!cancel && volume !== value) setVolume(volume * 100);
    else {
      display();
      updateVolumeKeyControls();
      if (playing && !state.source) syncAudio();
    }
    if (line.hasPointerCapture(id)) line.releasePointerCapture(id);
  }
  line.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag) return;
    cancelClipDrag();
    endCompositionGesture(true);
    drag = { id: event.pointerId, y: event.clientY, value: clipVolume(clip), original: clip.volume };
    activeClipDrag = stop;
    line.focus({ preventScroll: true });
    line.setPointerCapture(event.pointerId);
  });
  line.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    const travel = layer.getBoundingClientRect().height * 0.66;
    if (travel > 0) setVolume((drag.value + (drag.y - event.clientY) / travel) * 100);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    line.addEventListener(type, event => { if (drag?.id === event.pointerId) stop(type !== 'pointerup'); });
  }
  line.addEventListener('keydown', event => {
    if (drag) return;
    const step = event.shiftKey ? 1 : 5;
    const percent = clipVolume(clip) * 100;
    const values = { ArrowUp: percent + step, ArrowRight: percent + step,
      ArrowDown: percent - step, ArrowLeft: percent - step, Home: 0, End: 100 };
    if (!Object.hasOwn(values, event.key)) return;
    event.preventDefault();
    setVolume(values[event.key]);
  });
  display();
}
