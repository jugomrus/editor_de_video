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
function registerMp3Capture() {
  class Mp3Capture extends AudioWorkletProcessor {
    constructor({ processorOptions: { firstFrame, frameCount } }) {
      super();
      this.first = firstFrame;
      this.end = firstFrame + frameCount;
      this.newBuffer();
    }

    newBuffer() {
      this.left = new Int16Array(8192);
      this.right = new Int16Array(8192);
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
        this.left[this.used] = l * (l < 0 ? 32768 : 32767);
        this.right[this.used] = r * (r < 0 ? 32768 : 32767);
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

  registerProcessor('editor-mp3-capture', Mp3Capture);
}

async function loadMp3Capture(context) {
  if (!context.audioWorklet) throw new Error('El navegador no permite capturar la mezcla para MP3.');
  const source = '(' + registerMp3Capture.toString() + ')();';
  const url = 'data:text/javascript,' + encodeURIComponent(source);
  try {
    await context.audioWorklet.addModule(url);
  } catch (error) {
    throw new Error('El navegador no pudo preparar la captura de audio para MP3.', { cause: error });
  }
}

function recordMp3(capture, sampleRate, signal) {
  const encoder = new lamejs.Mp3Encoder(mp3Channels, sampleRate, mp3Bitrate);
  const chunks = [];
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
        const bytes = data.done ? encoder.flush() : encoder.encodeBuffer(data.left, data.right);
        if (bytes.length) chunks.push(bytes);
        if (data.done) {
          cleanup();
          if (!chunks.length) throw new Error('No se pudo generar el archivo MP3.');
          resolve(new Blob(chunks, { type: 'audio/mpeg' }));
        }
      } catch (error) {
        cleanup();
        reject(error);
      }
    };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

async function renderMp3(plan, controller, onProgress) {
  const { signal } = controller;
  const AudioEngine = mp3AudioContext();
  const context = new AudioEngine({ sampleRate: mp3SampleRate });
  const sequences = [];
  let mix, capture;
  try {
    await context.resume();
    signal.throwIfAborted();
    mix = context.createGain();
    sequences.push(...plan.audio.map(segments => exportSequence(segments, { context, destination: mix }, signal)));
    await Promise.all([loadMp3Capture(context), ...sequences.map(sequence => sequence.prepare())]);
    signal.throwIfAborted();

    const clock = () => context.currentTime;
    // Da tiempo a conectar el capturador antes de que llegue el primer bloque.
    const firstFrame = Math.ceil((clock() + 0.05) * context.sampleRate);
    const frameCount = Math.max(1, Math.round(plan.length * context.sampleRate));
    capture = new AudioWorkletNode(context, 'editor-mp3-capture', {
      channelCount: mp3Channels, channelCountMode: 'explicit',
      processorOptions: { firstFrame, frameCount },
    });
    mix.connect(capture);
    // El procesador captura la mezcla y envía silencio a los altavoces.
    capture.connect(context.destination);
    const recording = recordMp3(capture, context.sampleRate, signal);
    const rendering = animateExport(plan.length, signal, clock, time => {
      for (const sequence of sequences) sequence.at(time, true);
      onProgress(time);
    }, firstFrame / context.sampleRate);
    const [blob] = await Promise.all([recording, rendering]);
    return blob;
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
