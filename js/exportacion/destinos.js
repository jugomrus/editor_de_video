'use strict';

const whatsAppLimit = 16000000;

function destinationSettings(extension = $('exportFormat').value) {
  const original = readExportSettings();
  const source = exportReferenceAsset();
  const settings = exportProfile($('exportDestination').value, original, source, extension);
  if (!state.clips.some(clip => clip.blurZone)) return settings;
  const project = exportDimensions(source, original);
  const target = exportDimensions(source, settings);
  const aspectDelta = Math.abs(project.width / project.height - target.width / target.height);
  if (aspectDelta < 0.002 && settings.fit === original.fit) return settings;
  return { ...settings, privacyLayout: { ...project, fit: original.fit } };
}

function exportProfile(destination, settings, source, extension) {
  if (destination === 'reels') return { ...settings, orientation: 'portrait', resolution: '1080', fit: 'cover', frameRate: settings.automaticFrameRate ? automaticFrameRate(60) : Math.min(60, settings.frameRate) };
  if (destination === 'youtube') return { ...settings, orientation: 'landscape', resolution: '1080', fit: 'contain' };
  if (destination === 'quality') {
    if (settings.resolution === 'custom') return { ...settings, quality: true };
    const reference = hasVideoDimensions(source) ? source : { videoWidth: 1920, videoHeight: 1080 };
    const target = exportDimensions(reference, { orientation: settings.orientation, resolution: '2160' });
    const shortSide = Math.min(reference.videoWidth, reference.videoHeight);
    const factor = Math.min(1, shortSide / Math.min(target.width, target.height));
    const width = evenExportSize(target.width * factor), height = evenExportSize(target.height * factor);
    return { ...settings, resolution: 'custom', width, height, quality: true };
  }
  if (destination !== 'whatsapp') return settings;
  if (extension !== 'mp4') throw new Error('El destino WhatsApp necesita la opción de exportación MP4.');
  const seconds = duration();
  const audioBitrate = 64000;
  const videoBitrate = Math.min(4500000, Math.floor(whatsAppLimit * 8 * 0.82 / seconds) - audioBitrate);
  if (videoBitrate < 95000) throw new Error('El montaje es demasiado largo para 16 MB. Recórtalo o expórtalo en varios vídeos.');
  const orientation = settings.orientation === 'original' && source?.videoHeight > source?.videoWidth ? 'portrait' : settings.orientation;
  return { ...settings, orientation, resolution: videoBitrate >= 1100000 ? '720' : '480', frameRate: settings.automaticFrameRate ? automaticFrameRate(30) : Math.min(settings.frameRate, 30),
    videoBitrate, audioBitrate, sizeLimit: whatsAppLimit };
}

function compatibleWhatsAppRecorder(audio) {
  if (typeof MediaRecorder !== 'function' || typeof HTMLCanvasElement.prototype.captureStream !== 'function') return '';
  const codecs = ['avc1.640028', 'avc1.420028', 'avc1'];
  return codecs.map(codec => 'video/mp4;codecs=' + codec + (audio ? ',mp4a.40.2' : ''))
    .find(type => MediaRecorder.isTypeSupported(type)) ?? '';
}

function renderBitrates(width, height, settings = {}) {
  return {
    videoBitrate: settings.videoBitrate ?? Math.round(Math.max(2500000, width * height * (settings.quality ? 8 : 3.3))),
    audioBitrate: settings.audioBitrate ?? (settings.quality ? 224000 : 160000),
  };
}

async function whatsAppCodecMessage(withAudio, dimensions, settings) {
  const canRecordVideo = compatibleWhatsAppRecorder(false);
  const canEncodeVideo = canRecordVideo || await canUseWebCodecs(dimensions.width, dimensions.height, settings.frameRate, 'mp4', false, settings);
  let cause = 'Este navegador no puede codificar H.264 para este tamaño y frecuencia.';
  if (canEncodeVideo && withAudio) {
    cause = 'Este navegador no ofrece codificación AAC compatible con la mezcla de audio del editor. WhatsApp necesita MP4 con H.264 y AAC para este montaje.';
  }
  return cause + ' Prueba Chrome o Edge en Windows. Si sigues en este equipo, usa «Ajustes del proyecto» y «WebM» para conservar el sonido y convierte el archivo a MP4 H.264/AAC.';
}

function exportEstimate(clock = () => performance.now()) {
  const samples = [];
  let previousFraction = 0;
  let lastUpdate = -Infinity;
  let smoothedRate = 0;
  let message = '';

  return fraction => {
    if (!Number.isFinite(fraction)) return message;
    const now = clock();
    if (fraction < previousFraction || fraction >= 1) {
      samples.length = 0;
      lastUpdate = -Infinity;
      smoothedRate = 0;
      message = '';
    }
    previousFraction = fraction;
    if (fraction >= 1) return message;

    if (!samples.length || now - samples.at(-1).time >= 1000) samples.push({ time: now, fraction });
    while (samples.length > 1 && now - samples[0].time > 16000) samples.shift();
    const first = samples[0];
    const elapsed = (now - first.time) / 1000;
    const progress = fraction - first.fraction;
    if (elapsed < 12 || samples.length < 6 || progress <= 0 || now - lastUpdate < 4000) return message;

    const rate = progress / elapsed;
    smoothedRate = smoothedRate ? 0.8 * smoothedRate + 0.2 * rate : rate;
    lastUpdate = now;
    const secondsLeft = (1 - fraction) / smoothedRate;
    const rounding = secondsLeft >= 60 ? 10 : 5;
    const remaining = Math.max(1, Math.round(secondsLeft / rounding) * rounding);
    const minutes = Math.floor(remaining / 60), seconds = remaining % 60;
    message = ' · Quedan aprox. ' + (minutes ? minutes + ' min ' : '') + seconds + ' s';
    return message;
  };
}

function subtitleExportTime(seconds) {
  const ms = Math.round(seconds * 1000);
  const pad = value => String(value).padStart(2, '0');
  return pad(Math.floor(ms / 3600000)) + ':' + pad(Math.floor(ms / 60000) % 60) + ':' +
    pad(Math.floor(ms / 1000) % 60) + ',' + String(ms % 1000).padStart(3, '0');
}

function timelineSrt() {
  const cues = state.clips.flatMap(clip => {
    if (!clip.subtitles) return [];
    return clip.subtitles.cues.flatMap(cue => {
      const start = Math.max(clip.start, clipTimelineTime(clip, cue.start));
      const end = Math.min(endOf(clip), clipTimelineTime(clip, cue.end));
      return Math.round(end * 1000) > Math.round(start * 1000) ? [{ start, end, text: cue.text }] : [];
    });
  }).sort((a, b) => a.start - b.start || a.end - b.end);
  return cues.map((cue, index) => (index + 1) + '\n' + subtitleExportTime(cue.start) + ' --> ' + subtitleExportTime(cue.end) +
    '\n' + cue.text.replace(/\n\s*\n+/g, '\n')).join('\n\n') + (cues.length ? '\n' : '');
}

$('exportSrt').onclick = () => {
  const data = timelineSrt();
  if (!data) { exportStatus.textContent = 'No hay subtítulos en la línea de tiempo.'; return; }
  downloadLocalFile(new Blob([data], { type: 'application/x-subrip;charset=utf-8' }),
    ($('projectName').value.trim() || 'Montaje') + '.srt');
};
$('exportThumbnail').onclick = () => {
  try {
    const settings = $('exportFormat').value === 'mp3' ? readExportSettings() : destinationSettings();
    capturePreviewPng(settings);
  } catch (error) { exportStatus.textContent = error.message; }
};
$('exportDestination').onchange = () => {
  if (['reels', 'youtube', 'whatsapp'].includes($('exportDestination').value) &&
      [...$('exportFormat').options].some(option => option.value === 'mp4')) $('exportFormat').value = 'mp4';
  updateExportSummary();
  drawCurrentExportSample();
};
