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
      (!offlineExportAudioContext() && !canCaptureExportAudio())))) return Promise.resolve(null);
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

async function encodeFrameAudio(plan, controller, config, onProgress, visibility) {
  const { signal } = controller;
  const mix = await prepareExportAudioMix(plan, frameAudioRate, signal);
  while (true) {
    await visibility.wait(signal);
    const packets = [];
    const encoder = new AudioEncoder({
      output(chunk, metadata) { packets.push({ chunk, metadata }); },
      error(error) { controller.abort(error); },
    });
    let position = 0, paused = false;
    function encode(left, right) {
      signal.throwIfAborted();
      const data = new Float32Array(left.length + right.length);
      data.set(left);
      data.set(right, left.length);
      const audio = new AudioData({ format: 'f32-planar', sampleRate: frameAudioRate, numberOfChannels: 2,
        numberOfFrames: left.length, timestamp: Math.round(position * 1e6 / frameAudioRate), data });
      try { encoder.encode(audio); }
      finally { audio.close(); }
      position += left.length;
    }
    function pauseAudioEncoder() {
      if (!document.hidden || paused) return;
      // Reiniciar solo la compresión desde el PCM evita sumar dos arranques de AAC u Opus.
      paused = true;
      if (encoder.state !== 'closed') encoder.close();
    }
    if (mix) document.addEventListener('visibilitychange', pauseAudioEncoder);
    try {
      encoder.configure(config);
      if (mix) {
        const left = mix.getChannelData(0), right = mix.getChannelData(1);
        for (let first = 0; first < mix.length && !paused; first += 4096) {
          await waitForVideoQueue(encoder, signal);
          if (paused) break;
          const end = Math.min(first + 4096, mix.length);
          encode(left.subarray(first, end).map(limitExportSample), right.subarray(first, end).map(limitExportSample));
          onProgress({ time: Math.min(plan.length, end / frameAudioRate), audio: true });
        }
      } else {
        visibility.setRealtime(true);
        onProgress({ time: 0, audio: true, realtime: true });
        await captureExportPcm(plan, controller, time => onProgress({ time, audio: true, realtime: true }), frameAudioRate, encode);
        visibility.setRealtime(false);
      }
      if (!paused) await encoder.flush();
      signal.throwIfAborted();
      if (!paused) return packets;
    } catch (error) {
      signal.throwIfAborted();
      if (!paused) throw error;
    } finally {
      if (mix) document.removeEventListener('visibilitychange', pauseAudioEncoder);
      else visibility.setRealtime(false);
      if (encoder.state !== 'closed') encoder.close();
    }
  }
}

function copyAvcDecoderConfig(config) {
  const { description, codec, codedWidth, codedHeight } = config ?? {};
  if (!description?.byteLength) throw new Error('El codificador H.264 no proporcionó su configuración de reproducción.');
  const bytes = ArrayBuffer.isView(description)
    ? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
    : new Uint8Array(description);
  return { codec, codedWidth, codedHeight, bytes: bytes.slice() };
}

function sameAvcDecoderConfig(first, next) {
  return first.codec === next.codec && first.codedWidth === next.codedWidth && first.codedHeight === next.codedHeight &&
    first.bytes.length === next.bytes.length && first.bytes.every((byte, index) => byte === next.bytes[index]);
}

async function renderExportFrames(plan, format, canvas, controller, onProgress, settings, config, visibility) {
  const { signal } = controller;
  const { muxer, target } = createFrameMuxer(format.extension, config);
  const video = plan.visual.map(segments => exportSequence(segments, null, signal, true));
  let encoder, draining, forceKey = true;
  function pauseVideoEncoder() {
    if (signal.aborted || !document.hidden || !encoder || draining || encoder.state === 'closed') return;
    const current = encoder;
    function close() { if (current.state !== 'closed') current.close(); }
    signal.addEventListener('abort', close, { once: true });
    draining = current.flush().catch(error => {
      if (!signal.aborted) controller.abort(error);
    }).finally(() => {
      signal.removeEventListener('abort', close);
      close();
      encoder = undefined;
      forceKey = true;
    });
  }
  async function waitForVisibleVideo() {
    while (document.hidden || draining) {
      pauseVideoEncoder();
      if (draining) { await draining; draining = undefined; }
      await visibility.wait(signal);
    }
    signal.throwIfAborted();
  }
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
    let avcHeader;
    function createVideoEncoder() {
      let firstChunk = true;
      const next = new VideoEncoder({
        output(chunk, metadata) {
          try {
            if (format.extension === 'mp4' && (firstChunk || metadata?.decoderConfig?.description)) {
              const header = copyAvcDecoderConfig(metadata?.decoderConfig);
              if (avcHeader && !sameAvcDecoderConfig(avcHeader, header)) {
                throw new Error('El codificador cambió la configuración H.264 al reanudar. Prueba a exportar en WebM.');
              }
              avcHeader ??= header;
            }
            firstChunk = false;
            addAudioThrough(chunk.timestamp);
            muxer.addVideoChunk(chunk, metadata);
          } catch (error) { controller.abort(error); }
        },
        error(error) { controller.abort(error); },
      });
      try { next.configure(config.video); }
      catch (error) { next.close(); throw error; }
      return next;
    }
    document.addEventListener('visibilitychange', pauseVideoEncoder);
    const total = Math.max(1, Math.ceil(plan.length * framerate - epsilon));
    for (let index = 0; index < total; index++) {
      await waitForVisibleVideo();
      if (encoder) await waitForVideoQueue(encoder, signal);
      await waitForVisibleVideo();
      const time = index / framerate;
      const layers = await Promise.all(video.map(sequence => sequence.atFrame(time)));
      await waitForVisibleVideo();
      encoder ??= createVideoEncoder();
      drawExportFrameWithLayout(context, canvas, layers, settings, time);
      const timestamp = Math.round(index * 1e6 / framerate);
      const next = Math.round((index + 1) * 1e6 / framerate);
      const image = new VideoFrame(canvas, { timestamp, duration: next - timestamp });
      try { encoder.encode(image, { keyFrame: forceKey || index % 60 === 0 }); }
      finally { image.close(); }
      forceKey = false;
      if (index % 8 === 0 || index + 1 === total) onProgress({ frame: index + 1, total });
    }
    await waitForVisibleVideo();
    document.removeEventListener('visibilitychange', pauseVideoEncoder);
    if (encoder) await encoder.flush();
    signal.throwIfAborted();
    addAudioThrough(Infinity);
    muxer.finalize();
    const blob = new Blob([target.buffer], { type: 'video/' + format.extension });
    return format.extension === 'webm' ? await updateWebmFrameDuration(blob, total / framerate, signal) : blob;
  } catch (error) {
    controller.abort(error);
    throw error;
  } finally {
    document.removeEventListener('visibilitychange', pauseVideoEncoder);
    if (encoder && encoder.state !== 'closed') encoder.close();
    for (const sequence of video) sequence.dispose();
  }
}
