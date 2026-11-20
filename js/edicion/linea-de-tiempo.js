'use strict';

function updateSelection() {
  const count = state.selection.size;
  $('selectionCount').textContent = count + (count === 1 ? ' clip seleccionado' : ' clips seleccionados') + ' · ' + state.tracks.length + (state.tracks.length === 1 ? ' pista' : ' pistas');
  for (const button of $('board').querySelectorAll('.clip')) button.setAttribute('aria-pressed', state.selection.has(button.dataset.clip));
  $('selectAll').disabled = !state.clips.length;
  for (const action of ['remove', 'rippleDelete', 'clear', 'cut', 'copy']) $(action).disabled = !count;
  $('split').disabled = $('toolsSplit').disabled = !splitTargets().length;
  $('paste').disabled = !clipboard.length;
  const selected = selectedClips();
  $('unlinkAudio').disabled = !selected.some(clip => clip.linkId);
  $('trimByDuration').disabled = busy || !selected.length;
  $('editClipRate').disabled = busy || !clipRateTarget(selected);
  const move = $('moveTrack');
  move.replaceChildren(new Option('Elegir pista…', ''));
  if (selected.length) state.tracks.forEach((track, index) => {
    if (selected.some(clip => kindOf(clip) === track.kind && clip.track !== index) &&
        selected.every(clip => kindOf(clip) === track.kind || clip.linkId)) move.add(new Option(track.name, index));
  });
  move.disabled = move.options.length < 2;
  updateToolsContext(selected);
  updateVolumeKeyControls();
  updateAudioEnhancementControls();
  updateCompositionGeometry();
}
function chooseClip(clip, multiple) {
  if (!multiple) state.selection.clear();
  const deselect = multiple && state.selection.has(clip.id);
  for (const key of clipSelection([clip])) {
    if (deselect) state.selection.delete(key);
    else state.selection.add(key);
  }
  state.active = clip.track;
  seek(clip.start);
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
  const scale = state.zoom;
  const labelWidth = parseFloat(getComputedStyle(scroller).getPropertyValue('--label')) || 148;
  const end = Math.max(15, duration() + 3, state.time, (scroller.clientWidth - labelWidth) / scale);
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
      if (event.target !== lane) return;
      state.selection.clear(); activate();
      seek((event.clientX - lane.getBoundingClientRect().left) / scale);
    });
    lane.addEventListener('dragover', event => {
      if (event.dataTransfer.types.includes(assetDragType)) {
        event.preventDefault(); event.dataTransfer.dropEffect = 'copy';
      }
    });
    lane.addEventListener('drop', event => {
      event.preventDefault();
      const asset = assetOf(event.dataTransfer.getData(assetDragType));
      if (!asset?.url) return;
      const rawStart = Math.max(0, (event.clientX - lane.getBoundingClientRect().left) / scale);
      const start = snapInsertedClip(asset, index, rawStart, Math.round(rawStart * 10) / 10);
      insertClip(asset.id, index, start);
    });
    for (const clip of clipsOn(index)) {
      const asset = assetOf(clip.asset);
      const status = clip.text ? ' textClip' : asset.url ? '' : ' unlinked';
      const button = element('button', 'clip' + status + (clip.linkId ? ' paired' : ''));
      button.dataset.clip = clip.id;
      button.style.left = (clip.start * scale) + 'px';
      button.style.width = Math.max(1, lengthOf(clip) * scale) + 'px';
      button.style.paddingInline = lengthOf(clip) * scale < 20 ? '0' : '';
      const displayName = clipDisplayName(clip);
      button.title = displayName + ' · ' + clockText(clip.start) + '–' + clockText(endOf(clip));
      if (clip.linkId) button.title += ' · Vídeo y audio vinculados';
      if (clipRate(clip) !== 1) button.title += ' · Velocidad ' + clipRateValue(clipRate(clip) * 100) + ' %';
      button.setAttribute('aria-label', button.title + ' · ' + name);
      const summary = element('small', '', trackTypes[kind === 'audio' ? kind : asset.kind] + ' · ' + lengthOf(clip).toFixed(2) + ' s');
      button.append(element('b', '', displayName), summary);
      if (clip.text) button.ondblclick = () => openTextEditor(clip);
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

let activeClipDrag;

function cancelClipDrag() { activeClipDrag?.(); }

function scrollsTimeline(event, scroller) {
  return event.pointerType === 'touch' && scroller.classList.contains('androidTimelinePan');
}

function bindPlayheadDrag(ruler, thumb, line, limit, scale) {
  const scroller = $('scroller');
  const clampTime = value => Math.max(0, Math.min(value, limit));
  let drag;

  function stop() {
    if (!drag) return;
    const { target, id, frame } = drag;
    drag = null;
    if (activeClipDrag === stop) activeClipDrag = null;
    cancelAnimationFrame(frame);
    thumb.classList.remove('scrubbing');
    if (target.hasPointerCapture(id)) target.releasePointerCapture(id);
    updateSelection();
  }

  function timeAt(x) {
    return clampTime((x - ruler.getBoundingClientRect().left - drag.offset) / scale);
  }

  function scrub() {
    if (!drag) return;
    const rect = scroller.getBoundingClientRect();
    const edge = 28;
    const labelWidth = ruler.parentElement.firstElementChild.offsetWidth;
    if (drag.moved && drag.x < rect.left + labelWidth + edge) scroller.scrollLeft -= 10;
    else if (drag.moved && drag.x > rect.right - edge) scroller.scrollLeft += 10;
    const next = timeAt(drag.x);
    if (next !== state.time) seek(next, false);
    drag.frame = requestAnimationFrame(scrub);
  }

  for (const target of [ruler, line]) {
    target.addEventListener('pointerdown', event => {
      if (event.button !== 0 || drag) return;
      const onHandle = target === line || event.target === thumb;
      if (!onHandle && scrollsTimeline(event, scroller)) return;
      event.preventDefault();
      cancelClipDrag();
      const offset = onHandle ? event.clientX - ruler.getBoundingClientRect().left - state.time * scale : 0;
      drag = { target, id: event.pointerId, x: event.clientX, offset };
      activeClipDrag = stop;
      target.setPointerCapture(event.pointerId);
      thumb.focus({ preventScroll: true });
      thumb.classList.add('scrubbing');
      seek(timeAt(drag.x), false);
      drag.frame = requestAnimationFrame(scrub);
    });
    target.addEventListener('pointermove', event => {
      if (drag?.id !== event.pointerId || drag.x === event.clientX) return;
      drag.moved = true;
      drag.x = event.clientX;
    });
    target.addEventListener('pointerup', event => {
      if (drag?.id !== event.pointerId) return;
      seek(timeAt(event.clientX), false);
      stop();
    });
    for (const type of ['pointercancel', 'lostpointercapture']) {
      target.addEventListener(type, event => { if (drag?.id === event.pointerId) stop(); });
    }
  }
  thumb.addEventListener('keydown', event => {
    const step = event.shiftKey ? 1 : 0.1;
    const positions = { ArrowLeft: state.time - step, ArrowRight: state.time + step, Home: 0, End: limit };
    if (!Object.hasOwn(positions, event.key)) return;
    event.preventDefault();
    seek(clampTime(positions[event.key]));
  });
}

const minimumTrimLength = 0.01;

function clipTrimRange(clip, asset, edge) {
  const end = endOf(clip);
  const minimum = Math.min(minimumTrimLength, clip.length);
  let previous = 0, next = maxTimeline;
  for (const other of clipsOn(clip.track)) {
    if (other.id === clip.id) continue;
    if (endOf(other) <= clip.start + epsilon) previous = Math.max(previous, endOf(other));
    if (other.start >= end - epsilon) next = Math.min(next, other.start);
  }
  return edge === 'start'
    ? [Math.min(0, Math.max(-clip.offset / clipRate(clip), previous - clip.start)), clip.length - minimum]
    : [minimum - clip.length, Math.max(0, Math.min(next - end, (asset.duration - clip.offset - clipSourceLength(clip)) / clipRate(clip)))];
}

function trimmedClip(clip, edge, delta, range) {
  const change = range ? Math.max(range[0], Math.min(range[1], delta)) : delta;
  if (Math.abs(change) <= epsilon) return clip;
  return edge === 'start'
    ? { ...clip, start: clip.start + change, offset: clip.offset + change * clipRate(clip), length: clip.length - change }
    : { ...clip, length: clip.length + change };
}

function linkedTrimRange(clips, edge) {
  return clips.reduce(([min, max], clip) => {
    const [left, right] = clipTrimRange(clip, assetOf(clip.asset), edge);
    return [Math.max(min, left), Math.min(max, right)];
  }, [-Infinity, Infinity]);
}

function applyClipTrim(clip, proposed) {
  if (proposed[0] === clip || !canPlace(proposed, clipSelection([clip]))) return false;
  recordEdit();
  if (!state.selection.has(clip.id)) state.selection = clipSelection([clip]);
  state.active = clip.track;
  const changes = new Map(proposed.map(item => [item.id, item]));
  editClips(state.clips.map(item => changes.get(item.id) ?? item),
    (proposed.length > 1 ? 'Vídeo y audio recortados' : 'Clip recortado') + ' · ' + proposed[0].length.toFixed(2) + ' s.');
  return true;
}

function addTrimHandles(lane, button, clip, asset, scale) {
  const layer = element('div', 'trimLayer');
  layer.style.left = button.style.left;
  layer.style.width = button.style.width;
  layer.style.setProperty('--handle-width', Math.min(10, lengthOf(clip) * scale / 3) + 'px');
  for (const edge of ['start', 'end']) {
    const handle = element('button', 'trimHandle ' + edge);
    const side = edge === 'start' ? 'inicio' : 'final';
    handle.type = 'button';
    handle.title = 'Arrastra para recortar el ' + side;
    handle.setAttribute('aria-label', 'Ajustar ' + side + ' de ' + asset.name + ' con las flechas izquierda y derecha');
    handle.dataset.clip = clip.id;
    handle.dataset.edge = edge;
    bindClipTrim(handle, clip, edge, scale);
    layer.append(handle);
  }
  lane.append(layer);
}

function bindClipTrim(handle, clip, edge, scale) {
  const scroller = $('scroller');
  let drag;

  function stop() {
    if (!drag) return;
    const current = drag;
    drag = null;
    if (activeClipDrag === stop) activeClipDrag = null;
    for (const target of current.targets) {
      target.ghost?.remove();
      target.button.classList.remove('trimming');
    }
    if (handle.hasPointerCapture(current.id)) handle.releasePointerCapture(current.id);
  }

  function preview(x) {
    const delta = (x - drag.x + scroller.scrollLeft - drag.scrollLeft) / scale;
    const offset = snapClipTrim(clip, drag.targets, edge, delta, drag.range) ?? Math.round(delta * 100) / 100;
    return drag.targets.map(target => {
      const proposed = trimmedClip(target.clip, edge, offset, drag.range);
      if (!target.ghost && proposed !== target.clip) {
        target.ghost = element('div', 'clip dragGhost');
        target.ghost.setAttribute('aria-hidden', 'true');
        target.ghost.append(element('b', '', clipDisplayName(clip)), element('small'));
        target.button.parentElement.append(target.ghost);
        target.button.classList.add('trimming');
      }
      if (target.ghost) {
        target.ghost.style.left = proposed.start * scale + 'px';
        target.ghost.style.width = Math.max(1, proposed.length * scale) + 'px';
        target.ghost.lastElementChild.textContent = proposed.length.toFixed(2) + ' s';
      }
      return proposed;
    });
  }

  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag) return;
    cancelClipDrag();
    const clips = withLinkedClips([clip]);
    const buttons = [...$('board').querySelectorAll('button.clip')];
    const targets = clips.map(item => ({ clip: item, button: buttons.find(button => button.dataset.clip === item.id) }));
    drag = { id: event.pointerId, x: event.clientX, scrollLeft: scroller.scrollLeft, range: linkedTrimRange(clips, edge), targets };
    activeClipDrag = stop;
    handle.setPointerCapture(event.pointerId);
  });
  handle.addEventListener('pointermove', event => { if (drag?.id === event.pointerId) preview(event.clientX); });
  handle.addEventListener('pointerup', event => {
    if (drag?.id !== event.pointerId) return;
    const proposed = preview(event.clientX);
    stop();
    applyClipTrim(clip, proposed);
  });
  for (const type of ['pointercancel', 'lostpointercapture']) {
    handle.addEventListener(type, event => { if (drag?.id === event.pointerId) stop(); });
  }
  handle.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const delta = (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 1 : 0.1);
    const clips = withLinkedClips([clip]);
    const range = linkedTrimRange(clips, edge);
    const proposed = clips.map(item => trimmedClip(item, edge, delta, range));
    if (!applyClipTrim(clip, proposed)) return;
    [...$('board').querySelectorAll('.trimHandle')]
      .find(node => node.dataset.clip === clip.id && node.dataset.edge === edge)?.focus({ preventScroll: true });
  });
}

function bindClipDrag(button, clip) {
  const board = $('board'), scroller = $('scroller');
  let drag, ignoreClick = false;

  function stopDrag() {
    if (!drag) return;
    const current = drag;
    drag = null;
    if (activeClipDrag === stopDrag) activeClipDrag = null;
    if (current.frame) cancelAnimationFrame(current.frame);
    current.ghosts?.forEach(ghost => ghost.remove());
    board.classList.remove('dragging');
    $('snapGuide').hidden = true;
    if (button.hasPointerCapture(current.id)) button.releasePointerCapture(current.id);
  }

  function preview() {
    const lane = document.elementFromPoint(drag.x, drag.y)?.closest('.lane');
    const track = lane ? Number(lane.dataset.track) : null;
    const delta = (drag.x - drag.originX + scroller.scrollLeft - drag.scrollLeft) / state.zoom;
    const offset = Math.max(-drag.firstStart, Math.round(delta * 10) / 10);
    if (track === drag.target && delta === drag.lastDelta) return;
    drag.target = track;
    drag.lastDelta = delta;

    const proposed = drag.originals.map(item => ({
      ...item, track: track === null || (item.linkId && kindOf(item) !== kindOf(clip)) ? item.track : item.track + track - clip.track,
      start: item.start + offset,
    }));
    const { clips, snapTime } = track === null ? { clips: proposed } : snapClipMove(proposed, drag.originals, delta);
    const valid = track !== null && canMoveClips(clips, drag.originals);
    drag.proposed = track === null ? null : clips;
    const guide = $('snapGuide');
    guide.hidden = snapTime === undefined;
    if (!guide.hidden) guide.style.left = 'calc(var(--label) + ' + (snapTime * state.zoom) + 'px)';
    clips.forEach((item, i) => {
      const ghost = drag.ghosts[i];
      const target = drag.lanes[item.track];
      ghost.hidden = !target;
      ghost.style.left = item.start * state.zoom + 'px';
      ghost.style.width = Math.max(1, lengthOf(item) * state.zoom) + 'px';
      ghost.classList.toggle('invalid', !valid);
      ghost.lastElementChild.textContent = clockText(item.start) + ' · ' + item.start.toFixed(2) + ' s';
      if (target && ghost.parentElement !== target) target.append(ghost);
    });
  }

  function scrollNearEdge() {
    if (!drag?.ghosts) return;
    const rect = scroller.getBoundingClientRect();
    const { x, y } = drag;
    if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
      const edge = 32, speed = 12;
      const leftEdge = rect.left + $('board').firstElementChild.firstElementChild.offsetWidth;
      const beforeX = scroller.scrollLeft, beforeY = scroller.scrollTop;
      if (x >= leftEdge && x < leftEdge + edge) scroller.scrollLeft -= speed;
      else if (x > rect.right - edge) scroller.scrollLeft += speed;
      if (y < rect.top + 34 + edge) scroller.scrollTop -= speed;
      else if (y > rect.bottom - edge) scroller.scrollTop += speed;
      if (beforeX !== scroller.scrollLeft || beforeY !== scroller.scrollTop) preview();
    }
    drag.frame = requestAnimationFrame(scrollNearEdge);
  }

  button.addEventListener('click', event => {
    if (!ignoreClick || event.detail === 0) chooseClip(clip, event.ctrlKey || event.metaKey || event.shiftKey);
    ignoreClick = false;
  });
  button.addEventListener('pointerdown', event => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || drag || scrollsTimeline(event, scroller)) return;
    cancelClipDrag();
    ignoreClick = false;
    drag = { id: event.pointerId, originX: event.clientX, originY: event.clientY, scrollLeft: scroller.scrollLeft };
    activeClipDrag = stopDrag;
    button.setPointerCapture(event.pointerId);
  });
  button.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (!drag.ghosts) {
      if (Math.hypot(drag.x - drag.originX, drag.y - drag.originY) < 5) return;
      ignoreClick = true;
      pause();
      if (!state.selection.has(clip.id)) state.selection = clipSelection([clip]);
      updateSelection();
      drag.originals = selectedClips();
      drag.firstStart = drag.originals.reduce((min, item) => Math.min(min, item.start), Infinity);
      drag.lanes = [...board.querySelectorAll('.lane')];
      drag.ghosts = drag.originals.map(item => {
        const ghost = element('div', 'clip dragGhost');
        ghost.setAttribute('aria-hidden', 'true');
        ghost.append(element('b', '', assetOf(item.asset).name), element('small'));
        return ghost;
      });
      board.classList.add('dragging');
      drag.frame = requestAnimationFrame(scrollNearEdge);
    }
    preview();
  });
  button.addEventListener('pointerup', event => {
    if (drag?.id !== event.pointerId) return;
    if (drag.ghosts) { drag.x = event.clientX; drag.y = event.clientY; preview(); }
    const { proposed, ghosts } = drag;
    stopDrag();
    if (proposed) moveClips(proposed, clip.id, { keepPlayhead: true });
    else if (ghosts) notice('Suelta los clips dentro de la línea de tiempo.');
  });
  for (const type of ['pointercancel', 'lostpointercapture']) {
    button.addEventListener(type, event => { if (drag?.id === event.pointerId) stopDrag(); });
  }
}
