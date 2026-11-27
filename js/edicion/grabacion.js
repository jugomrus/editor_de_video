'use strict';

const captureLabels = { voice: 'Voz en off', camera: 'Cámara', screen: 'Pantalla' };

function localRecordingTimestamp(date = new Date()) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds()]
    .map(value => String(value).padStart(2, '0')).join('-');
}

function recordingMimeType(video, audio) {
  const options = video
    ? audio ? ['video/webm;codecs=vp8,opus', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/webm', 'video/mp4']
      : ['video/webm;codecs=vp8', 'video/mp4;codecs=avc1', 'video/webm', 'video/mp4']
    : ['audio/webm;codecs=opus', 'audio/mp4;codecs=mp4a.40.2', 'audio/webm', 'audio/mp4'];
  return options.find(type => MediaRecorder.isTypeSupported(type));
}

function openRecordingDialog() {
  if (busy) return;
  pause();
  syncPreview();
  const dialog = makeEditorDialog('Grabar en el montaje');
  dialog.classList.add('recordingDialog');
  const form = dialog.querySelector('form');
  const source = element('select');
  source.setAttribute('aria-label', 'Fuente de grabación');
  const devices = navigator.mediaDevices;
  for (const [key, label] of Object.entries(captureLabels)) {
    const option = new Option(label, key);
    option.disabled = !devices?.[key === 'screen' ? 'getDisplayMedia' : 'getUserMedia'];
    source.add(option);
  }
  source.value = [...source.options].find(option => !option.disabled)?.value ?? '';
  const label = element('label', 'exportFormat', 'Fuente de grabación');
  label.append(source);
  const audio = element('input');
  Object.assign(audio, { type: 'checkbox', checked: true });
  const audioLabel = element('label', 'actions');
  const audioText = element('span');
  audioLabel.append(audio, audioText);
  const follow = element('input');
  follow.type = 'checkbox';
  const followLabel = element('label', 'actions', 'Reproducir el montaje durante la grabación');
  followLabel.prepend(follow);
  const cursor = state.time;
  const preview = element('video', 'recordingPreview');
  Object.assign(preview, { muted: true, autoplay: true, playsInline: true, hidden: true });
  preview.setAttribute('aria-label', 'Vista de la cámara o pantalla');
  const status = element('p', 'hint');
  status.setAttribute('role', 'status');
  const timerLabel = element('p', 'hint');
  let stream, recorder, controller, timer, following = false, requesting = false;
  let capturedFile;
  const supported = Boolean(source.value && typeof MediaRecorder === 'function');
  status.textContent = supported ? 'La grabación se añadirá en ' + previewClockText(cursor) + ' en una pista propia.' :
    'Este navegador o contexto no permite grabar. Abre el editor en Chrome o Edge y comprueba los permisos del dispositivo.';
  const actions = element('div', 'actions');
  const start = effectAction('Iniciar grabación', startRecording);
  const stop = effectAction('Detener grabación', () => { if (recorder?.state === 'recording') recorder.stop(); });
  const download = effectAction('Descargar grabación', () => { if (capturedFile) downloadLocalFile(capturedFile, capturedFile.name); });
  const insert = effectAction('Añadir al montaje', async () => {
    if (!capturedFile) return;
    insert.disabled = true;
    const file = capturedFile;
    await importFiles([file]);
    const asset = state.assets.find(item => mediaIdentity(item) === mediaIdentity(file));
    if (!asset?.url) { status.textContent = 'No se pudo leer la grabación. Puedes descargarla.'; insert.disabled = false; return; }
    if (cursor + assetLength(asset) > maxTimeline) { status.textContent = 'La grabación no cabe en la línea de tiempo.'; insert.disabled = false; return; }
    if (asset.kind === 'audio') insertClip(asset.id, -1, cursor, { standaloneAudio: true });
    else placeInPreview([asset], cursor);
    dialog.close();
  });
  const close = effectAction('Cerrar', () => dialog.close());
  actions.append(start, stop, insert, download, close);
  form.append(label, audioLabel, followLabel, preview, status, timerLabel, actions);
  form.onsubmit = event => event.preventDefault();
  function controls() {
    const running = requesting || Boolean(recorder);
    start.disabled = running || !supported;
    start.hidden = Boolean(capturedFile);
    stop.hidden = !running;
    stop.disabled = !recorder || recorder.state !== 'recording';
    insert.hidden = download.hidden = !capturedFile;
    source.disabled = audio.disabled = follow.disabled = running || Boolean(capturedFile);
    audioLabel.hidden = source.value === 'voice';
    audioText.textContent = source.value === 'screen' ? 'Solicitar audio de la pantalla o pestaña' : 'Incluir micrófono';
    followLabel.hidden = !duration() || source.value !== 'voice' || cursor >= duration();
    close.textContent = running ? 'Descartar grabación' : 'Cerrar';
  }
  source.onchange = controls;
  function release() {
    clearInterval(timer);
    stream?.getTracks().forEach(track => track.stop());
    stream = null;
    recorder = null;
    preview.srcObject = null;
    preview.hidden = true;
    if (following) { pause(); syncPreview(); following = false; }
  }
  async function startRecording() {
    if (requesting || recorder || !supported) return;
    requesting = true;
    controls();
    status.textContent = 'Esperando permiso del navegador…';
    const kind = source.value;
    try {
      const media = kind === 'screen' ? await devices.getDisplayMedia({ video: true, audio: audio.checked }) :
        await devices.getUserMedia({ video: kind === 'camera', audio: kind === 'voice' || audio.checked });
      if (!dialog.open) { media.getTracks().forEach(track => track.stop()); return; }
      stream = media;
      const hasVideo = Boolean(media.getVideoTracks().length), hasAudio = Boolean(media.getAudioTracks().length);
      const mimeType = recordingMimeType(hasVideo, hasAudio);
      if (!mimeType) throw new Error('El navegador no ofrece un formato para estas pistas.');
      if (hasVideo) { preview.srcObject = media; preview.hidden = false; }
      controller = new AbortController();
      recorder = new MediaRecorder(media, { mimeType });
      for (const track of media.getTracks()) {
        track.addEventListener('ended', () => { if (recorder?.state === 'recording') recorder.stop(); }, { once: true });
      }
      const result = recordExport(recorder, controller.signal);
      requesting = false;
      controls();
      status.textContent = 'Grabando. ' + (hasAudio ? 'Audio activo.' : 'Sin audio.');
      const started = performance.now();
      timer = setInterval(() => { timerLabel.textContent = clockText((performance.now() - started) / 1000); }, 250);
      if (kind === 'voice' && !followLabel.hidden && follow.checked) {
        following = true;
        seek(cursor);
        togglePlayback();
      }
      const raw = await result;
      release();
      if (!dialog.open) return;
      const webm = raw.type.includes('webm');
      let blob = raw;
      try { blob = await (webm ? finalizeWebm : finalizeMp4)(raw, controller.signal); }
      catch (error) { if (controller.signal.aborted) throw error; }
      const extension = webm ? 'webm' : hasVideo ? 'mp4' : 'm4a';
      const type = (hasVideo ? 'video/' : 'audio/') + (webm ? 'webm' : 'mp4');
      capturedFile = new File([blob], captureLabels[kind] + ' ' + localRecordingTimestamp() + '.' + extension, { type });
      status.textContent = 'Grabación lista.';
    } catch (error) {
      if (dialog.open) status.textContent = error.name === 'NotAllowedError' ?
        'El permiso no se concedió. Puedes intentarlo otra vez.' : 'No se pudo grabar. ' + error.message;
    } finally {
      release();
      requesting = false;
      if (dialog.open) controls();
    }
  }
  dialog.addEventListener('close', () => { controller?.abort(); release(); }, { once: true });
  controls();
  dialog.showModal();
}

$('recordMedia').onclick = openRecordingDialog;
