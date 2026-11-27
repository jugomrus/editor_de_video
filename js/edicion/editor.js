'use strict';

const $ = id => document.getElementById(id);
const video = $('video');
const trackTypes = { video: 'Vídeo', image: 'Imagen', audio: 'Audio', text: 'Texto', shape: 'Forma', subtitles: 'Subtítulos', chart: 'Gráfico' };
const assetDragType = 'application/x-video-asset';
const makeTrack = (kind, name) => ({ kind, name, muted: false });
const state = { assets: [], tracks: [makeTrack('video', 'Vídeo 1')], clips: [], transitions: [], markers: [], active: 0, selection: new Set(), zoom: 36, time: 0, source: null };
const audioPlayers = new Map();
const picture = { media: video, url: null, key: null, target: null };
let playing = false, frame = 0, lastTick = 0, busy = false, dirty = false, sourceTime = 0, clipboard = [];
const epsilon = 1e-8;
let outputFrameRate = 30;
const maxAssetLength = 86400, maxTimeline = maxAssetLength * 2;
const defaultImageLength = 5;
const id = () => crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
const assetOf = assetId => (assetId?.startsWith('@') ? generatedAssetOf(assetId) : undefined) ?? state.assets.find(asset => asset.id === assetId);
const assetLength = asset => isStillKind(asset.kind) ? defaultImageLength : asset.duration;
const lengthOf = clip => clip.length;
const minimumClipRate = 0.25, maximumClipRate = 4;
const clipRate = clip => clip.rate ?? 1;
const clipSourceLength = clip => clip.length * clipRate(clip);
const endOf = clip => clip.start + lengthOf(clip);
const duration = () => state.clips.reduce((max, clip) => Math.max(max, endOf(clip)), 0);
const selectedClips = () => state.clips.filter(clip => state.selection.has(clip.id));
const clipsOn = track => state.clips.filter(clip => clip.track === track);
const canSplit = clip => state.time - clip.start >= 0.001 && endOf(clip) - state.time >= 0.001;
const kindOf = clip => state.tracks[clip.track].kind;
function withLinkedClips(clips) {
  const links = new Set(clips.map(clip => clip.linkId).filter(Boolean));
  if (!links.size) return clips;
  const ids = new Set(clips.map(clip => clip.id));
  return clips.concat(state.clips.filter(clip => links.has(clip.linkId) && !ids.has(clip.id)));
}
const clipSelection = clips => new Set(withLinkedClips(clips).map(clip => clip.id));
function remapLink(linkId, links) {
  if (!linkId) return undefined;
  if (!links.has(linkId)) links.set(linkId, id());
  return links.get(linkId);
}
function appendTrack(kind) {
  let number = 1;
  while (state.tracks.some(track => track.name === trackTypes[kind] + ' ' + number)) number++;
  return state.tracks.push(makeTrack(kind, trackTypes[kind] + ' ' + number)) - 1;
}
function prependVisualTrack() {
  appendTrack('video');
  state.tracks.unshift(state.tracks.pop());
  for (const clip of state.clips) clip.track++;
  return 0;
}
function trackFor(asset, index = state.active) {
  const kind = asset.kind === 'audio' ? 'audio' : 'video';
  if (state.tracks[index].kind === kind) return index;
  return state.tracks.findIndex(track => track.kind === kind);
}
const clockText = seconds => {
  const s = Math.floor(seconds);
  const mmss = [Math.floor(s / 60) % 60, s % 60].map(n => String(n).padStart(2, '0')).join(':');
  return s >= 3600 ? Math.floor(s / 3600) + ':' + mmss : mmss;
};
function element(tag, name, content) {
  const node = document.createElement(tag);
  if (name) node.className = name;
  if (content !== undefined) node.textContent = content;
  return node;
}
function notice(message) { $('status').textContent = message; }
function makeButton(text, action, className = '') {
  const button = element('button', className, text);
  button.addEventListener('click', action);
  return button;
}
function readMedia(url) {
  return new Promise((resolve, reject) => {
    const probe = document.createElement('video');
    const timeout = setTimeout(finish, 15000);
    function finish() {
      clearTimeout(timeout);
      probe.onloadedmetadata = probe.onloadeddata = probe.onerror = null;
      const length = probe.duration, width = probe.videoWidth, height = probe.videoHeight;
      let hasAudio = width === 0 || Boolean(probe.audioTracks?.length || probe.webkitAudioDecodedByteCount);
      if (width && !hasAudio) {
        try {
          const capture = probe.captureStream ?? probe.mozCaptureStream;
          const tracks = capture?.call(probe).getTracks() ?? [];
          hasAudio = tracks.some(track => track.kind === 'audio');
          for (const track of tracks) track.stop();
        } catch { /* La detección por captura depende del navegador. */ }
      }
      probe.removeAttribute('src');
      probe.load();
      if (Number.isFinite(length) && length > 0 && length <= maxAssetLength) {
        resolve({ duration: length, kind: width > 0 ? 'video' : 'audio', videoWidth: width, videoHeight: height, hasAudio });
      }
      else reject(new Error('Formato incompatible'));
    }
    probe.preload = 'auto';
    probe.onloadedmetadata = () => { if (!probe.videoWidth || probe.audioTracks?.length) finish(); };
    probe.onloadeddata = probe.onerror = finish;
    probe.src = url;
  });
}
async function importFiles(files, position) {
  if (!files.length) return;
  if (busy) { notice('Espera a que termine la lectura y vuelve a soltar los archivos.'); return; }
  busy = true;
  updateHistoryButtons();
  $('import').disabled = $('open').disabled = true;
  notice('Leyendo los archivos multimedia…');
  const errors = [], imported = [];
  let added = 0, linked = 0, duplicates = 0, subtitles = 0;
  try {
    for (const file of files) {
      if (/\.(srt|vtt)$/i.test(file.name)) {
        try { if (await importSubtitleFile(file, position ?? state.time)) subtitles++; }
        catch (error) { errors.push(file.name + ' (' + error.message + ')'); }
        continue;
      }
      const key = mediaIdentity(file);
      const existing = state.assets.find(asset => mediaIdentity(asset) === key);
      if (existing?.url) { duplicates++; imported.push(existing); continue; }
      const url = URL.createObjectURL(file);
      try {
        const isImage = file.type.startsWith('image/') || /\.(png|jpe?g|webp|avif|bmp|gif|svg|ico|heic|heif|tiff?|jxl)$/i.test(file.name);
        const metadata = isImage ? await readStillImage(url) : await readFileMedia(file, url);
        if (existing) {
          Object.assign(existing, { url, file, videoWidth: metadata.videoWidth, videoHeight: metadata.videoHeight, hasAudio: metadata.hasAudio, frameRate: metadata.frameRate });
          imported.push(existing);
          linked++;
        }
        else {
          const asset = { id: id(), name: file.name, size: file.size, modified: file.lastModified, ...metadata, url, file };
          state.assets.push(asset);
          imported.push(asset);
          dirty = true;
          scheduleRecovery();
          added++;
        }
      } catch {
        URL.revokeObjectURL(url);
        errors.push(file.name);
      }
    }
  } finally {
    busy = false;
    $('import').disabled = $('open').disabled = false;
    const placement = position === undefined ? null : placeInPreview(imported, position);
    updateHistoryButtons();
    if (!placement?.added) render();
    const result = [subtitles && 'Subtítulos añadidos: ' + subtitles, added && 'Importados: ' + added, linked && 'Vinculados: ' + linked,
      duplicates && 'Ya en la biblioteca: ' + duplicates, placement?.message,
      errors.length && 'El navegador no ha podido leer: ' + errors.join(', ')];
    notice(result.filter(Boolean).join(' · '));
  }
}
function renderLibrary() {
  $('assetCount').textContent = '· ' + state.assets.length;
  const library = $('library');
  stopLibraryPreviews();
  syncProxyStorage();
  library.replaceChildren();
  if (!state.assets.length) {
    const empty = element('div', 'empty');
    empty.append(element('span', 'symbol', '▤'), element('b', '', 'Añade vídeos, imágenes o audio'),
      element('span', 'hint', 'Arrastra aquí tus archivos o pulsa «Importar archivos».'));
    library.append(empty);
  }
  const matches = visibleLibraryAssets();
  if (state.assets.length && !matches.length) library.append(element('p', 'empty', 'No hay archivos que coincidan con la búsqueda.'));
  for (const asset of matches) {
    const uses = state.clips.filter(clip => clip.asset === asset.id);
    const videos = uses.filter(clip => kindOf(clip) === 'video').length;
    const audios = uses.length - videos;
    const card = element('div', 'asset');
    const title = makeButton(asset.name, () => {
      if (!asset.url) { relinkSpecificAsset(asset); return; }
      pause(); state.source = asset.id; sourceTime = 0; syncPreview(true);
    }, 'assetTitle');
    title.title = asset.name + (asset.url ? ' · Reproducir archivo original' : ' · Volver a vincular');
    if (!asset.url) title.setAttribute('aria-label', 'Volver a vincular ' + asset.name);
    const track = trackFor(asset);
    const standaloneAudio = asset.kind === 'audio';
    const add = makeButton('＋ Añadir', () => standaloneAudio ? addStandaloneAudio(asset) : insertClip(asset.id, trackFor(asset)));
    add.title = standaloneAudio ? 'Añadir al inicio en una pista de audio propia' :
      track < 0 ? 'Crear una pista de vídeo' : 'Añadir a ' + state.tracks[track].name;
    add.disabled = !asset.url;
    const length = assetLength(asset);
    const info = element('div', 'assetInfo', trackTypes[asset.kind] + ' · ' + clockText(length) + ' · ');
    const used = [videos && videos + (asset.kind === 'image' ? ' imagen' : ' vídeo'), audios && audios + ' audio'].filter(Boolean).join(' + ');
    info.append(element('span', uses.length ? 'badge' : '', uses.length ? '✓ Añadido · ' + used : 'Sin añadir'));
    if (!asset.url) info.append(element('span', 'missing', ' · Pendiente de vincular'));
    if (asset.url) {
      card.draggable = true;
      card.addEventListener('dragstart', event => {
        event.dataTransfer.setData(assetDragType, asset.id);
        event.dataTransfer.effectAllowed = 'copy';
      });
    }
    const remove = makeButton('Quitar', () => removeLibraryAsset(asset), 'assetRemove');
    remove.title = 'Quitar «' + asset.name + '» de la biblioteca';
    remove.setAttribute('aria-label', remove.title);
    remove.disabled = busy;
    card.classList.toggle('assetInUse', Boolean(uses.length));
    card.append(libraryThumbnail(asset, card), title, add, remove, info);
    library.append(card);
  }
}
function removeLibraryAsset(asset) {
  const index = state.assets.indexOf(asset);
  if (busy || index < 0) return;
  const ids = clipSelection(state.clips.filter(clip => clip.asset === asset.id));
  const use = ids.size === 1 ? 'el clip' : 'los ' + ids.size + ' clips';
  if (ids.size && !confirm('¿Quitar «' + asset.name + '» de la biblioteca y retirar ' + use +
      ' del montaje? Puedes deshacerlo.')) return;
  recordEdit({ asset, index, restore: true });
  for (const key of ids) state.selection.delete(key);
  state.assets.splice(index, 1);
  editClips(state.clips.filter(clip => !ids.has(clip.id)), 'Archivo retirado de la biblioteca. Puedes deshacerlo.');
}
function insertClip(assetId, track, start, { length: requestedLength, standaloneAudio } = {}) {
  const asset = assetOf(assetId);
  if (busy || !asset?.url) return;
  const kind = asset.kind === 'audio' ? 'audio' : 'video';
  if (track >= 0 && asset.kind !== 'video' && state.tracks[track].kind !== kind) {
    notice('Coloca el archivo en una pista compatible.'); return;
  }
  if (state.tracks[track]?.kind === 'audio' && asset.hasAudio === false) {
    notice('Este vídeo no contiene audio.'); return;
  }
  const tail = clipsOn(track).reduce((max, clip) => Math.max(max, endOf(clip)), 0);
  const position = start ?? tail;
  const length = requestedLength ?? assetLength(asset);
  if (position + length > maxTimeline || clipsOn(track).some(c => c.start < position + length - epsilon && endOf(c) > position + epsilon)) {
    notice('Ese tramo de la pista está ocupado o queda fuera de la línea de tiempo.'); return;
  }
  recordEdit();
  if (track < 0) track = appendTrack(kind);
  if (standaloneAudio) state.tracks[track].standaloneAudio = true;
  const { clip, audio } = placeClip(asset, track, position, false, length);
  selectInsertedClip(clip);
  if (audio || standaloneAudio) $('scroller').scrollTop = $('scroller').scrollHeight;
  notice(audio ? 'Vídeo y audio añadidos y vinculados.' : 'Añadido a ' + state.tracks[track].name + ' · ' + asset.name);
}
function placeClip(asset, track, start, newAudioTrack = false, length = assetLength(asset)) {
  const clip = { id: id(), asset: asset.id, track, start, offset: 0, length };
  const audio = state.tracks[track].kind === 'video' && asset.kind === 'video' && asset.hasAudio !== false;
  if (audio) {
    let audioTrack = newAudioTrack ? -1 : state.tracks.findIndex((row, i) => row.kind === 'audio' && !row.muted && !row.standaloneAudio &&
      canPlace([{ ...clip, track: i }]));
    if (audioTrack < 0) audioTrack = appendTrack('audio');
    clip.linkId = id();
    state.clips.push({ ...clip, id: id(), track: audioTrack });
  }
  state.clips.push(clip);
  return { clip, audio };
}
function selectInsertedClip(clip) {
  state.active = clip.track;
  state.selection = clipSelection([clip]);
  pause();
  state.source = null;
  state.time = clip.start;
  render();
}
function placeInPreview(assets, position) {
  let first, added = 0, skipped = 0;
  for (const asset of assets) {
    const length = assetLength(asset);
    if (position + length > maxTimeline) { skipped++; continue; }
    if (!first) recordEdit();
    let track;
    if (asset.kind === 'audio') {
      track = appendTrack('audio');
      state.tracks[track].standaloneAudio = true;
    } else {
      const initialTrack = state.clips.some(clip => kindOf(clip) === 'video') ? -1 :
        state.tracks.findIndex(row => row.kind === 'video' && row.name === 'Vídeo 1');
      track = initialTrack < 0 ? prependVisualTrack() : initialTrack;
    }
    const { clip } = placeClip(asset, track, position, true);
    first ??= clip;
    position += length;
    added++;
  }
  if (first) {
    selectInsertedClip(first);
    const scroller = $('scroller');
    const row = $('board').querySelector('[data-track="' + first.track + '"]');
    const ruler = $('board').querySelector('.rulerRow');
    if (row) scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - ruler.offsetHeight;
  }
  const message = [added && 'Añadidos a la línea de tiempo: ' + added,
    skipped && 'Sin espacio en la línea de tiempo: ' + skipped].filter(Boolean).join(' · ');
  return { added, message };
}
function canPlace(proposed, excluded = new Set(), tracks = state.tracks, base = state.clips) {
  const ordered = base.filter(clip => !excluded.has(clip.id)).concat(proposed)
    .sort((a, b) => a.track - b.track || a.start - b.start);
  return ordered.every((clip, i) => {
    const previous = ordered[i - 1];
    return clip.track >= 0 && clip.track < tracks.length && clip.start >= 0 && endOf(clip) <= maxTimeline + epsilon &&
      (!previous || previous.track !== clip.track || endOf(previous) <= clip.start + epsilon);
  });
}
function canMoveClips(proposed, originals = selectedClips()) {
  const kinds = new Map(originals.map(clip => [clip.id, kindOf(clip)]));
  return proposed.length === originals.length &&
    proposed.every(clip => kinds.has(clip.id) && state.tracks[clip.track]?.kind === kinds.get(clip.id)) &&
    canPlace(proposed, new Set(kinds.keys()));
}
function moveClips(proposed, anchorId = proposed[0]?.id, { keepPlayhead = false } = {}) {
  if (!proposed.length) return false;
  if (!canMoveClips(proposed)) {
    notice('Usa pistas del mismo tipo y deja espacio para todos los clips seleccionados.');
    return false;
  }
  const moved = new Map(proposed.map(clip => [clip.id, clip]));
  if (selectedClips().every(clip => {
    const next = moved.get(clip.id);
    return clip.track === next.track && Math.abs(clip.start - next.start) < epsilon;
  })) return false;
  recordEdit();
  state.clips = state.clips.map(clip => moved.get(clip.id) ?? clip);
  const anchor = moved.get(anchorId) ?? proposed[0];
  state.active = anchor.track;
  pause();
  state.source = null;
  if (!keepPlayhead) state.time = anchor.start;
  render();
  notice(proposed.length + (proposed.length === 1 ? ' clip movido.' : ' clips movidos.'));
  return true;
}

function splitTargets(track) {
  const selected = selectedClips();
  const scope = track !== undefined ? clipsOn(track) : selected.length ? selected : clipsOn(state.active);
  return withLinkedClips(scope).filter(canSplit);
}
function editClips(clips, message) {
  state.clips = clips;
  pause();
  state.source = null;
  render();
  notice(message);
}
function splitClips(track) {
  const targets = new Set(splitTargets(track).map(clip => clip.id));
  if (!targets.size) { notice('Coloca el cursor dentro de un clip de la pista o de la selección.'); return; }
  recordEdit();
  // Cada tramo se selecciona por separado al empezar a arrastrarlo.
  state.selection.clear();
  state.clips.filter(clip => targets.has(clip.id)).forEach(identifyLegacySplitPair);
  const rightLinks = new Map(), outgoingCuts = new Map();
  const clips = state.clips.flatMap(clip => {
    if (!targets.has(clip.id)) return [clip];
    const firstLength = state.time - clip.start;
    const second = { ...clip, id: id(), linkId: remapLink(clip.linkId, rightLinks),
      start: state.time, offset: clipSourceTime(clip, state.time), length: clip.length - firstLength };
    outgoingCuts.set(clip.id, second.id);
    const first = { ...clip, length: firstLength };
    delete first.fadeOut;
    delete second.fadeIn;
    delete first.animOut;
    delete second.animIn;
    return [first, second].map(part => fitClipAnimations(cropBlurMovement(clip, clipMotionSlice(clip, part))));
  });
  state.transitions = state.transitions.map(transition => outgoingCuts.has(transition.from) ?
    { ...transition, from: outgoingCuts.get(transition.from) } : transition);
  editClips(clips, 'Divididos en el cursor: ' + targets.size);
}
function removeClips(clips, message = 'Clips retirados de la línea de tiempo.') {
  if (!clips.length) { notice('La pista está vacía.'); return; }
  const ids = clipSelection(clips);
  recordEdit();
  for (const key of ids) state.selection.delete(key);
  editClips(state.clips.filter(clip => !ids.has(clip.id)), message);
}
function clipboardFromClips(clips, anchor) {
  const start = clips.reduce((min, clip) => Math.min(min, clip.start), Infinity);
  if (!clips.some(clip => clip.track === anchor)) anchor = clips[0].track;
  return clips.map(clip => ({ ...clip, kind: kindOf(clip), track: clip.track - anchor, start: clip.start - start }));
}
function copyClips(clips, cut = false, anchor = state.active) {
  if (!clips.length) { notice('La pista está vacía.'); return; }
  clips = withLinkedClips(clips);
  clipboard = clipboardFromClips(clips, anchor);
  if (cut) removeClips(clips, 'Cortados: ' + clips.length + '. Usa «Pegar» para colocarlos.');
  else { updateSelection(); notice('Copiados: ' + clips.length + '. Usa «Pegar» para colocarlos.'); }
}
function pasteClips(track = state.active, time = state.time, quiet = false) {
  if (!clipboard.length) { notice('Copia o corta algún clip primero.'); return; }
  if (clipboard.some(clip => !assetOf(clip.asset))) {
    notice('Algún archivo copiado se ha quitado de la biblioteca. Deshaz su eliminación para pegar los clips.');
    return;
  }
  const anchorKind = clipboard.find(clip => clip.track === 0).kind;
  const links = new Map(), layoutGroups = new Map(), proposed = [], partners = [];
  for (const { kind, ...clip } of clipboard) {
    const item = { ...clip, id: id(), linkId: remapLink(clip.linkId, links), track: track + clip.track, start: time + clip.start };
    item.layout = layoutForPaste(clip, clipboard, layoutGroups);
    if (clip.linkId && kind !== anchorKind) partners.push({ item, kind });
    else proposed.push(item);
  }
  const fits = (item, kind, index) => state.tracks[index]?.kind === kind &&
    canPlace(proposed.concat({ ...item, track: index }));
  for (const { item, kind } of partners) {
    item.track = fits(item, kind, item.track) ? item.track :
      state.tracks.findIndex((_, index) => fits(item, kind, index));
    proposed.push(item);
  }
  if (state.tracks[track]?.kind !== anchorKind || clipboard.some(clip =>
      (!clip.linkId || clip.kind === anchorKind) && state.tracks[track + clip.track]?.kind !== clip.kind) || !canPlace(proposed)) {
    if (!quiet) notice('Para pegar, elige un punto libre y pistas compatibles con los clips copiados.');
    return false;
  }
  recordEdit();
  state.active = track;
  state.selection = new Set(proposed.map(clip => clip.id));
  editClips(state.clips.concat(proposed), 'Pegados: ' + proposed.length);
  return true;
}
function unlinkSelectedClips() {
  const selected = selectedClips();
  const links = new Set(selected.map(clip => clip.linkId).filter(Boolean));
  if (!links.size) return;
  recordEdit();
  const activeKind = state.tracks[state.active].kind;
  state.selection = new Set(selected.filter(clip => !clip.linkId || kindOf(clip) === activeKind).map(clip => clip.id));
  for (const clip of state.clips) {
    if (links.has(clip.linkId)) delete clip.linkId;
  }
  renderTimeline();
  syncPreview();
  notice(links.size === 1 ? 'Audio desvinculado.' : 'Audios desvinculados: ' + links.size + '.');
}
function trackMenu(index) {
  const menu = element('select');
  const track = state.tracks[index];
  menu.setAttribute('aria-label', 'Acciones de ' + track.name);
  menu.add(new Option('⋯', ''));
  const actions = [
    ['Seleccionar todos los clips', () => {
      state.active = index;
      state.selection = clipSelection(clipsOn(index));
      updateTrackLabels(); updateSelection(); renderLibrary();
    }],
    ['Dividir en el cursor', () => splitClips(index)],
    ['Cortar todos los clips', () => copyClips(clipsOn(index), true, index)],
    ['Copiar todos los clips', () => copyClips(clipsOn(index), false, index)],
    ['Pegar en el cursor', () => pasteClips(index)],
    ['Eliminar todos los clips', () => {
      const clips = clipsOn(index);
      const suffix = clips.some(clip => clip.linkId) ? ' También se eliminarán sus clips vinculados.' : '';
      if (clips.length && confirm('¿Eliminar todos los clips de «' + track.name + '»?' + suffix)) removeClips(clips);
    }],
  ];
  if (track.kind === 'audio') actions.push([track.muted ? 'Reactivar audio' : 'Silenciar audio', () => {
    recordEdit();
    track.muted = !track.muted;
    renderTimeline(); syncPreview();
  }]);
  if (track.kind === 'video') {
    const above = state.tracks.findLastIndex((item, position) => position < index && item.kind === 'video');
    const below = state.tracks.findIndex((item, position) => position > index && item.kind === 'video');
    for (const [label, target] of [['Subir pista visual', above], ['Bajar pista visual', below]]) {
      if (target < 0) continue;
      actions.push([label, () => {
        recordEdit();
        [state.tracks[index], state.tracks[target]] = [state.tracks[target], state.tracks[index]];
        for (const clip of state.clips) {
          if (clip.track === index) clip.track = target;
          else if (clip.track === target) clip.track = index;
        }
        state.active = target;
        render();
      }]);
    }
  }
  for (const [key, [label]] of actions.entries()) menu.add(new Option(label, key));
  menu.addEventListener('change', () => {
    const action = actions[menu.value];
    menu.value = '';
    if (!action) return;
    state.active = index;
    updateTrackLabels(); updateSelection(); renderLibrary();
    action[1]();
  });
  return menu;
}
