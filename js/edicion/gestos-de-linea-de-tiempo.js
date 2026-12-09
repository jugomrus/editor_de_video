'use strict';

const clipDragThreshold = 5;

let activeClipDrag;

function cancelClipDrag(options) { activeClipDrag?.(options); }

// Modo desplazar (clase común timelinePan; androidTimelinePan se mantiene por compatibilidad):
// un dedo sobre clips o regla desplaza la línea de tiempo en vez de arrastrar.
function scrollsTimeline(event, scroller) {
  return event.pointerType === 'touch' &&
    (scroller.classList.contains('timelinePan') || scroller.classList.contains('androidTimelinePan'));
}

// En el modo móvil el cursor queda fijo en el centro y se mueve desplazando la línea de tiempo.
function cursorCentradoActivo() {
  return document.body.classList.contains('modoMovil');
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
      if (event.button !== 0 || drag || cursorCentradoActivo()) return;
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
    ? [Math.min(0, Math.max(clip.ramp ? 0 : -sourceHandleTime(clip, asset, 'start'), previous - clip.start)), clip.length - minimum]
    : [minimum - clip.length, Math.max(0, Math.min(next - end, clip.ramp ? 0 : sourceHandleTime(clip, asset, 'end')))];
}

function trimmedClip(clip, edge, delta, range) {
  const change = range ? Math.max(range[0], Math.min(range[1], delta)) : delta;
  if (Math.abs(change) <= epsilon) return clip;
  const next = edge === 'start'
    ? { ...clip, start: clip.start + change, length: clip.length - change }
    : { ...clip, length: clip.length + change };
  return fitClipAnimations(cropBlurMovement(clip, clipMotionSlice(clip, next)));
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

  function stopDrag({ keepCapture = false } = {}) {
    if (!drag) return;
    const current = drag;
    drag = null;
    if (activeClipDrag === stopDrag) activeClipDrag = null;
    if (current.frame) cancelAnimationFrame(current.frame);
    current.ghosts?.forEach(ghost => ghost.remove());
    board.classList.remove('dragging');
    $('snapGuide').hidden = true;
    if (!keepCapture && button.hasPointerCapture(current.id)) button.releasePointerCapture(current.id);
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
    if (!guide.hidden) guide.style.left = 'calc(var(--label) + var(--relleno-cursor, 0px) + ' + (snapTime * state.zoom) + 'px)';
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
    if (!ignoreClick || event.detail === 0) {
      chooseClip(clip, event.ctrlKey || event.metaKey || event.shiftKey, { keepPlayhead: cursorCentradoActivo() });
    }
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
      if (Math.hypot(drag.x - drag.originX, drag.y - drag.originY) < clipDragThreshold) return;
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
