'use strict';

const snapTolerance = () => 10 / state.zoom;

function timelineSnapPoints(tracks, excluded) {
  if (!$('snapClips').checked) return [];
  const positions = new Set([0, state.time, ...state.markers.map(marker => marker.time)]);
  for (const clip of state.clips) {
    if (tracks.has(clip.track) && !excluded.has(clip.id)) {
      positions.add(clip.start);
      positions.add(endOf(clip));
    }
  }
  return [...positions];
}

function snapOffsets(edges, positions, rawOffset) {
  const candidates = [];
  for (const edge of edges) {
    for (const position of positions) {
      const offset = position - edge;
      const distance = Math.abs(offset - rawOffset);
      if (distance <= snapTolerance()) candidates.push({ offset, distance, position });
    }
  }
  return candidates.sort((a, b) => a.distance - b.distance);
}

function snapClipMove(proposed, originals, rawOffset) {
  const excluded = new Set(originals.map(clip => clip.id));
  const pointsByTrack = new Map();
  const candidates = proposed.flatMap((clip, i) => {
    if (!pointsByTrack.has(clip.track)) {
      pointsByTrack.set(clip.track, timelineSnapPoints(new Set([clip.track]), excluded));
    }
    const original = originals[i];
    return snapOffsets([original.start, endOf(original)], pointsByTrack.get(clip.track), rawOffset);
  });
  for (const { offset, position } of candidates.sort((a, b) => a.distance - b.distance)) {
    const clips = proposed.map((clip, i) => ({ ...clip, start: originals[i].start + offset }));
    if (canMoveClips(clips, originals)) return { clips, snapTime: position };
  }
  return { clips: proposed };
}

function snapClipTrim(clip, targets, edge, rawOffset, range) {
  const tracks = new Set(targets.map(target => target.clip.track));
  const excluded = new Set(targets.map(target => target.clip.id));
  const positions = timelineSnapPoints(tracks, excluded);
  const boundary = edge === 'start' ? clip.start : endOf(clip);
  return snapOffsets([boundary], positions, rawOffset)
    .find(({ offset }) => offset >= range[0] - epsilon && offset <= range[1] + epsilon)?.offset;
}

function snapInsertedClip(asset, track, rawStart, start) {
  const length = assetLength(asset);
  const positions = timelineSnapPoints(new Set([track]), new Set());
  return snapOffsets([0, length], positions, rawStart)
    .find(({ offset }) => canPlace([{ track, start: offset, length }]))?.offset ?? start;
}

function mergedClipIntervals(clips) {
  const intervals = [];
  for (const clip of [...clips].sort((a, b) => a.start - b.start)) {
    const previous = intervals.at(-1);
    if (previous && clip.start <= previous.end + epsilon) previous.end = Math.max(previous.end, endOf(clip));
    else intervals.push({ start: clip.start, end: endOf(clip) });
  }
  return intervals;
}

function planRippleDelete(clips, selection) {
  const intervals = mergedClipIntervals(clips.filter(clip => selection.has(clip.id)));
  const survivors = closeTimelineIntervals(clips.filter(clip => !selection.has(clip.id)), intervals);
  return survivors ? { clips: survivors, time: intervals[0]?.start } : null;
}

function closeTimelineIntervals(clips, intervals) {
  const survivors = [];
  for (const clip of clips) {
    let shift = 0;
    for (const interval of intervals) {
      if (interval.start >= endOf(clip) - epsilon) break;
      if (interval.end > clip.start + epsilon) return null;
      shift += interval.end - interval.start;
    }
    survivors.push(shift ? { ...clip, start: Math.max(0, clip.start - shift) } : clip);
  }
  return survivors;
}

function rippleDeleteSelected() {
  if (busy || !state.selection.size) return;
  const result = planRippleDelete(state.clips, clipSelection(selectedClips()));
  if (!result) {
    notice('Hay clips sin seleccionar que coinciden con el tramo en otras pistas. Divide esos clips en los límites del tramo y selecciona los fragmentos que quieras quitar.');
    return;
  }
  recordEdit();
  state.selection.clear();
  state.time = result.time;
  editClips(result.clips, 'Tramo eliminado. Se han desplazado juntas todas las pistas posteriores.');
}

$('rippleDelete').onclick = rippleDeleteSelected;
