'use strict';

function waitForExportMedia(media, ready, signal, filename, pauseWhenHidden) {
  return new Promise((resolve, reject) => {
    const events = ['loadedmetadata', 'loadeddata', 'canplay', 'seeked', 'load', 'error'];
    let timeout;
    function updateTimeout() {
      clearTimeout(timeout);
      if (!pauseWhenHidden || !document.hidden) {
        timeout = setTimeout(() => {
          if (!pauseWhenHidden || !document.hidden) finish(new Error('No se pudo preparar «' + filename + '».'));
        }, 15000);
      }
    }
    function finish(error) {
      clearTimeout(timeout);
      for (const event of events) media.removeEventListener(event, check);
      signal.removeEventListener('abort', abort);
      if (pauseWhenHidden) document.removeEventListener('visibilitychange', updateTimeout);
      if (error) reject(error);
      else resolve();
    }
    function abort() { finish(signal.reason); }
    function check(event) {
      if (signal.aborted) abort();
      else if (media.error || event?.type === 'error') finish(new Error('No se pudo leer «' + filename + '».'));
      else if (ready()) finish();
    }
    for (const event of events) media.addEventListener(event, check);
    signal.addEventListener('abort', abort, { once: true });
    if (pauseWhenHidden) document.addEventListener('visibilitychange', updateTimeout);
    updateTimeout();
    check();
  });
}

function createExportReader(segment, mix, signal, pauseWhenHidden) {
  if (isGeneratedClip(segment.clip)) return { media: null, ready: true, play() {}, dispose() {} };
  const still = segment.asset.kind === 'image';
  const media = element(still ? 'img' : mix ? 'audio' : 'video');
  media.preload = 'auto';
  media.playsInline = true;
  media.muted = !mix;
  const reader = { media, ready: false, started: false, disposed: false, error: null };
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  let processedUrl;
  const route = mix ? createClipAudioRoute(mix.context, media, mix.destination) : null;
  reader.prepared = (async () => {
    const analysis = segment.analysis;
    const offset = (mix || segment.start === undefined ? segment.offset : visualSourceTime(segment.clip, segment.start)) - (analysis?.origin ?? 0);
    if (route) {
      const factor = enhancementGain(segment.clip, analysis);
      route.set(segment.envelope ? 0 : segment.gain * factor, true);
      if (segment.envelope) reader.updateGain = time => {
        route.set(clipAudioGain(segment.clip, time) * factor * duckingGain(segment.ducking, time), !reader.started);
      };
    }
    if (analysis?.blob) processedUrl = URL.createObjectURL(analysis.blob);
    media.src = processedUrl ?? segment.asset.url;
    if (still) {
      await waitForExportMedia(media, () => media.naturalWidth > 0, controller.signal, segment.asset.name, pauseWhenHidden);
      reader.ready = true;
      return;
    }
    await waitForExportMedia(media, () => media.readyState >= 1, controller.signal, segment.asset.name, pauseWhenHidden);
    media.playbackRate = clipRate(segment.clip);
    if (Math.abs(media.currentTime - offset) > 0.0001) media.currentTime = Math.max(0, offset);
    await waitForExportMedia(media, () => media.readyState >= 2 && !media.seeking, controller.signal, segment.asset.name, pauseWhenHidden);
    reader.ready = true;
  })().catch(error => { if (!reader.disposed) reader.error = error; });

  reader.seekTo = async time => {
    await reader.prepared;
    controller.signal.throwIfAborted();
    if (reader.error) throw reader.error;
    if (still) return;
    const target = Math.max(0, Math.min(time, Math.max(0, media.duration - 0.00001)));
    if (Math.abs(media.currentTime - target) > 0.000001) media.currentTime = target;
    await waitForExportMedia(media, () => media.readyState >= 2 && !media.seeking, controller.signal, segment.asset.name, pauseWhenHidden);
  };

  reader.play = () => {
    if (still || !reader.ready || reader.started) return;
    reader.started = true;
    media.play().catch(() => {
      if (!reader.disposed) reader.error = new Error('No se pudo reproducir «' + segment.asset.name + '» durante el renderizado.');
    });
  };
  reader.dispose = () => {
    reader.disposed = true;
    signal.removeEventListener('abort', abort);
    controller.abort();
    route?.dispose();
    if (!still) media.pause();
    media.removeAttribute('src');
    if (!still) media.load();
    if (processedUrl) URL.revokeObjectURL(processedUrl);
  };
  return reader;
}

function exportSequence(segments, mix, signal, pauseWhenHidden = false) {
  let index = 0;
  const readers = new Map();
  function readerAt(position) {
    const segment = segments[position];
    if (!segment) return null;
    if (!readers.has(position)) readers.set(position, createExportReader(segment, mix, signal, pauseWhenHidden));
    return readers.get(position);
  }
  function advance(time) {
    while (index < segments.length && time >= segments[index].end) {
      readers.get(index)?.dispose();
      readers.delete(index++);
    }
  }
  return {
    async prepare() {
      const first = readerAt(0);
      readerAt(1);
      if (!first) return null;
      await first.prepared;
      if (first.error) throw first.error;
      return first.media;
    },
    async atFrame(time) {
      advance(time);
      const segment = segments[index];
      if (!segment || time < segment.start) return null;
      const reader = readerAt(index);
      readerAt(index + 1);
      await reader.seekTo?.(visualSourceTime(segment.clip, time));
      return { media: reader.media, clip: segment.clip, asset: segment.asset };
    },
    at(time, startPlayback) {
      advance(time);
      const segment = segments[index];
      if (!segment) return null;
      const reader = readerAt(index);
      readerAt(index + 1);
      if (time < segment.start) return null;
      if (reader.error) throw reader.error;
      if (reader.media?.error) throw new Error('Error al leer «' + segment.asset.name + '» durante el renderizado.');
      if (!reader.ready && time - segment.start > 0.12) {
        throw new Error('«' + segment.asset.name + '» no estuvo listo a tiempo para el corte.');
      }
      if (startPlayback) {
        if (segment.clip.ramp && reader.ready) {
          const rate = clipPlaybackRate(segment.clip, time);
          if (reader.media.playbackRate !== rate) reader.media.playbackRate = rate;
          const position = clipSourceTime(segment.clip, time) - (segment.analysis?.origin ?? 0);
          if (!reader.media.seeking && Math.abs(reader.media.currentTime - position) > (mix ? 0.2 : 0.1)) {
            reader.media.currentTime = Math.max(0, position);
          }
        }
        reader.updateGain?.(time);
        reader.play();
      }
      return reader.ready ? { media: reader.media, clip: segment.clip, asset: segment.asset } : null;
    },
    dispose() {
      for (const reader of readers.values()) reader.dispose();
      readers.clear();
    },
  };
}

async function prepareExportAudio(plan, signal, report) {
  const segments = plan.audio.flat();
  const ducking = await prepareDucking(segments.map(segment => segment.clip), signal, report);
  for (const segment of segments) {
    segment.ducking = ducking.get(segment.clip.id);
    if (!segment.analyze) continue;
    report('Preparando audio de «' + segment.asset.name + '»…');
    segment.analysis = await analyzeClipAudio(segment.clip, segment.asset, segment, signal);
  }
}
