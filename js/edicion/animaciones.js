'use strict';

const easings = Object.freeze({
  linear: t => t,
  smooth: t => t * t * (3 - 2 * t),
  easeIn: t => t ** 3,
  easeOut: t => 1 - (1 - t) ** 3,
  easeInOut: t => t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2,
  backOut: t => t === 0 || t === 1 ? t : 1 + 2.70158 * (t - 1) ** 3 + 1.70158 * (t - 1) ** 2,
  spring: t => 1 - Math.exp(-6 * t) * Math.cos(12 * t) * (1 - t),
  hold: t => Number(t >= 1),
});
const easingLabels = {
  linear: 'Lineal', smooth: 'Suave', easeIn: 'Acelerar', easeOut: 'Frenar',
  easeInOut: 'Acelerar y frenar', backOut: 'Pasarse y volver', spring: 'Rebote', hold: 'Mantener',
};
const animationLabels = {
  fade: 'Fundido', slideUp: 'Subir', slideDown: 'Bajar', slideLeft: 'Hacia la izquierda',
  slideRight: 'Hacia la derecha', pop: 'Aparecer con rebote', zoomOut: 'Alejar',
  blurIn: 'Enfocar', rotateIn: 'Girar', wipe: 'Cortinilla', grow: 'Crecer',
};
const animationPresets = {
  fade: p => ({ opacity: p }),
  slideUp: p => ({ y: (1 - p) * 0.15, opacity: p }),
  slideDown: p => ({ y: -(1 - p) * 0.15, opacity: p }),
  slideLeft: p => ({ x: (1 - p) * 0.15, opacity: p }),
  slideRight: p => ({ x: -(1 - p) * 0.15, opacity: p }),
  pop: (p, visibleFraction) => ({ scale: 0.3 + 0.7 * p, opacity: clampComposition(visibleFraction * 4, 0, 1) }),
  zoomOut: p => ({ scale: 1 + 0.4 * (1 - p) }),
  blurIn: p => ({ blur: (1 - p) * 30 }),
  rotateIn: p => ({ rotation: (1 - p) * -15 }),
  wipe: p => ({ reveal: p }),
  grow: p => ({ grow: p }),
};
const validEase = value => Object.hasOwn(easings, value);
function animationProgress(ease, time) { return easings[ease](clampComposition(time, 0, 1)); }
const validClipAnimation = anim => Boolean(anim && Object.hasOwn(animationPresets, anim.type) &&
  Number.isFinite(anim.duration) && anim.duration > 0 && anim.duration <= 10 && validEase(anim.ease));

function presetModifier(clip, time) {
  const combined = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, blur: 0, reveal: 1, grow: 1 };
  const edges = [[clip.animIn, time - clip.start, false], [clip.animOut, endOf(clip) - time, true]];
  for (const [anim, remaining, outgoing] of edges) {
    if (!anim || remaining >= anim.duration) continue;
    const fraction = remaining / anim.duration;
    const progress = outgoing ? 1 - animationProgress(anim.ease, 1 - fraction) : animationProgress(anim.ease, fraction);
    const changes = animationPresets[anim.type](progress, fraction);
    for (const [key, value] of Object.entries(changes)) {
      if (['x', 'y', 'rotation', 'blur'].includes(key)) combined[key] += value;
      else combined[key] *= value;
    }
  }
  return combined;
}

function fitClipAnimations(clip) {
  const total = (clip.animIn?.duration ?? 0) + (clip.animOut?.duration ?? 0);
  if (total <= clip.length) return clip;
  const factor = clip.length / total;
  for (const key of ['animIn', 'animOut']) {
    if (clip[key]) clip[key] = { ...clip[key], duration: clip[key].duration * factor };
  }
  return clip;
}
