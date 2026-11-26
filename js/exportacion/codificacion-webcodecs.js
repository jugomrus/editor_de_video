'use strict';

const frameAudioRate = 48000;
const frameExportSupport = new Map();
function hasFrameEncoder() {
  return typeof VideoEncoder === 'function' && typeof VideoFrame === 'function' &&
    typeof Mp4Muxer !== 'undefined' && typeof WebMMuxer !== 'undefined';
}

function canUseWebCodecs(width, height, frameRate, extension, audio, settings = {}) {
  frameRate = standardFrameRate(frameRate);
  if (!hasFrameEncoder() || (audio && (typeof AudioEncoder !== 'function' || typeof AudioData !== 'function' ||
      typeof AudioWorkletNode !== 'function' || !mp3AudioContext()))) return Promise.resolve(null);
  const rates = renderBitrates(width, height, settings);
  const key = [width, height, frameRate, extension, audio, rates.videoBitrate, rates.audioBitrate, Boolean(settings.sizeLimit)].join(':');
  if (!frameExportSupport.has(key)) {
    frameExportSupport.set(key, findFrameConfig(width, height, frameRate, extension, audio, rates, Boolean(settings.sizeLimit)));
  }
  return frameExportSupport.get(key);
}

async function findFrameConfig(width, height, framerate, extension, withAudio, rates, requireAac) {
  const mp4 = extension === 'mp4';
  const videoCodecs = mp4 ? (width * height * framerate > 1920 * 1080 * 30 ?
    ['avc1.640033', 'avc1.420033', 'avc1.640034'] : ['avc1.640028', 'avc1.420028']) : ['vp09.00.10.08', 'vp8'];
  let video, audio;
  for (const hardwareAcceleration of ['prefer-hardware', 'no-preference']) {
    for (const codec of videoCodecs) {
      const config = { codec, width, height, bitrate: rates.videoBitrate, framerate, latencyMode: 'quality', hardwareAcceleration };
      if (mp4) config.avc = { format: 'avc' };
      const supported = await VideoEncoder.isConfigSupported(config).catch(() => null);
      if (supported?.supported) { video = config; break; }
    }
    if (video) break;
  }
  if (!video) return null;
  if (withAudio) {
    for (const codec of mp4 ? (requireAac ? ['mp4a.40.2'] : ['mp4a.40.2', 'opus']) : ['opus']) {
      const config = { codec, sampleRate: frameAudioRate, numberOfChannels: 2, bitrate: rates.audioBitrate };
      const supported = await AudioEncoder.isConfigSupported(config).catch(() => null);
      if (supported?.supported) { audio = config; break; }
    }
    if (!audio) return null;
  }
  return { video, audio };
}

function waitForVideoQueue(encoder, signal) {
  signal.throwIfAborted();
  if (encoder.encodeQueueSize <= 8) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let timer;
    function finish(error) {
      clearTimeout(timer);
      encoder.removeEventListener('dequeue', check);
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve();
    }
    function check() {
      clearTimeout(timer);
      if (encoder.encodeQueueSize <= 8) finish();
      // Algunos navegadores con WebCodecs no emiten dequeue.
      else timer = setTimeout(check, 16);
    }
    function abort() { finish(signal.reason); }
    encoder.addEventListener('dequeue', check);
    signal.addEventListener('abort', abort, { once: true });
    check();
  });
}

function createFrameMuxer(extension, config) {
  const mp4 = extension === 'mp4';
  const library = mp4 ? Mp4Muxer : WebMMuxer;
  const target = new library.ArrayBufferTarget();
  const video = { codec: mp4 ? 'avc' : config.video.codec === 'vp8' ? 'V_VP8' : 'V_VP9',
    width: config.video.width, height: config.video.height, frameRate: standardFrameRate(config.video.framerate) };
  const audioOptions = config.audio && { codec: mp4 ? config.audio.codec === 'opus' ? 'opus' : 'aac' : 'A_OPUS',
    sampleRate: frameAudioRate, numberOfChannels: 2 };
  const muxer = new library.Muxer({ target, video, ...(audioOptions ? { audio: audioOptions } : {}),
    ...(mp4 ? { fastStart: 'in-memory', firstTimestampBehavior: 'cross-track-offset' } : { firstTimestampBehavior: 'offset' }) });
  return { muxer, target };
}

async function encodeFrameAudio(plan, controller, config, onProgress) {
  const { signal } = controller;
  const packets = [];
  const encoder = new AudioEncoder({
    output(chunk, metadata) { packets.push({ chunk, metadata }); },
    error(error) { controller.abort(error); },
  });
  let position = 0;
  try {
    encoder.configure(config);
    await captureExportPcm(plan, controller, time => onProgress({ time, audio: true }), frameAudioRate, (left, right) => {
      signal.throwIfAborted();
      const data = new Float32Array(left.length + right.length);
      data.set(left);
      data.set(right, left.length);
      const audio = new AudioData({ format: 'f32-planar', sampleRate: frameAudioRate, numberOfChannels: 2,
        numberOfFrames: left.length, timestamp: Math.round(position * 1e6 / frameAudioRate), data });
      try { encoder.encode(audio); }
      finally { audio.close(); }
      position += left.length;
    });
    await encoder.flush();
    signal.throwIfAborted();
    // Se guardan los paquetes comprimidos para intercalarlos con el vídeo en WebM.
    return packets;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
}

async function renderExportFrames(plan, format, canvas, controller, onProgress, settings, config) {
  const { signal } = controller;
  const { muxer, target } = createFrameMuxer(format.extension, config);
  const video = plan.visual.map(segments => exportSequence(segments, null, signal));
  let encoder;
  try {
    const audio = config.audio ? await encodeFrameAudio(plan, controller, config.audio, onProgress) : [];
    const { width, height, framerate } = config.video;
    Object.assign(canvas, { width, height });
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('No se pudo preparar la imagen para la exportación.');
    let audioIndex = 0;
    function addAudioThrough(timestamp) {
      while (audioIndex < audio.length && audio[audioIndex].chunk.timestamp <= timestamp) {
        const { chunk, metadata } = audio[audioIndex++];
        muxer.addAudioChunk(chunk, metadata);
      }
    }
    encoder = new VideoEncoder({
      output(chunk, metadata) {
        try { addAudioThrough(chunk.timestamp); muxer.addVideoChunk(chunk, metadata); }
        catch (error) { controller.abort(error); }
      },
      error(error) { controller.abort(error); },
    });
    encoder.configure(config.video);
    const total = Math.max(1, Math.ceil(plan.length * framerate - epsilon));
    for (let index = 0; index < total; index++) {
      await waitForVideoQueue(encoder, signal);
      const time = index / framerate;
      const layers = await Promise.all(video.map(sequence => sequence.atFrame(time)));
      signal.throwIfAborted();
      drawExportFrameWithLayout(context, canvas, layers, settings, time);
      const timestamp = Math.round(index * 1e6 / framerate);
      const next = Math.round((index + 1) * 1e6 / framerate);
      const image = new VideoFrame(canvas, { timestamp, duration: next - timestamp });
      try { encoder.encode(image, { keyFrame: index % 60 === 0 }); }
      finally { image.close(); }
      if (index % 8 === 0 || index + 1 === total) onProgress({ frame: index + 1, total });
    }
    await encoder.flush();
    signal.throwIfAborted();
    addAudioThrough(Infinity);
    muxer.finalize();
    const blob = new Blob([target.buffer], { type: 'video/' + format.extension });
    return format.extension === 'webm' ? await updateWebmFrameDuration(blob, total / framerate, signal) : blob;
  } catch (error) {
    controller.abort(error);
    throw error;
  } finally {
    if (encoder && encoder.state !== 'closed') encoder.close();
    for (const sequence of video) sequence.dispose();
  }
}
