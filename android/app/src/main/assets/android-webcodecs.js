'use strict';

async function androidAvcConfiguration(canvas) {
  const pixels = canvas.width * canvas.height;
  const level = pixels > 1920 * 1080 ? '34' : pixels > 1280 * 720 ? '2a' : '28';
  for (const profile of ['6400', '4200']) {
    const config = {
      codec: 'avc1.' + profile + level,
      width: canvas.width, height: canvas.height,
      framerate: outputFrameRate,
      bitrate: Math.round(Math.max(2500000, pixels * 3.3)),
      latencyMode: 'realtime', avc: { format: 'annexb' },
    };
    try {
      if ((await VideoEncoder.isConfigSupported(config)).supported) return config;
    } catch { /* Se prueba el siguiente perfil. */ }
  }
  throw new Error('Este WebView no ofrece codificación H.264 para el tamaño seleccionado.');
}

function androidOfflineLane(segments, signal) {
  let index = 0, reader;
  return {
    async frameAt(time) {
      while (index < segments.length && time >= segments[index].end) {
        reader?.dispose();
        reader = undefined;
        index++;
      }
      const segment = segments[index];
      if (!segment || time < segment.start) return null;
      reader ??= createExportReader(segment, null, signal);
      await reader.prepared;
      if (reader.error) throw reader.error;
      signal.throwIfAborted();
      const media = reader.media;
      if (media && segment.asset.kind === 'video') {
        const target = Math.max(0, Math.min(segment.asset.duration,
          segment.offset + (time - segment.start) * clipRate(segment.clip)));
        if (Math.abs(media.currentTime - target) > 0.0001) {
          media.currentTime = target;
          await waitForExportMedia(media, () => !media.seeking && media.readyState >= 2, signal, segment.asset.name);
        }
      }
      return { media, clip: segment.clip, asset: segment.asset };
    },
    dispose() { reader?.dispose(); },
  };
}

function sendAndroidAvcSample(chunk) {
  const bytes = new Uint8Array(chunk.byteLength);
  chunk.copyTo(bytes);
  const batch = 192 * 1024;
  for (let offset = 0; offset < bytes.length; offset += batch) {
    const part = bytes.subarray(offset, offset + batch);
    let binary = '';
    for (let at = 0; at < part.length; at += 8192) binary += String.fromCharCode(...part.subarray(at, at + 8192));
    if (!nativeEditor.timelineSample(btoa(binary), offset + batch >= bytes.length, chunk.timestamp, chunk.type === 'key')) {
      throw new Error(nativeEditor.timelineExportStatus().replace(/^error:/, '') || 'No se pudo escribir el MP4.');
    }
  }
}

function waitAndroidExportStatus(signal) {
  return new Promise((resolve, reject) => {
    let timer;
    function finish(error) {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve();
    }
    function abort() { finish(signal.reason); }
    function check() {
      if (signal.aborted) return abort();
      const state = nativeEditor.timelineExportStatus();
      if (state === 'saved') return finish();
      if (state.startsWith('error:')) return finish(new Error(state.slice(6)));
      timer = setTimeout(check, 200);
    }
    signal.addEventListener('abort', abort, { once: true });
    check();
  });
}

$('shareNativeExport').onclick = () => nativeEditor.shareTimelineExport();

if (typeof VideoEncoder === 'function' && typeof VideoFrame === 'function' && nativeEditor.beginTimelineExport) {
  window.androidRenderExport = async (plan, canvas, { signal }, onProgress, settings, name) => {
    if (plan.audio.length) throw new Error('Este modo experimental admite montajes sin pistas de audio activas. Usa el MP4 habitual para exportar el sonido.');
    if (!plan.visual.length || !plan.length) throw new Error('Añade vídeo, imágenes o texto al montaje.');
    sizeExportCanvas(canvas, plan.reference, settings);
    const graphics = canvas.getContext('2d', { alpha: false });
    if (!graphics) throw new Error('No se pudo preparar el lienzo.');
    const config = await androidAvcConfiguration(canvas);
    signal.throwIfAborted();
    const lanes = plan.visual.map(segments => androidOfflineLane(segments, signal));
    let started = false, encoder, failure, written = 0;
    const count = Math.max(1, Math.ceil(plan.length * outputFrameRate - epsilon));
    try {
      if (!nativeEditor.beginTimelineExport(name.slice(0, 140), canvas.width, canvas.height)) {
        throw new Error('Android no pudo preparar otra exportación.');
      }
      started = true;
      encoder = new VideoEncoder({
        output(chunk) {
          if (failure || signal.aborted) return;
          try { sendAndroidAvcSample(chunk); written++; }
          catch (error) { failure = error; }
        },
        error(error) { failure = error; },
      });
      encoder.configure(config);
      for (let i = 0; i < count; i++) {
        signal.throwIfAborted();
        if (failure) throw failure;
        const time = i / outputFrameRate;
        const layers = await Promise.all(lanes.map(lane => lane.frameAt(time)));
        drawExportFrame(graphics, canvas, layers, settings.fit, time);
        const timestamp = Math.round(time * 1000000);
        const next = Math.round(Math.min(plan.length, (i + 1) / outputFrameRate) * 1000000);
        const frame = new VideoFrame(canvas, { timestamp, duration: Math.max(1, next - timestamp) });
        try { encoder.encode(frame, { keyFrame: i % (2 * outputFrameRate) === 0 }); }
        finally { frame.close(); }
        if (i % 8 === 7) await encoder.flush();
        const progress = (i + 1) / count;
        nativeEditor.timelineProgress(Math.floor(progress * 90 / 5) * 5);
        onProgress(progress * plan.length);
      }
      await encoder.flush();
      if (failure) throw failure;
      if (written !== count) throw new Error('El codificador omitió fotogramas. Prueba una resolución inferior.');
      signal.throwIfAborted();
      if (!nativeEditor.finishTimelineExport()) throw new Error(nativeEditor.timelineExportStatus().replace(/^error:/, ''));
      exportStatus.textContent = 'Guardando el MP4 en Descargas…';
      await waitAndroidExportStatus(signal);
      started = false;
    } finally {
      if (started) nativeEditor.cancelTimelineExport();
      if (encoder && encoder.state !== 'closed') encoder.close();
      lanes.forEach(lane => lane.dispose());
    }
  };
}
