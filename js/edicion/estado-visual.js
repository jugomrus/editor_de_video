'use strict';

function clipVisualAt(clip, time, draft) {
  const base = draft ?? compositionTransformAt(clip, time);
  const anim = presetModifier(clip, time);
  const blend = clipCrossfade(clip, time);
  const styleOpacity = clip.text?.opacity ?? clip.shape?.opacity ?? clip.subtitles?.style.opacity ?? 100;
  return {
    ...base, x: base.x + anim.x, y: base.y + anim.y, scale: Math.max(0.001, base.scale * anim.scale),
    rotation: base.rotation + anim.rotation, reveal: clampComposition(anim.reveal, 0, 1),
    grow: clampComposition(anim.grow, 0, 1), blur: Math.max(0, base.blur + anim.blur),
    opacity: clampComposition(base.opacity * anim.opacity * styleOpacity / 100 *
      (blend?.incoming ? blend.progress : 1), 0, 1),
  };
}

function visualBlur(visual, width, height) {
  return visual.blur ? 'blur(' + visual.blur * Math.min(width, height) / 1080 + 'px)' : '';
}

function visualLayerAt(clip, source, width, height, fit, time, draft) {
  const visual = clipVisualAt(clip, time, draft);
  const generated = isGeneratedClip(clip);
  const surface = generated ? generatedSurface(clip, width, height, time, visual) : null;
  const crop = clipCropBounds(clip.crop, source);
  visual.color = clip.color;
  const dimensions = crop ? { videoWidth: crop.w, videoHeight: crop.h } : source;
  const layout = clipLayoutAt(clip, time);
  const box = clipLayoutBox(layout, width, height);
  let placement = visual;
  if (box) fit = layout.preset.startsWith('split') ? 'cover' : 'contain';
  if (clip.brandLogoWidth) {
    const mediaWidth = dimensions?.naturalWidth || dimensions?.videoWidth || width;
    const mediaHeight = dimensions?.naturalHeight || dimensions?.videoHeight || height;
    const logoScale = Math.min((box?.width ?? width) * clip.brandLogoWidth / mediaWidth, (box?.height ?? height) * 0.18 / mediaHeight);
    placement = { ...visual, scale: visual.scale * logoScale };
    fit = 'actual';
  }
  const rect = surface ? textCompositionRect(width, height, surface, visual) :
    compositionRect(box?.width ?? width, box?.height ?? height, dimensions, fit, placement);
  if (box) {
    rect.x += box.x;
    rect.y += box.y;
    rect.cx += box.x;
    rect.cy += box.y;
  }
  return { visual, surface, rect, crop, box };
}
