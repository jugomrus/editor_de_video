'use strict';

const frameAudioRate = 48000;
const frameExportSupport = new Map();
function hasFrameEncoder() {
  return typeof VideoEncoder === 'function' && typeof VideoFrame === 'function' &&
    typeof Mp4Muxer !== 'undefined' && typeof WebMMuxer !== 'undefined';
}

function canUseWebCodecs(width, height, frameRate, extension, audio) {
  frameRate = standardFrameRate(frameRate);
  if (!hasFrameEncoder() || (audio && (typeof AudioEncoder !== 'function' || typeof AudioData !== 'function' ||
      (!offlineExportAudioContext() && !canCaptureExportAudio())))) return Promise.resolve(null);
  const key = [width, height, frameRate, extension, audio].join(':');
  if (!frameExportSupport.has(key)) {
    frameExportSupport.set(key, findFrameConfig(width, height, frameRate, extension, audio));
  }
  return frameExportSupport.get(key);
}

async function findFrameConfig(width, height, framerate, extension, withAudio) {
  const mp4 = extension === 'mp4';
  const videoCodecs = mp4 ? (width * height * framerate > 1920 * 1080 * 30 ?
    ['avc1.640033', 'avc1.420033', 'avc1.640034'] : ['avc1.640028', 'avc1.420028']) : ['vp09.00.10.08', 'vp8'];
  const bitrate = Math.round(Math.max(2500000, width * height * 3.3));
  let video, audio;
  for (const codec of videoCodecs) {
    const config = { codec, width, height, bitrate, framerate, latencyMode: 'quality' };
    if (mp4) config.avc = { format: 'avc' };
    const supported = await VideoEncoder.isConfigSupported(config).catch(() => null);
    if (supported?.supported) { video = config; break; }
  }
  if (!video) return null;
  if (withAudio) {
    for (const codec of mp4 ? ['mp4a.40.2', 'opus'] : ['opus']) {
      const config = { codec, sampleRate: frameAudioRate, numberOfChannels: 2, bitrate: 160000 };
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

async function encodeFrameAudio(plan, controller, config, onProgress, visibility) {
  const { signal } = controller;
  let mix, offlineError;
  try {
    mix = await renderOfflineExportAudio(plan, frameAudioRate, signal);
  } catch (error) {
    signal.throwIfAborted();
    offlineError = error;
  }
  if (!mix && !canCaptureExportAudio()) {
    throw new Error('No se pudo mezclar el audio sin conexión al reloj de reproducción.', { cause: offlineError });
  }
  const packets = [];
  const encoder = new AudioEncoder({
    output(chunk, metadata) { packets.push({ chunk, metadata }); },
    error(error) { controller.abort(error); },
  });
  let position = 0;
  const encode = (left, right) => {
    signal.throwIfAborted();
    const data = new Float32Array(left.length + right.length);
    data.set(left);
    data.set(right, left.length);
    const audio = new AudioData({ format: 'f32-planar', sampleRate: frameAudioRate, numberOfChannels: 2,
      numberOfFrames: left.length, timestamp: Math.round(position * 1e6 / frameAudioRate), data });
    try { encoder.encode(audio); }
    finally { audio.close(); }
    position += left.length;
  };
  try {
    encoder.configure(config);
    if (mix) {
      const left = mix.getChannelData(0), right = mix.getChannelData(1);
      const limit = sample => Math.max(-1, Math.min(1, sample));
      for (let first = 0; first < mix.length; first += 4096) {
        await waitForVideoQueue(encoder, signal);
        await visibility.wait(signal);
        const end = Math.min(first + 4096, mix.length);
        encode(left.subarray(first, end).map(limit), right.subarray(first, end).map(limit));
        onProgress({ time: Math.min(plan.length, end / frameAudioRate), audio: true });
      }
    } else {
      await visibility.wait(signal);
      visibility.setRealtime(true);
      try {
        onProgress({ time: 0, audio: true, realtime: true });
        await captureExportPcm(plan, controller, time => onProgress({ time, audio: true, realtime: true }), frameAudioRate, encode);
      } finally {
        visibility.setRealtime(false);
      }
    }
    await encoder.flush();
    signal.throwIfAborted();
    // Se guardan los paquetes comprimidos para intercalarlos con el vídeo en WebM.
    return packets;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
}

async function renderExportFrames(plan, format, canvas, controller, onProgress, settings, config, visibility) {
  const { signal } = controller;
  const { muxer, target } = createFrameMuxer(format.extension, config);
  const video = plan.visual.map(segments => exportSequence(segments, null, signal, true));
  let encoder;
  try {
    const audio = config.audio ? await encodeFrameAudio(plan, controller, config.audio, onProgress, visibility) : [];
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
      await visibility.wait(signal);
      await waitForVideoQueue(encoder, signal);
      await visibility.wait(signal);
      const time = index / framerate;
      const layers = await Promise.all(video.map(sequence => sequence.atFrame(time)));
      await visibility.wait(signal);
      drawExportFrame(context, canvas, layers, settings.fit, time, framerate);
      const timestamp = Math.round(index * 1e6 / framerate);
      const next = Math.round((index + 1) * 1e6 / framerate);
      const image = new VideoFrame(canvas, { timestamp, duration: next - timestamp });
      try { encoder.encode(image, { keyFrame: index % 60 === 0 }); }
      finally { image.close(); }
      if (index % 8 === 0 || index + 1 === total) onProgress({ frame: index + 1, total });
    }
    await visibility.wait(signal);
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
