'use strict';

const mp3SampleRate = 44100;
const mp3Bitrate = 192;
const mp3Channels = 2;
const mp3AudioContext = () => window.AudioContext || window.webkitAudioContext;

function canExportMp3() {
  return Boolean(mp3AudioContext() && typeof AudioWorkletNode === 'function' &&
    typeof lamejs !== 'undefined' && typeof lamejs.Mp3Encoder === 'function');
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

async function renderMp3(plan, controller, onProgress) {
  const encoder = new lamejs.Mp3Encoder(mp3Channels, mp3SampleRate, mp3Bitrate);
  const chunks = [];
  const toInt16 = samples => Int16Array.from(samples, sample => sample * (sample < 0 ? 32768 : 32767));
  await captureExportPcm(plan, controller, onProgress, mp3SampleRate, (left, right) => {
    const bytes = encoder.encodeBuffer(toInt16(left), toInt16(right));
    if (bytes.length) chunks.push(bytes);
  });
  const tail = encoder.flush();
  if (tail.length) chunks.push(tail);
  if (!chunks.length) throw new Error('No se pudo generar el archivo MP3.');
  return new Blob(chunks, { type: 'audio/mpeg' });
}
