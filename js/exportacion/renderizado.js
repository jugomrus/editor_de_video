'use strict';

const exportDialog = $('exportDialog');
const exportCanvas = $('exportCanvas');
const exportProgress = $('exportProgress');
const exportStatus = $('exportStatus');
const exportDownload = $('downloadExport');
let exportController, exportUrl;

// H.264 con AAC es lo más compatible; con Opus sigue siendo H.264. El MP4 genérico va el último
// porque algunos navegadores lo resuelven con VP9, que muchos reproductores y editores no abren.
const mp4Candidates = level => ['mp4a.40.2', 'opus'].map(audio => 'video/mp4;codecs=' + level + ',' + audio)
  .concat(['video/mp4;codecs=avc1.420028,mp4a.40.2', 'video/mp4;codecs=avc1,opus', 'video/mp4']);

function exportFormats() {
  const canExportVideo = typeof MediaRecorder === 'function' && typeof exportCanvas.captureStream === 'function';
  const formats = [
    { label: 'MP4', extension: 'mp4', candidates: mp4Candidates('avc1.640028') },
    { label: 'WebM', extension: 'webm', candidates: ['video/webm;codecs=vp8,opus', 'video/webm'] },
  ].map(format => ({ ...format, type: format.candidates.find(type => canExportVideo && MediaRecorder.isTypeSupported(type)) }))
    .filter(format => format.type || hasFrameEncoder());
  if (window.androidRenderExport) formats.push({ label: 'MP4 experimental', extension: 'android-mp4' });
  if (canExportMp3()) formats.push({ label: 'MP3 · Solo audio', extension: 'mp3' });
  return formats;
}

function appendExportSegment(segments, segment) {
  const last = segments.at(-1);
  if (last && !last.envelope && !segment.envelope && !last.analyze && !segment.analyze &&
      last.clip.gainDb === segment.clip.gainDb && last.clip.asset === segment.clip.asset && last.gain === segment.gain &&
      clipRate(last.clip) === clipRate(segment.clip) && Math.abs(last.end - segment.start) <= epsilon &&
      Math.abs(last.offset + (last.end - last.start) * clipRate(last.clip) - segment.offset) <= epsilon) {
    last.end = segment.end;
  } else segments.push(segment);
}

// Cada lector sigue un tramo continuo. Los tramos superpuestos necesitan lectores separados.
function exportLanes(segments) {
  const lanes = [];
  for (const segment of segments.sort((a, b) => a.start - b.start)) {
    const lane = lanes.find(items => items.at(-1).end <= segment.start + epsilon);
    if (lane) lane.push(segment);
    else lanes.push([segment]);
  }
  return lanes;
}

function buildExportPlan(audioOnly = false) {
  const visualTracks = new Map(), audioTracks = new Map();
  for (const clip of state.clips) {
    const track = state.tracks[clip.track];
    const audio = track.kind === 'audio';
    if (audioOnly && !audio) continue;
    const gain = clipVolume(clip);
    const keys = clip.volumeKeys;
    const hasSound = keys?.length ? keys.some(key => key.volume > 0) : gain > 0;
    if (audio && (track.muted || !hasSound)) continue;
    const asset = assetOf(clip.asset);
    if (!isGeneratedClip(clip) && !asset?.url) throw new Error('Vuelve a vincular el archivo «' + (asset?.name ?? clip.asset) + '» para renderizar.');
    const groups = audio ? audioTracks : visualTracks;
    if (!groups.has(clip.track)) groups.set(clip.track, []);
    const range = effectClipRange(clip);
    const envelope = audio && Boolean(keys?.length || clip.fadeIn || clip.fadeOut || hasClipCrossfade(clip));
    const analyze = audio && Boolean(clip.normalizePeak || clip.noiseReduction?.strength);
    groups.get(clip.track).push({ clip, ...range, asset, gain, envelope, analyze });
  }
  const visual = [...visualTracks.values()].flatMap(exportLanes);
  const audio = [...audioTracks.values()].flatMap(segments => {
    const merged = [];
    for (const segment of segments.sort((a, b) => a.start - b.start)) appendExportSegment(merged, segment);
    return exportLanes(merged);
  });
  return { visual, reference: audioOnly ? null : exportReferenceAsset(), audio, length: duration() };
}

function recordExport(recorder, signal) {
  const chunks = [];
  return new Promise((resolve, reject) => {
    function abort() {
      if (recorder.state !== 'inactive') recorder.stop();
      reject(signal.reason);
    }
    signal.addEventListener('abort', abort, { once: true });
    recorder.addEventListener('dataavailable', event => { if (event.data.size) chunks.push(event.data); });
    recorder.addEventListener('stop', () => {
      signal.removeEventListener('abort', abort);
      const blob = new Blob(chunks, { type: recorder.mimeType || chunks[0]?.type });
      if (blob.size) resolve(blob);
      else reject(new Error('El navegador no generó un archivo de vídeo.'));
    }, { once: true });
    recorder.addEventListener('error', event => {
      signal.removeEventListener('abort', abort);
      reject(event.error || new Error('El navegador no pudo codificar el vídeo.'));
    }, { once: true });
    try {
      if (signal.aborted) abort();
      else recorder.start(1000);
    } catch (error) {
      signal.removeEventListener('abort', abort);
      reject(error);
    }
  });
}

function animateExport(length, signal, clock, renderFrame, start = clock()) {
  return new Promise((resolve, reject) => {
    let animation;
    function finish(error) {
      cancelAnimationFrame(animation);
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve();
    }
    function abort() { finish(signal.reason); }
    function draw() {
      const time = clock() - start;
      try {
        if (signal.aborted) { abort(); return; }
        if (time >= length) { finish(); return; }
        if (time >= 0) renderFrame(time);
        animation = requestAnimationFrame(draw);
      } catch (error) { finish(error); }
    }
    signal.addEventListener('abort', abort, { once: true });
    draw();
  });
}

async function renderExport(plan, format, canvas, controller, onProgress, settings = {}) {
  const { signal } = controller;
  const AudioEngine = window.AudioContext || window.webkitAudioContext;
  let context, stream, recorder, recorded;
  const sequences = [];
  try {
    if (plan.audio.length) {
      if (!AudioEngine) throw new Error('Este navegador no permite mezclar el audio para la exportación.');
      context = new AudioEngine();
      await context.resume();
    }
    if (signal.aborted) throw signal.reason;
    const mix = context ? { context, destination: context.createMediaStreamDestination() } : null;
    const visual = plan.visual.map(segments => exportSequence(segments, null, signal));
    sequences.push(...visual);
    const audio = plan.audio.map(segments => exportSequence(segments, mix, signal));
    sequences.push(...audio);

    const prepared = await Promise.all(sequences.map(sequence => sequence.prepare()));
    if (signal.aborted) throw signal.reason;
    const referenceIndex = plan.visual.findIndex(segments => segments[0]?.asset === plan.reference);
    const media = prepared[referenceIndex];
    const reference = hasVideoDimensions(plan.reference) ? plan.reference :
      media?.naturalWidth ? { videoWidth: media.naturalWidth, videoHeight: media.naturalHeight } : media;
    sizeExportCanvas(canvas, reference, settings);
    const graphics = canvas.getContext('2d', { alpha: false });
    if (!graphics) throw new Error('No se pudo preparar la imagen para la exportación.');
    drawExportFrame(graphics, canvas, visual.map(sequence => sequence.at(0, false)), settings.fit, 0, settings.frameRate);
    stream = canvas.captureStream(settings.frameRate);
    if (mix) for (const track of mix.destination.stream.getAudioTracks()) stream.addTrack(track);
    const pixels = canvas.width * canvas.height;
    const largeMp4 = format.extension === 'mp4' && Math.max(canvas.width, canvas.height) > 1920;
    const mimeType = (largeMp4 ? mp4Candidates('avc1.640033') : [format.type]).find(type => MediaRecorder.isTypeSupported(type)) ?? format.type;
    recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: Math.round(Math.max(2500000, pixels * 3.3)) });
    recorded = recordExport(recorder, signal);
    const clock = context ? () => context.currentTime : () => performance.now() / 1000;
    const rendering = animateExport(plan.length, signal, clock, time => {
      drawExportFrame(graphics, canvas, visual.map(sequence => sequence.at(time, true)), settings.fit, time, settings.frameRate);
      for (const sequence of audio) sequence.at(time, true);
      onProgress(time);
    }).then(() => {
      for (const sequence of sequences) sequence.dispose();
      if (recorder.state !== 'inactive') recorder.stop();
    });
    const [blob] = await Promise.all([recorded, rendering]);
    return blob;
  } catch (error) {
    controller.abort(error);
    throw error;
  } finally {
    for (const sequence of sequences) sequence.dispose();
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    for (const track of stream?.getTracks() ?? []) track.stop();
    if (context && context.state !== 'closed') await context.close().catch(() => {});
  }
}

function clearExportDownload() {
  if (exportUrl) URL.revokeObjectURL(exportUrl);
  exportUrl = null;
  exportDownload.hidden = $('shareNativeExport').hidden = true;
  exportDownload.removeAttribute('href');
}

function showExportDimensions(canvas) {
  const label = 'Salida · ' + exportSizeLabel(canvas.width, canvas.height);
  if ($('exportDimensions').textContent !== label) $('exportDimensions').textContent = label;
}

let exportSampleController;
function cancelExportSample() {
  exportSampleController?.abort();
  exportSampleController = undefined;
}

async function drawCurrentExportSample() {
  cancelExportSample();
  if (!exportDialog.open || exportController || $('exportFormat').value === 'mp3') return;
  const controller = new AbortController();
  exportSampleController = controller;
  const { signal } = controller;
  const sequences = [];
  try {
    const settings = readExportSettings();
    const plan = buildExportPlan();
    const size = exportDimensions(plan.reference, settings);
    const factor = Math.min(1, 720 / Math.max(size.width, size.height));
    const lastFrame = Math.max(0, (Math.ceil(plan.length * settings.frameRate - epsilon) - 1) / settings.frameRate);
    const time = Math.min(lastFrame, state.time);
    for (const lane of plan.visual) sequences.push(exportSequence(lane, null, signal));
    const layers = await Promise.all(sequences.map(reader => reader.atFrame(time)));
    signal.throwIfAborted();
    exportCanvas.width = Math.max(1, Math.round(size.width * factor));
    exportCanvas.height = Math.max(1, Math.round(size.height * factor));
    drawExportFrame(exportCanvas.getContext('2d'), exportCanvas, layers, settings.fit, time, settings.frameRate);
    exportCanvas.hidden = false;
  } catch (error) {
    if (!signal.aborted) exportStatus.textContent = error.message;
  } finally {
    for (const reader of sequences) reader.dispose();
    if (exportSampleController === controller) exportSampleController = undefined;
  }
}

$('sampleExport').onclick = drawCurrentExportSample;
exportDialog.addEventListener('close', cancelExportSample);

function updateExportSummary() {
  cancelExportSample();
  clearExportDownload();
  exportProgress.hidden = true;
  exportCanvas.hidden = true;
  exportStatus.textContent = 'Duración del montaje · ' + clockText(duration()) + '.';
  const audioOnly = $('exportFormat').value === 'mp3';
  $('exportVisibilityHint').textContent = $('exportFormat').value === 'android-mp4'
    ? 'Modo experimental. Android puede suspender el renderizador al bloquear la pantalla.'
    : 'El montaje se renderiza en tiempo real. Mantén esta pestaña visible hasta terminar.';
  $('editExportFrame').hidden = audioOnly;
  $('sampleExport').hidden = audioOnly;
  if (audioOnly) {
    if (offlineExportAudioContext()) $('exportVisibilityHint').textContent = 'Si cambias de pestaña, la exportación se pausa y continúa al volver.';
    $('exportDimensions').textContent = 'Solo audio · Estéreo · 44,1 kHz · ' + mp3Bitrate + ' kbps';
    $('startExport').disabled = false;
    return;
  }
  try {
    const settings = readExportSettings();
    const dimensions = exportDimensions(exportReferenceAsset(), settings);
    showExportDimensions(dimensions);
    const extension = $('exportFormat').value;
    $('startExport').disabled = false;
    if (extension !== 'android-mp4') {
      const format = exportFormats().find(item => item.extension === extension);
      const summarize = async () => {
        let withAudio = true;
        try { withAudio = Boolean(buildExportPlan(true).audio.length); } catch { /* Se informa al exportar. */ }
        const config = await canUseWebCodecs(dimensions.width, dimensions.height, settings.frameRate, extension, withAudio);
        if (!exportDialog.open || exportController || $('exportFormat').value !== extension) return;
        $('exportVisibilityHint').textContent = config ? 'Si cambias de pestaña, la exportación se pausa y continúa al volver.' :
          format?.type ? 'Modo en tiempo real. Mantén la pestaña visible hasta terminar.' : 'No hay un codificador disponible para este formato y tamaño.';
        $('startExport').disabled = !config && !format?.type;
      };
      summarize();
    }
  } catch (error) {
    $('exportDimensions').textContent = error.message;
    $('startExport').disabled = true;
  }
}

function openExportDialog() {
  $('previewSettings').open = false;
  if (busy) { notice('Espera a que termine la importación de archivos.'); return; }
  if (!state.clips.length) { notice('Añade al menos un clip a la línea de tiempo para renderizar.'); return; }
  const formats = exportFormats();
  if (!formats.length) { notice('Este navegador no ofrece un formato compatible para exportar el montaje.'); return; }
  cancelClipDrag();
  endCompositionGesture();
  pause();
  syncPreview();
  clearExportDownload();
  $('exportFormat').replaceChildren(...formats.map(format => new Option(format.label, format.extension)));
  exportDialog.showModal();
  updateExportSummary();
  drawCurrentExportSample();
}

function watchExportVisibility(controller, statusElement = exportStatus) {
  const { signal } = controller;
  const paused = 'Pausado. Vuelve a esta pestaña para continuar.';
  let lock, requesting = false, disposed = false, realtime = false, status;

  async function keepScreenOn() {
    if (disposed || signal.aborted || document.hidden || !navigator.wakeLock || requesting || (lock && !lock.released)) return;
    requesting = true;
    try {
      const acquired = await navigator.wakeLock.request('screen');
      if (disposed || signal.aborted || document.hidden) await acquired.release();
      else lock = acquired;
    } catch { /* La exportación sigue si el navegador no concede el bloqueo. */ }
    finally { requesting = false; }
  }

  function onVisibility() {
    if (signal.aborted) return;
    if (document.hidden && realtime) {
      controller.abort(new Error('La fase en tiempo real se interrumpió al ocultar la pestaña. Puedes iniciar la exportación de nuevo.'));
    } else if (document.hidden && statusElement.textContent !== paused) {
      status = statusElement.textContent;
      statusElement.textContent = paused;
    } else if (!document.hidden) {
      if (statusElement.textContent === paused) statusElement.textContent = status ?? 'Preparando los clips…';
      void keepScreenOn();
    }
  }
  document.addEventListener('visibilitychange', onVisibility);
  onVisibility();
  return {
    setRealtime(value) { realtime = value; onVisibility(); },
    wait(waitSignal = signal) {
      waitSignal.throwIfAborted();
      if (!document.hidden) return;
      onVisibility();
      waitSignal.throwIfAborted();
      return new Promise((resolve, reject) => {
        function settle() {
          if (!waitSignal.aborted && document.hidden) return;
          document.removeEventListener('visibilitychange', settle);
          waitSignal.removeEventListener('abort', settle);
          if (waitSignal.aborted) reject(waitSignal.reason);
          else resolve();
        }
        document.addEventListener('visibilitychange', settle);
        waitSignal.addEventListener('abort', settle, { once: true });
        settle();
      });
    },
    dispose() {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      if (lock && !lock.released) void lock.release().catch(() => {});
    },
  };
}

async function startExport() {
  if (exportController) return;
  cancelExportSample();
  const format = exportFormats().find(item => item.extension === $('exportFormat').value);
  if (!format) { exportStatus.textContent = 'El formato seleccionado no está disponible.'; return; }
  const audioOnly = format.extension === 'mp3';
  const nativeMp4 = format.extension === 'android-mp4';
  let plan, settings;
  try {
    if (!audioOnly) settings = readExportSettings();
    plan = buildExportPlan(audioOnly);
    if (audioOnly && !plan.audio.length) throw new Error('Añade o activa algún clip de audio para exportar a MP3.');
  } catch (error) { exportStatus.textContent = error.message; return; }
  clearExportDownload();
  const controller = new AbortController();
  exportController = controller;
  setExportOptionsDisabled(true);
  $('closeExport').textContent = 'Cancelar renderizado';
  exportCanvas.hidden = audioOnly;
  exportProgress.hidden = false;
  exportProgress.value = 0;
  exportStatus.textContent = 'Preparando los clips…';
  let frameConfig;
  const visibility = nativeMp4 ? null : watchExportVisibility(controller);
  try {
    window.setAndroidExportScreenOn?.(true);
    if (!audioOnly && !nativeMp4) {
      const { width, height } = exportDimensions(plan.reference, settings);
      frameConfig = await canUseWebCodecs(width, height, settings.frameRate, format.extension, Boolean(plan.audio.length));
      if (!frameConfig && !format.type) throw new Error('No hay un codificador disponible para el formato seleccionado.');
    }
    const onProgress = (time, realtimeAudio = false) => {
      if (!audioOnly) showExportDimensions(exportCanvas);
      exportProgress.value = time / plan.length;
      const message = (realtimeAudio ? 'Generando MP3 en tiempo real · Mantén la pestaña visible' :
        audioOnly ? 'Generando MP3' : 'Renderizando') + ' · ' + Math.floor(time / plan.length * 100) + ' %';
      if (exportStatus.textContent !== message) exportStatus.textContent = message;
    };
    for (const segment of nativeMp4 ? [] : plan.audio.flat()) {
      if (!segment.analyze) continue;
      await visibility.wait();
      exportStatus.textContent = 'Preparando audio de «' + segment.asset.name + '»…';
      segment.analysis = await analyzeClipAudio(segment.clip, segment.asset, segment, controller.signal);
    }
    controller.signal.throwIfAborted();
    const name = $('projectName').value.trim().replace(/[<>:"/\\|?*]/g, '-') || 'Montaje';
    if (nativeMp4) {
      await window.androidRenderExport(plan, exportCanvas, controller, onProgress, settings, name);
      exportStatus.textContent = 'MP4 guardado en Descargas / Editor de vídeo.';
      $('shareNativeExport').hidden = false;
      exportProgress.value = 1;
      return;
    }
    let blob, extension, recordedType = '';
    await visibility.wait();
    if (audioOnly) {
      blob = await renderMp3(plan, controller, onProgress, visibility);
      extension = 'mp3';
    } else if (frameConfig) {
      extension = format.extension;
      if (frameConfig.audio) exportStatus.textContent = 'Preparando la mezcla de audio…';
      blob = await renderExportFrames(plan, format, exportCanvas, controller, step => {
        if (step.audio) {
          exportProgress.value = step.time / plan.length * 0.5;
          exportStatus.textContent = (step.realtime ? 'Mezclando audio en tiempo real · Mantén la pestaña visible · ' :
            'Mezclando audio · ') + Math.floor(step.time / plan.length * 100) + ' %';
        } else {
          showExportDimensions(exportCanvas);
          const start = plan.audio.length ? 0.5 : 0;
          exportProgress.value = start + step.frame / step.total * (1 - start);
          exportStatus.textContent = 'Fotograma ' + step.frame + ' de ' + step.total;
        }
      }, settings, frameConfig, visibility);
    } else {
      visibility.setRealtime(true);
      const recording = await renderExport(plan, format, exportCanvas, controller, onProgress, settings);
      visibility.setRealtime(false);
      recordedType = recording.type;
      extension = /^video\/mp4/i.test(recording.type) ? 'mp4' : /^video\/webm/i.test(recording.type) ? 'webm' : format.extension;
      exportStatus.textContent = 'Preparando el índice de reproducción…';
      blob = await (extension === 'mp4' ? finalizeMp4 : finalizeWebm)(recording, controller.signal);
    }
    controller.signal.throwIfAborted();

    exportUrl = URL.createObjectURL(blob);
    exportDownload.href = exportUrl;
    exportDownload.download = name + '.' + extension;
    exportDownload.textContent = 'Descargar ' + extension.toUpperCase();
    exportDownload.hidden = false;
    exportProgress.value = 1;
    const lacksH264 = extension === 'mp4' && !audioOnly && /codecs=/i.test(recordedType) && !/avc[13]|h264/i.test(recordedType);
    const blurMissing = !audioOnly && !('filter' in exportCanvas.getContext('2d')) &&
      state.clips.some(clip => clip.transform?.blur || clip.cameraKeys?.some(key => key.blur) ||
        clip.animIn?.type === 'blurIn' || clip.animOut?.type === 'blurIn');
    exportStatus.textContent = audioOnly ? 'MP3 listo para descargar.' : 'Vídeo listo para descargar.' +
      (blurMissing ? ' Este navegador ha exportado sin desenfoque.' : '') +
      (lacksH264 ? ' Aviso: este navegador no ha grabado H.264, así que algunos reproductores no abrirán el MP4. Prueba con WebM u otro navegador.' : '');
    exportDownload.focus();
  } catch (error) {
    exportProgress.hidden = true;
    exportStatus.textContent = error.name === 'AbortError' ? 'Renderizado cancelado.' : 'No se completó el renderizado. ' + exportErrorMessage(error);
  } finally {
    window.setAndroidExportScreenOn?.(false);
    visibility?.dispose();
    exportController = null;
    setExportOptionsDisabled(false);
    $('closeExport').textContent = 'Cerrar';
  }
}

function closeExport() {
  if (exportController) exportController.abort();
  else {
    clearExportDownload();
    exportDialog.close();
  }
}
$('exportVideo').onclick = openExportDialog;
$('startExport').onclick = startExport;
$('closeExport').onclick = closeExport;
$('exportFormat').addEventListener('change', updateExportSummary);
$('editExportFrame').onclick = () => {
  closeExport();
  $('previewSettings').open = true;
  $('exportOrientation').focus();
};
exportDialog.addEventListener('cancel', event => { event.preventDefault(); closeExport(); });
