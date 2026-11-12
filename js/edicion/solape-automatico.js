'use strict';

const dissolveSeconds = length => length.toLocaleString('es-ES', { maximumFractionDigits: 2 });

function planAutomaticDissolve(cut) {
  const { left, right } = cut;
  const length = Math.min(0.5, Math.floor(Math.min(left.length, right.length) / 1.5 * 100 + epsilon) / 100);
  if (length < minTransitionDuration) return null;

  // Abrir el mismo margen a ambos lados centra el fundido en el corte.
  const margin = length / 2;
  const leftIds = clipSelection([left]), rightIds = clipSelection([right]);
  const trimmed = state.clips.map(clip => {
    if (leftIds.has(clip.id)) return { ...clip, length: clip.length - margin };
    if (rightIds.has(clip.id)) return {
      ...clip, start: clip.start + margin, offset: clip.offset + margin * clipRate(clip), length: clip.length - margin,
    };
    return clip;
  });
  const cutTime = right.start - margin;
  const clips = closeTimelineIntervals(trimmed, [{ start: cutTime, end: right.start + margin }]);
  if (!clips || !canPlace(clips, new Set(), state.tracks, [])) return null;
  const outgoing = clips.find(clip => clip.id === left.id);
  const incoming = clips.find(clip => clip.id === right.id);
  if (transitionLimit(outgoing, incoming, 'dissolve') < length) return null;
  return { clips, cutTime, length };
}
