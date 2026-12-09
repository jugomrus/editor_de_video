'use strict';

function updateSelection() {
  const count = state.selection.size;
  $('selectionChip').hidden = count < 2;
  const chipText = count > 1 ? count + ' seleccionados' : '';
  if ($('selectionChipText').textContent !== chipText) $('selectionChipText').textContent = chipText;
  $('remove').textContent = count > 1 ? 'Eliminar ' + count + ' clips' : 'Eliminar clips';
  $('cut').textContent = count > 1 ? 'Cortar ' + count + ' clips' : 'Cortar';
  $('copy').textContent = count > 1 ? 'Copiar ' + count + ' clips' : 'Copiar';
  $('selectionCount').textContent = count + (count === 1 ? ' clip seleccionado' : ' clips seleccionados') + ' · ' + state.tracks.length + (state.tracks.length === 1 ? ' pista' : ' pistas');
  for (const button of $('board').querySelectorAll('.clip')) button.setAttribute('aria-pressed', state.selection.has(button.dataset.clip));
  $('selectAll').disabled = !state.clips.length;
  for (const action of ['remove', 'rippleDelete', 'clear', 'cut', 'copy']) $(action).disabled = !count;
  $('addMarker').disabled = busy || !duration();
  $('split').disabled = $('toolsSplit').disabled = !splitTargets().length;
  $('paste').disabled = !clipboard.length;
  const selected = selectedClips();
  $('unlinkAudio').disabled = !selected.some(clip => clip.linkId);
  $('trimByDuration').disabled = busy || !selected.length;
  $('moveTimeExact').disabled = busy || !selected.length;
  $('editTimeEffects').disabled = busy || !selectionForTimeEffect();
  $('editClipRate').disabled = busy || !clipRateTarget(selected);
  const move = $('moveTrack');
  move.replaceChildren(new Option('Elegir pista…', ''));
  if (selected.length) state.tracks.forEach((track, index) => {
    if (selected.some(clip => kindOf(clip) === track.kind && clip.track !== index) &&
        selected.every(clip => kindOf(clip) === track.kind || clip.linkId)) move.add(new Option(track.name, index));
  });
  move.disabled = move.options.length < 2;
  const visuals = selected.filter(clip => kindOf(clip) === 'video');
  $('openPosition').disabled = busy || visuals.length !== 1 || !Boolean(isGeneratedClip(visuals[0]) || assetOf(visuals[0].asset)?.url);
  $('openEndingFade').disabled = busy || !state.clips.some(clip => kindOf(clip) === 'video');
  updateToolsContext(selected);
  updateVolumeKeyControls();
  updateAudioEnhancementControls();
  updateCompositionGeometry();
  globalThis.actualizarBarraContextual?.();
}
function chooseClip(clip, multiple, { keepPlayhead = false } = {}) {
  if (!multiple) state.selection.clear();
  const deselect = multiple && state.selection.has(clip.id);
  for (const key of clipSelection([clip])) {
    if (deselect) state.selection.delete(key);
    else state.selection.add(key);
  }
  state.active = clip.track;
  if (!keepPlayhead) seek(clip.start, false);
  updateSelection();
  updateTrackLabels();
  renderLibrary();
}
function updateTrackLabels() {
  $('board').querySelectorAll('[data-track-label]').forEach(label => {
    const active = Number(label.dataset.trackLabel) === state.active;
    label.classList.toggle('active', active);
    label.firstElementChild.setAttribute('aria-pressed', active);
  });
}

function renderTimeline() {
  const board = $('board'), scroller = $('scroller'), savedScroll = scroller.scrollLeft;
  cancelClipDrag();
  board.replaceChildren();
  const cutsByTrack = rebuildTransitionCuts();
  checkPreviewAudioAnalysis();
  updateTimelineScale();
  const scale = state.zoom;
  const labelWidth = parseFloat(getComputedStyle(scroller).getPropertyValue('--label')) || 148;
  const end = Math.max(15, duration() + (timelineFit ? 0 : 3), state.time, state.markers.reduce((max, marker) => Math.max(max, marker.time), 0), (scroller.clientWidth - labelWidth) / scale);
  const step = scale < 12 ? 10 : scale < 26 ? 5 : scale < 52 ? 2 : 1;
  const interval = step * Math.max(1, Math.ceil(end / (step * 1500)));
  const width = Math.ceil(end * scale);
  const rulerRow = element('div', 'row rulerRow'), ruler = element('div', 'ruler');
  ruler.style.width = width + 'px';
  for (let time = 0; time <= end; time += interval) {
    const tick = element('span', 'tick', clockText(time));
    tick.style.left = (time * scale) + 'px';
    ruler.append(tick);
  }
  const thumb = element('div', 'playheadThumb');
  thumb.id = 'playheadThumb';
  thumb.tabIndex = 0;
  thumb.title = 'Arrastra para recorrer la línea de tiempo';
  thumb.setAttribute('role', 'slider');
  thumb.setAttribute('aria-label', 'Posición en la línea de tiempo');
  thumb.setAttribute('aria-valuemin', '0');
  thumb.setAttribute('aria-valuemax', String(end));
  drawTimelineMarkers(ruler, scale);
  ruler.append(thumb);
  rulerRow.append(element('div', 'trackLabel', 'Tiempo'), ruler);
  board.append(rulerRow);
  state.tracks.forEach((track, index) => {
    const { name, kind, muted } = track;
    const row = element('div', 'row'), label = element('div', 'trackLabel'), lane = element('div', 'lane');
    label.dataset.trackLabel = index;
    const activate = () => { state.active = index; updateTrackLabels(); renderLibrary(); };
    const trackButton = makeButton(name, activate, muted ? 'quiet' : '');
    trackButton.title = name + (muted ? ' · Silenciada' : '');
    label.append(trackButton, trackMenu(index));
    lane.classList.toggle('audio', kind === 'audio');
    lane.classList.toggle('muted', muted);
    lane.dataset.track = index;
    lane.style.width = width + 'px';
    lane.style.backgroundSize = (interval * scale) + 'px 100%';
    lane.addEventListener('click', event => {
      if (event.target !== lane || areaSelectionConsumedClick(event)) return;
      state.selection.clear(); activate();
      seek((event.clientX - lane.getBoundingClientRect().left) / scale);
    });
    lane.addEventListener('dragover', event => {
      if (event.dataTransfer.types.includes(assetDragType) || (kind === 'video' && event.dataTransfer.types.includes('Files'))) {
        event.preventDefault(); event.dataTransfer.dropEffect = 'copy';
      }
    });
    lane.addEventListener('drop', event => {
      event.preventDefault();
      const rawStart = Math.max(0, (event.clientX - lane.getBoundingClientRect().left) / scale);
      const files = [...event.dataTransfer.files].filter(file => /\.(srt|vtt)$/i.test(file.name));
      if (kind === 'video' && files.length) {
        state.active = index;
        importFiles(files, rawStart);
        return;
      }
      const asset = assetOf(event.dataTransfer.getData(assetDragType));
      if (!asset?.url) return;
      const start = snapInsertedClip(asset, index, rawStart, Math.round(rawStart * 10) / 10);
      insertClip(asset.id, index, start);
    });
    for (const clip of clipsOn(index)) {
      const asset = assetOf(clip.asset);
      const status = isGeneratedClip(clip) ? ' generatedClip' : asset.url ? '' : ' unlinked';
      const button = element('button', 'clip' + status + (clip.linkId ? ' paired' : ''));
      button.dataset.clip = clip.id;
      button.setAttribute('aria-keyshortcuts', 'Shift+Enter F2');
      button.addEventListener('keydown', event => handleTimelineClipKey(event, clip));
      button.style.left = (clip.start * scale) + 'px';
      button.style.width = Math.max(1, lengthOf(clip) * scale) + 'px';
      button.style.paddingInline = lengthOf(clip) * scale < 20 ? '0' : '';
      const displayName = clipDisplayName(clip);
      button.title = displayName + ' · ' + clockText(clip.start) + '–' + clockText(endOf(clip));
      if (clip.linkId) button.title += ' · Vídeo y audio vinculados';
      if (clip.reverse) button.title += ' · Vídeo invertido';
      if (clip.ramp) button.title += ' · Velocidad progresiva';
      else if (clipRate(clip) !== 1) button.title += ' · Velocidad ' + clipRateValue(clipRate(clip) * 100) + ' %';
      addTemplateBadge(button, clip);
      button.setAttribute('aria-label', button.title + ' · ' + name);
      const summary = element('small', '', trackTypes[kind === 'audio' ? kind : asset.kind] + ' · ' + lengthOf(clip).toFixed(2) + ' s');
      button.prepend(element('b', '', displayName), summary);
      if (isGeneratedClip(clip)) button.ondblclick = () => openGeneratedEditor(clip);
      if (kind === 'video') { addAnimationShades(button, clip); bindAnimationDrop(button, clip); }
      bindClipDrag(button, clip);
      lane.append(button);
      if (kind === 'audio') {
        decorateAudioClip(lane, button, summary, clip, asset, scale);
        drawAudioFadeMarkers(lane, clip, scale);
      }
      addTrimHandles(lane, button, clip, asset, scale);
      if (kind === 'video') drawCameraKeys(lane, clip, scale);
    }
    for (const cut of cutsByTrack.get(index) ?? []) drawTransitionMarker(lane, cut, scale);
    row.append(label, lane);
    board.append(row);
  });
  const playhead = element('div', 'playhead');
  playhead.id = 'playhead';
  const snapGuide = element('div', 'snapGuide');
  snapGuide.id = 'snapGuide';
  snapGuide.hidden = true;
  snapGuide.setAttribute('aria-hidden', 'true');
  board.append(playhead, snapGuide);
  bindPlayheadDrag(ruler, thumb, playhead, end, scale);
  scroller.scrollLeft = savedScroll;
  colocarCursorLineaDeTiempo();
  updateTrackLabels();
  updateSelection();
}
function render() {
  endCompositionGesture(true);
  renderLibrary();
  renderTimeline();
  updatePreviewFrame();
  syncPreview(true);
}
