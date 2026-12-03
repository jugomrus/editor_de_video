'use strict';

const mp3SampleRate = 44100;
const mp3Bitrate = 192;
const mp3Channels = 2;
const mp3AudioContext = () => window.AudioContext || window.webkitAudioContext;
const offlineExportAudioContext = () => window.OfflineAudioContext || window.webkitOfflineAudioContext;
const limitExportSample = sample => Math.max(-1, Math.min(1, sample));

function canCaptureExportAudio() {
  return Boolean(mp3AudioContext() && typeof AudioWorkletNode === 'function');
}

function canExportMp3() {
  return Boolean((offlineExportAudioContext() || canCaptureExportAudio()) &&
    typeof lamejs !== 'undefined' && typeof lamejs.Mp3Encoder === 'function');
}

// Solapa ventanas alineadas por similitud para cambiar la duración sin remuestrear el tono.
async function stretchExportAudio(context, input, start, length, rate, signal) {
  const output = context.createBuffer(input.numberOfChannels, length, input.sampleRate);
  const source = Array.from({ length: input.numberOfChannels }, (_, i) => input.getChannelData(i));
  const target = source.map((_, i) => output.getChannelData(i));
  const hop = Math.round(input.sampleRate * 0.02);
  const search = Math.round(input.sampleRate * 0.012);
  const last = Math.max(start, input.length - hop * 2);
  let previous = start;
  for (let frame = 0; frame < length; frame += hop) {
    if (frame % (hop * 64) === 0) {
      await yieldAudioAnalysis();
      signal.throwIfAborted();
    }
    const expected = Math.min(last, start + Math.round(frame * rate));
    let best = expected, bestScore = -Infinity;
    if (frame) {
      const first = Math.max(start, expected - search);
      const limit = Math.min(last, expected + search);
      for (let candidate = first; candidate <= limit; candidate += 4) {
        let dot = 0, energy = 0;
        for (const samples of source) {
          for (let i = 0; i < hop; i += 8) {
            const value = samples[candidate + i] ?? 0;
            dot += value * (samples[previous + hop + i] ?? 0);
            energy += value * value;
          }
        }
        const score = dot / Math.sqrt(energy + 1e-12) - Math.abs(expected - candidate) * 1e-7;
        if (score > bestScore) { bestScore = score; best = candidate; }
      }
    }
    for (const [channel, samples] of source.entries()) {
      const end = Math.min(hop, length - frame);
      for (let i = 0; i < end; i++) {
        const next = samples[best + i] ?? 0;
        const overlap = samples[previous + hop + i] ?? 0;
        target[channel][frame + i] = frame ? overlap + (next - overlap) * i / hop : next;
      }
    }
    previous = best;
  }
  return output;
}

async function renderOfflineExportAudio(plan, sampleRate, signal) {
  const Offline = offlineExportAudioContext();
  if (!Offline) return null;
  const frames = Math.max(1, Math.round(plan.length * sampleRate));
  // Reserva margen para los búferes del navegador y mantiene la vía en tiempo real para montajes grandes.
  let remaining = maxAudioAnalysisBytes - frames * 16;
  if (remaining <= 0) return null;
  const context = new Offline(2, frames, sampleRate);
  const decoded = new Map();
  for (const segment of plan.audio.flat()) {
    signal.throwIfAborted();
    const { asset, clip, analysis } = segment;
    // La velocidad progresiva y la inversión siguen en la vía en tiempo real, que ya las reproduce.
    if (clip.ramp || clip.reverse) return null;
    const file = analysis?.blob ?? asset.file;
    if (!file) return null;
    if (!decoded.has(file)) {
      if (!analysis?.blob && asset.duration * sampleRate * 8 > remaining) return null;
      const data = analysis?.blob ?? await audioDecodeSource(asset, remaining);
      if (data.size > remaining) return null;
      const bytes = await data.arrayBuffer();
      signal.throwIfAborted();
      const buffer = await context.decodeAudioData(bytes);
      signal.throwIfAborted();
      remaining -= buffer.length * buffer.numberOfChannels * 4;
      if (remaining <= 0) return null;
      decoded.set(file, buffer);
    }
    let buffer = decoded.get(file);
    const rate = clipRate(clip);
    let offset = Math.max(0, segment.offset - (analysis?.origin ?? 0));
    const start = Math.max(0, segment.start);
    const end = Math.min(plan.length, segment.end);
    if (end <= start || offset >= buffer.duration) continue;
    if (rate !== 1) {
      const first = Math.round(offset * sampleRate);
      const length = Math.min(Math.round((end - start) * sampleRate), Math.floor((buffer.length - first) / rate));
      if (length <= 0) continue;
      remaining -= length * buffer.numberOfChannels * 4;
      if (remaining <= 0) return null;
      buffer = await stretchExportAudio(context, buffer, first, length, rate, signal);
      offset = 0;
    }
    const node = context.createBufferSource();
    const gain = context.createGain();
    node.buffer = buffer;
    node.connect(gain).connect(context.destination);
    const factor = enhancementGain(clip, analysis);
    if (segment.envelope) {
      const points = Math.max(2, Math.ceil((end - start) * 200) + 1);
      remaining -= points * 4;
      if (remaining <= 0) return null;
      const curve = Float32Array.from({ length: points }, (_, i) => {
        const time = Math.min(end - 1e-7, start + (end - start) * i / (points - 1));
        const moment = Math.max(start, time);
        return clipAudioGain(clip, moment) * factor * duckingGain(segment.ducking, moment);
      });
      gain.gain.setValueCurveAtTime(curve, start, end - start);
    } else gain.gain.value = segment.gain * factor;
    node.start(start, offset);
    node.stop(end);
  }
  signal.throwIfAborted();
  const rendering = context.startRendering();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    rendering.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

async function prepareExportAudioMix(plan, sampleRate, signal) {
  let mix, offlineError;
  try { mix = await renderOfflineExportAudio(plan, sampleRate, signal); }
  catch (error) {
    signal.throwIfAborted();
    offlineError = error;
  }
  if (!mix && !canCaptureExportAudio()) {
    throw new Error('El navegador no pudo preparar la mezcla de audio.', { cause: offlineError });
  }
  return mix;
}

// El módulo se crea a partir de esta función para poder abrir el editor con file://.
function registerPcmCapture() {
  class PcmCapture extends AudioWorkletProcessor {
    constructor({ processorOptions: { firstFrame, frameCount } }) {
      super();
      this.first = firstFrame;
      this.end = firstFrame + frameCount;
      this.newBuffer();
    }

    newBuffer() {
      this.left = new Float32Array(4096);
      this.right = new Float32Array(4096);
      this.used = 0;
    }

    process([input], [output]) {
      if (this.finished) return false;
      const start = Math.max(0, this.first - currentFrame);
      const end = Math.min(output[0].length, this.end - currentFrame);
      const [left, right = left] = input;
      for (let i = start; i < end; i++) {
        const l = Math.max(-1, Math.min(1, left?.[i] ?? 0));
        const r = Math.max(-1, Math.min(1, right?.[i] ?? 0));
        this.left[this.used] = l;
        this.right[this.used] = r;
        this.used++;
        if (this.used === this.left.length) {
          this.sendSamples();
          this.newBuffer();
        }
      }
      if (currentFrame + output[0].length < this.end) return true;
      this.finished = true;
      if (this.used) this.sendSamples();
      this.port.postMessage({ done: true });
      return false;
    }

    sendSamples() {
      const left = this.left.subarray(0, this.used);
      const right = this.right.subarray(0, this.used);
      this.port.postMessage({ left, right }, [left.buffer, right.buffer]);
    }
  }

  registerProcessor('editor-pcm-capture', PcmCapture);
}

async function loadPcmCapture(context) {
  if (!context.audioWorklet) throw new Error('El navegador no permite capturar la mezcla.');
  const source = '(' + registerPcmCapture.toString() + ')();';
  const url = 'data:text/javascript,' + encodeURIComponent(source);
  try {
    await context.audioWorklet.addModule(url);
  } catch (error) {
    throw new Error('El navegador no pudo preparar la captura de audio.', { cause: error });
  }
}

function recordPcm(capture, signal, onSamples) {
  return new Promise((resolve, reject) => {
    function cleanup() {
      signal.removeEventListener('abort', abort);
      capture.onprocessorerror = capture.port.onmessage = null;
    }
    function abort() {
      cleanup();
      reject(signal.reason);
    }
    capture.onprocessorerror = () => {
      cleanup();
      reject(new Error('Se interrumpió la captura de audio.'));
    };
    capture.port.onmessage = ({ data }) => {
      try {
        if (data.done) {
          cleanup();
          resolve();
        } else onSamples(data.left, data.right);
      } catch (error) {
        cleanup();
        reject(error);
      }
    };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

async function captureExportPcm(plan, controller, onProgress, sampleRate, onSamples) {
  const { signal } = controller;
  const AudioEngine = mp3AudioContext();
  const context = new AudioEngine({ sampleRate });
  const sequences = [];
  let mix, capture;
  try {
    await context.resume();
    signal.throwIfAborted();
    mix = context.createGain();
    sequences.push(...plan.audio.map(segments => exportSequence(segments, { context, destination: mix }, signal)));
    await Promise.all([loadPcmCapture(context), ...sequences.map(sequence => sequence.prepare())]);
    signal.throwIfAborted();

    const clock = () => context.currentTime;
    // Da tiempo a conectar el capturador antes de que llegue el primer bloque.
    const firstFrame = Math.ceil((clock() + 0.05) * context.sampleRate);
    const frameCount = Math.max(1, Math.round(plan.length * context.sampleRate));
    capture = new AudioWorkletNode(context, 'editor-pcm-capture', {
      channelCount: mp3Channels, channelCountMode: 'explicit',
      processorOptions: { firstFrame, frameCount },
    });
    mix.connect(capture);
    // El procesador captura la mezcla y envía silencio a los altavoces.
    capture.connect(context.destination);
    const recording = recordPcm(capture, signal, onSamples);
    const rendering = animateExport(plan.length, signal, clock, time => {
      for (const sequence of sequences) sequence.at(time, true);
      onProgress(time);
    }, firstFrame / context.sampleRate);
    await Promise.all([recording, rendering]);
  } catch (error) {
    controller.abort(error);
    throw error;
  } finally {
    for (const sequence of sequences) sequence.dispose();
    if (capture) {
      capture.disconnect();
      capture.port.close();
    }
    mix?.disconnect();
    if (context.state !== 'closed') await context.close().catch(() => {});
  }
}

async function renderMp3(plan, controller, onProgress, visibility) {
  const { signal } = controller;
  const mix = await prepareExportAudioMix(plan, mp3SampleRate, signal);
  const encoder = new lamejs.Mp3Encoder(mp3Channels, mp3SampleRate, mp3Bitrate);
  const chunks = [];
  const toInt16 = samples => Int16Array.from(samples, sample => limitExportSample(sample) * (sample < 0 ? 32768 : 32767));
  function encode(left, right) {
    const bytes = encoder.encodeBuffer(toInt16(left), toInt16(right));
    if (bytes.length) chunks.push(bytes);
  }
  if (mix) {
    const left = mix.getChannelData(0), right = mix.getChannelData(1);
    for (let first = 0; first < mix.length; first += 1152) {
      if (first % (1152 * 16) === 0) await yieldAudioAnalysis();
      await visibility.wait(signal);
      const end = Math.min(first + 1152, mix.length);
      encode(left.subarray(first, end), right.subarray(first, end));
      onProgress(Math.min(plan.length, end / mp3SampleRate));
    }
  } else {
    await visibility.wait(signal);
    visibility.setRealtime(true);
    try {
      onProgress(0, true);
      await captureExportPcm(plan, controller, time => onProgress(time, true), mp3SampleRate, encode);
    } finally { visibility.setRealtime(false); }
  }
  await visibility.wait(signal);
  const tail = encoder.flush();
  if (tail.length) chunks.push(tail);
  if (!chunks.length) throw new Error('No se pudo generar el archivo MP3.');
  return new Blob(chunks, { type: 'audio/mpeg' });
}
