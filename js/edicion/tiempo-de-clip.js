'use strict';

function clipPlaybackRate(clip, time) {
  if (!clip.ramp) return clipRate(clip);
  const progress = Math.min(1, Math.max(0, (time - clip.start) / clip.length));
  return clip.ramp.from + (clip.ramp.to - clip.ramp.from) * progress;
}

function sourceTravel(clip, elapsed) {
  if (!clip.ramp) return elapsed * clipRate(clip);
  const { from, to } = clip.ramp;
  if (elapsed <= 0) return elapsed * from;
  if (elapsed >= clip.length) return clipSourceLength(clip) + (elapsed - clip.length) * to;
  return elapsed * (from + (to - from) * elapsed / (2 * clip.length));
}

function clipSourceTime(clip, time) {
  const distance = sourceTravel(clip, time - clip.start);
  return clip.offset + (clip.reverse ? clipSourceLength(clip) - distance : distance);
}

function visualSourceTime(clip, time) {
  const source = clipSourceTime(clip, time);
  if (!clip.reverse) return Math.max(0, source);
  const fps = assetOf(clip.asset)?.frameRate ?? outputFrameRate;
  const halfFrame = Math.min(0.5 / fps, clipSourceLength(clip) / 2);
  return Math.max(0, source - halfFrame);
}

function clipTimelineTime(clip, time) {
  let travel = time - clip.offset;
  if (clip.reverse) travel = clipSourceLength(clip) - travel;
  if (!clip.ramp) return clip.start + travel / clipRate(clip);
  const { from, to } = clip.ramp;
  const length = clipSourceLength(clip);
  if (travel <= 0) return clip.start + travel / from;
  if (travel >= length) return endOf(clip) + (travel - length) / to;
  const slope = (to - from) / clip.length;
  return clip.start + 2 * travel / (from + Math.sqrt(from * from + 2 * slope * travel));
}

function clipMotionSlice(clip, next) {
  const first = clipSourceTime(clip, next.start), last = clipSourceTime(clip, endOf(next));
  next.offset = Math.max(0, Math.min(first, last));
  if (clip.ramp) {
    const from = clipPlaybackRate(clip, next.start), to = clipPlaybackRate(clip, endOf(next));
    next.rate = (from + to) / 2;
    next.ramp = { from, to };
  }
  sliceClipLayout(clip, next);
  return next;
}

function sourceHandleTime(clip, asset, edge) {
  const before = edge === 'start';
  const endpoint = before === Boolean(clip.reverse) ? asset.duration : 0;
  const time = clipTimelineTime(clip, endpoint);
  return Math.max(0, before ? clip.start - time : time - endOf(clip));
}

function validClipMotion(clip, asset, trackKind) {
  const validSpeed = rate => Number.isFinite(rate) && rate >= minimumClipRate && rate <= maximumClipRate;
  return (clip.reverse === undefined || (clip.reverse === true && asset.kind === 'video' &&
    trackKind === 'video' && !clip.linkId)) &&
    (clip.ramp === undefined || (clip.ramp && !isStillKind(asset.kind) &&
      validSpeed(clip.ramp.from) && validSpeed(clip.ramp.to) &&
      Math.abs(clipRate(clip) - (clip.ramp.from + clip.ramp.to) / 2) < epsilon));
}
