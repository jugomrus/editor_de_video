'use strict';

function projectContents() {
  const fonts = serializeTextFonts();
  const hasText = fonts.length || state.clips.some(clip => clip.text);
  const version = state.clips.some(clip => clip.layout || clip.ramp || clip.reverse) ? 5 : usesProjectV4() ? 4 : hasText ? 3 : 2;
  return { version, ...(fonts.length ? { fonts } : {}), name: $('projectName').value, tracks: state.tracks,
    ...(state.markers.length ? { markers: state.markers } : {}),
    ...(endingFade ? { endingFade } : {}),
    output: Object.fromEntries(previewOptionIds.map(id => [id, $(id).value])),
    assets: state.assets.map(({ url, file, ...asset }) => asset), clips: state.clips, transitions: state.transitions };
}
let savedProject = JSON.stringify(projectContents());

function refreshProjectDirty() {
  dirty = JSON.stringify(projectContents()) !== savedProject;
  scheduleRecovery();
}

function restoreProjectOutput(output) {
  $('exportFrameRate').value = output ? '30' : 'auto';
  for (const id of previewOptionIds) {
    const control = $(id), value = output?.[id];
    if (typeof value !== 'string') continue;
    if (control.options ? [...control.options].some(option => option.value === value) : /^\d{1,4}$/.test(value)) {
      control.value = value;
    }
  }
}

function saveProject() {
  cancelClipDrag();
  endCompositionGesture(true);
  const project = projectContents();
  const data = new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' });
  downloadLocalFile(data, ($('projectName').value.trim() || 'Proyecto') + '.json');
  savedProject = JSON.stringify(project);
  rememberRecentProject(project);
  dirty = false;
  writeRecovery();
  notice(state.assets.length ? 'Proyecto descargado. Conserva los archivos originales para volver a vincularlos.' : 'Proyecto descargado.');
}
function readProject(project) {
  if (!project || ![1, 2, 3, 4, 5].includes(project.version) || typeof project.name !== 'string' ||
      !Array.isArray(project.tracks) || !project.tracks.length || !Array.isArray(project.assets) || !Array.isArray(project.clips)) return null;
  const legacy = project.version === 1;
  const fonts = project.version >= 3 ? project.fonts ?? [] : [];
  if (!validTextFonts(fonts)) return null;
  const fontIds = new Set(fonts.map(font => font.id));
  const tracks = legacy ? project.tracks.map(name => makeTrack('video', name)) : project.tracks;
  if (!tracks.every(t => t && typeof t.name === 'string' && t.name.length <= 80 &&
      (t.kind === 'video' || t.kind === 'audio') && typeof t.muted === 'boolean' &&
      (t.standaloneAudio === undefined || (t.kind === 'audio' && typeof t.standaloneAudio === 'boolean')))) return null;
  const assets = legacy ? project.assets.map(a => ({ ...a, kind: 'video' })) : project.assets;
  const byId = new Map(assets.map(asset => [asset?.id, asset]));
  if (byId.size !== assets.length || !assets.every(a => a && typeof a.id === 'string' &&
      typeof a.name === 'string' && Number.isSafeInteger(a.size) && a.size >= 0 && Number.isFinite(a.modified) &&
      Number.isFinite(a.duration) && a.duration > 0 && a.duration <= maxAssetLength &&
      (a.frameRate === undefined || (Number.isFinite(a.frameRate) && a.frameRate >= 1 && a.frameRate <= 240)) &&
      (a.hasAudio === undefined || typeof a.hasAudio === 'boolean') &&
      (a.kind === 'video' || a.kind === 'image' || a.kind === 'audio'))) return null;
  const builtInAssets = project.version >= 4 ? [textAsset, shapeAsset, chartAsset, subtitleAsset] :
    project.version === 3 ? [textAsset] : [];
  for (const asset of builtInAssets) {
    if (byId.has(asset.id)) return null;
    byId.set(asset.id, asset);
  }
  const clips = legacy ? project.clips.map(c => ({ ...c, offset: 0, length: byId.get(c?.asset)?.duration })) : project.clips;
  if (new Set(clips.map(clip => clip?.id)).size !== clips.length || !clips.every(c => c &&
      typeof c.id === 'string' && byId.has(c.asset) && Number.isInteger(c.track) && tracks[c.track] &&
      (tracks[c.track].kind === 'audio' ? ['video', 'audio'].includes(byId.get(c.asset).kind) : byId.get(c.asset).kind !== 'audio') &&
      validExtendedClip(c, byId.get(c.asset), tracks[c.track].kind, project.version, fontIds) &&
      (c.transform === undefined || validCompositionTransform(c.transform)) &&
      (c.cameraKeys === undefined || (tracks[c.track].kind === 'video' &&
        validCameraKeys(c.cameraKeys, byId.get(c.asset).duration))) &&
      (c.volumeKeys === undefined || (tracks[c.track].kind === 'audio' &&
        validVolumeKeys(c.volumeKeys, byId.get(c.asset).duration))) &&
      validAudioEnhancement(c, tracks[c.track].kind, byId.get(c.asset).duration) &&
      validVisualAdjustments(c, byId.get(c.asset), tracks[c.track].kind) &&
      validBlurZone(c, byId.get(c.asset), tracks[c.track].kind) &&
      (c.brandLogoWidth === undefined || (tracks[c.track].kind === 'video' && byId.get(c.asset).kind === 'image' &&
        Number.isFinite(c.brandLogoWidth) && c.brandLogoWidth >= 0.02 && c.brandLogoWidth <= 0.5)) &&
      validDucking(c, tracks[c.track].kind) &&
      validClipMotion(c, byId.get(c.asset), tracks[c.track].kind) &&
      (c.layout === undefined || (tracks[c.track].kind === 'video' && ['video', 'image'].includes(byId.get(c.asset).kind) &&
        validClipLayout(c.layout))) &&
      Object.keys(audioFades).every(key => c[key] === undefined ||
        (tracks[c.track].kind === 'audio' && Number.isFinite(c[key]) && c[key] >= minTransitionDuration && c[key] <= maxAudioFade)) &&
      Number.isFinite(c.start) && c.start >= 0 && c.start <= maxTimeline &&
      (c.volume === undefined || (Number.isFinite(c.volume) && c.volume >= 0 && c.volume <= 1)) &&
      Number.isFinite(c.offset) && c.offset >= 0 && Number.isFinite(c.length) && c.length > 0 &&
      (c.rate === undefined || (Number.isFinite(c.rate) && c.rate >= minimumClipRate &&
        c.rate <= maximumClipRate && !isStillKind(byId.get(c.asset).kind))) &&
      c.offset + clipSourceLength(c) <= byId.get(c.asset).duration + epsilon) || !canPlace(clips, new Set(), tracks, [])) return null;
  if (legacy) {
    const pictures = [...clips];
    for (const index of [...new Set(pictures.map(clip => clip.track))].sort((a, b) => a - b)) {
      const higher = pictures.filter(clip => clip.track < index).sort((a, b) => a.start - b.start);
      const audioTrack = tracks.push(makeTrack('audio', 'Audio de pista ' + (index + 1))) - 1;
      // Los proyectos antiguos solo reproducían el sonido del vídeo visible.
      for (const clip of pictures.filter(item => item.track === index)) {
        const end = endOf(clip);
        let start = clip.start;
        const keepUntil = boundary => {
          if (boundary > start + epsilon) clips.push({ ...clip, id: id(), track: audioTrack,
            start, offset: start - clip.start, length: boundary - start });
        };
        for (const upper of higher) {
          if (upper.start >= end) break;
          if (endOf(upper) <= start) continue;
          keepUntil(upper.start);
          start = Math.max(start, endOf(upper));
        }
        keepUntil(end);
      }
    }
  }
  const links = new Map();
  for (const clip of clips) {
    if (typeof clip.linkId !== 'string' || !clip.linkId) {
      delete clip.linkId;
      continue;
    }
    if (!links.has(clip.linkId)) links.set(clip.linkId, []);
    links.get(clip.linkId).push(clip);
  }
  for (const members of links.values()) {
    const [first, second] = members;
    if (members.length === 2 && first.asset === second.asset && byId.get(first.asset).kind === 'video' &&
        tracks[first.track].kind !== tracks[second.track].kind && first.start === second.start &&
        first.offset === second.offset && first.length === second.length && clipRate(first) === clipRate(second) &&
        first.ramp?.from === second.ramp?.from && first.ramp?.to === second.ramp?.to) continue;
    for (const clip of members) delete clip.linkId;
  }
  const transitions = readTransitions(project.transitions, clips, tracks, key => byId.get(key));
  if (!transitions) return null;
  const fade = project.endingFade ?? 0;
  if (!Number.isFinite(fade) || fade < 0 || fade > 30) return null;
  const markers = project.markers ?? [];
  if (!validTimelineMarkers(markers)) return null;
  restoreClipLayouts(clips);
  return { name: project.name, markers, output: project.output, assets, tracks, clips, transitions, fonts, endingFade: fade };
}
async function openProject(file, recovering = false, remember = true) {
  if (!file || busy) return;
  const bundle = /\.zip$/i.test(file.name ?? '');
  const confirmOpen = () => !dirty || confirm('Hay cambios sin guardar. ¿Abrir otro proyecto?');
  if (bundle && !confirmOpen()) { notice('Apertura cancelada.'); return; }
  busy = true;
  let opened = false;
  updateHistoryButtons();
  $('import').disabled = $('open').disabled = true;
  try {
    const contents = bundle ? await withPackageProgress('Abriendo proyecto con medios', 'Comprobando archivos',
      (signal, report) => openProjectPackage(file, signal, report)) : { project: readProject(JSON.parse(await file.text())) };
    const { project, media } = contents;
    if (!project) throw new Error('Formato de proyecto inválido');
    if (!bundle && !confirmOpen()) return;
    const families = new Set(project.clips.flatMap(clip => [clip.text?.family, clip.subtitles?.style.family, clip.chart?.style.family]).filter(Boolean));
    const [fonts, bundled] = await Promise.all([
      Promise.all(project.fonts.map(font => loadTextFont(font))),
      Promise.allSettled([...families].map(loadBundledTextFont)),
    ]);
    const missingFonts = bundled.some(result => result.status === 'rejected');
    cancelClipDrag();
    endCompositionGesture(true);
    pause();
    const previous = state.assets.filter(asset => asset.url);
    const candidates = groupMediaFiles(previous);
    const assets = project.assets.map(asset => {
      const packaged = media?.get(asset.id);
      if (packaged) return { ...asset, file: packaged, url: URL.createObjectURL(packaged) };
      const matches = candidates.get(mediaMatchKey(asset));
      const original = matches?.length === 1 ? matches[0] : null;
      return { ...asset, url: original?.url ?? null, file: original?.file ?? null,
        videoWidth: original?.videoWidth ?? asset.videoWidth, videoHeight: original?.videoHeight ?? asset.videoHeight,
        frameRate: original?.frameRate ?? asset.frameRate,
        hasAudio: original?.hasAudio ?? asset.hasAudio };
    });
    const reused = new Set(assets.map(a => a.url));
    for (const original of previous) if (!reused.has(original.url)) URL.revokeObjectURL(original.url);
    Object.assign(state, { assets, tracks: project.tracks, clips: project.clips, transitions: project.transitions, markers: project.markers, time: 0, source: null, active: 0, selection: new Set() });
    setProjectTextFonts(fonts);
    $('projectName').value = project.name;
    endingFade = project.endingFade;
    clearPreviewMarks();
    restoreProjectOutput(project.output);
    savedProject = JSON.stringify(projectContents());
    dirty = recovering;
    clipboard = [];
    resetHistory();
    resetPlayer(picture);
    render();
    const message = (recovering ? 'Montaje recuperado.' : 'Proyecto abierto.') +
      (missingFonts ? ' No se pudo cargar alguna fuente incluida; el texto usará una fuente de reserva.' : '');
    notice(assets.some(a => !a.url) ? message + ' Usa Vincular archivos si quedan medios pendientes.' : message);
    $('restoreRecovery').hidden = true;
    writeRecovery();
    if (remember && !recovering) rememberRecentProject(projectContents(), file.name);
    opened = true;
    return true;
  } catch (error) {
    if (error.name === 'AbortError') notice('Apertura cancelada.');
    else notice('No se ha podido abrir el proyecto. ' + (bundle ? error.message : 'Selecciona un JSON o ZIP guardado con este editor.'));
  }
  finally {
    busy = false;
    $('import').disabled = $('open').disabled = false;
    updateHistoryButtons();
    if (opened) reconnectBrandMedia().then(() => reconnectMedia({ auto: true }));
  }
}
$('import').onclick = () => $('mediaInput').click();
$('mediaInput').onchange = event => { importFiles([...event.target.files]); event.target.value = ''; };
$('open').onclick = () => $('projectInput').click();
$('projectInput').onchange = event => { openProject(event.target.files[0]); event.target.value = ''; };
$('save').onclick = saveProject;
$('projectName').oninput = refreshProjectDirty;
$('play').onclick = togglePlayback;
$('previousFrame').onclick = () => stepPreviewFrame(-1);
$('nextFrame').onclick = () => stepPreviewFrame(1);
function addTrack(kind) {
  recordEdit();
  state.active = kind === 'video' ? prependVisualTrack() : appendTrack(kind);
  render();
  $('scroller').scrollTop = kind === 'video' ? 0 : $('scroller').scrollHeight;
  notice('Nueva pista activa · ' + state.tracks[state.active].name);
}
$('addTrack').onclick = () => addTrack('video');
$('addAudioTrack').onclick = () => addTrack('audio');
$('zoom').oninput = event => {
  timelineFit = ajusteAVentanaPedido = false;
  state.zoom = zoomDesdeDeslizador(event.target.value);
  renderTimeline(); syncPreview();
};
$('selectAll').onclick = () => { state.selection = new Set(state.clips.map(clip => clip.id)); updateSelection(); };
$('clear').onclick = () => { state.selection.clear(); updateSelection(); };
$('remove').onclick = () => removeClips(selectedClips());
$('copy').onclick = () => copyClips(selectedClips());
$('cut').onclick = () => copyClips(selectedClips(), true);
$('paste').onclick = () => pasteClips();
$('split').onclick = () => splitClips();
$('toolsSplit').onclick = $('split').onclick;
$('unlinkAudio').onclick = unlinkSelectedClips;
$('moveTrack').onchange = event => {
  const target = event.target.value;
  if (target === '') return;
  const track = Number(target), kind = state.tracks[track].kind;
  const selected = selectedClips();
  const anchor = selected.find(clip => kindOf(clip) === kind && clip.track === state.active) ??
    selected.find(clip => kindOf(clip) === kind);
  const proposed = selected.map(clip => kindOf(clip) === kind ? { ...clip, track } : clip);
  event.target.value = '';
  moveClips(proposed, anchor?.id);
};
for (const [target, preview] of [[$('library'), false], [$('previewStage'), true]]) {
  target.addEventListener('dragover', event => {
    const types = event.dataTransfer.types;
    if (!types.includes('Files') && !(preview && types.includes(assetDragType))) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    target.classList.add('over');
  });
  target.addEventListener('dragleave', event => {
    if (!target.contains(event.relatedTarget)) target.classList.remove('over');
  });
  target.addEventListener('drop', event => {
    event.preventDefault();
    target.classList.remove('over');
    const files = [...event.dataTransfer.files];
    if (files.length) importFiles(files, preview ? state.time : undefined);
    else if (preview && !busy) {
      const asset = assetOf(event.dataTransfer.getData(assetDragType));
      if (asset?.url) notice(placeInPreview([asset], state.time).message);
    }
  });
}
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.isComposing || $('exportDialog').open || transitionDialog.open ||
      document.querySelector('dialog[open]')) return;
  if (event.key === 'Escape') { cancelClipDrag(); endCompositionGesture(true); }
  const key = event.key.toLowerCase();
  const modifier = event.ctrlKey || event.metaKey;
  if (modifier && !event.altKey && (key === 'z' || (key === 'y' && !event.shiftKey))) {
    if (event.target.isContentEditable || event.target.closest('input:not([type=range]),textarea')) return;
    event.preventDefault();
    const button = key === 'y' || event.shiftKey ? redoButton : undoButton;
    if (!button.disabled) button.click();
    return;
  }
  if (event.target.isContentEditable || event.target.closest('input,select,textarea,[role=slider]')) return;
  if (runEditorShortcut(event, key, modifier)) { event.preventDefault(); return; }
  const shortcut = !modifier && !event.altKey && !event.shiftKey && { ' ': 'play', s: 'split', ',': 'previousFrame', '.': 'nextFrame' }[key];
  if (shortcut) {
    const onButton = event.target.closest('button,summary,a,[role=tab]');
    const inTimeline = event.target.closest('#board');
    // Con la barra espaciadora, un botón fuera de la línea de tiempo conserva su comportamiento nativo.
    if (key === ' ' && onButton && !inTimeline) return;
    event.preventDefault();
    if (key === ' ' && onButton) document.addEventListener('keyup', up => up.preventDefault(), { once: true, capture: true });
    if (!$(shortcut).disabled) $(shortcut).click();
    return;
  }
  const action = modifier ? { a: 'selectAll', x: 'cut', c: 'copy', v: 'paste' }[key] :
    { delete: event.shiftKey ? 'rippleDelete' : 'remove' }[key];
  if (action && !$(action).disabled) { event.preventDefault(); $(action).click(); }
});
window.addEventListener('resize', () => { renderTimeline(); syncPreview(); });
const recoveryReady = initRecovery();
window.addEventListener('beforeunload', event => { if (dirty) { event.preventDefault(); event.returnValue = ''; } });
render();

window.addEventListener('load', initEditorHome, { once: true });
