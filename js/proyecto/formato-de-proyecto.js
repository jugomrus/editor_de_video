'use strict';

function hasExtendedTransform(clip) {
  const added = value => value && (value.opacity !== undefined && value.opacity !== 1 ||
    value.blur !== undefined && value.blur !== 0 || value.ease !== undefined);
  return added(clip.transform) || clip.cameraKeys?.some(added);
}

function usesProjectV4() {
  return $('exportFrameRate').value !== '30' || state.clips.some(clip => hasExtendedTransform(clip) ||
    clip.animIn || clip.animOut || clip.textAnim || clip.shape || clip.subtitles || clip.chart || clip.field ||
    clip.text && templateNames(clip.text.value).length);
}

function validExtendedClip(clip, asset, trackKind, version, fonts) {
  const generated = [[textAsset, 'text', validClipText], [shapeAsset, 'shape', validClipShape],
    [chartAsset, 'chart', validClipChart], [subtitleAsset, 'subtitles', validClipSubtitles]];
  for (const [type, property, validate] of generated) {
    if (asset.id === type.id ? !validate(clip[property], fonts) : clip[property] !== undefined) return false;
  }
  if (clip.textAnim !== undefined && (asset.id !== textAsset.id || !validTextAnim(clip.textAnim))) return false;
  if (clip.field !== undefined && (trackKind !== 'video' || !['image', 'video'].includes(asset.kind) || !validTemplateField(clip.field))) return false;
  let presetLength = 0;
  for (const key of ['animIn', 'animOut']) {
    const preset = clip[key];
    if (preset === undefined) continue;
    if (trackKind !== 'video' || !validClipAnimation(preset) || (preset.type === 'grow' && !clip.shape)) return false;
    presetLength += preset.duration;
  }
  if (presetLength > clip.length + epsilon) return false;
  return version === 4 || !hasExtendedTransform(clip) && !clip.animIn && !clip.animOut && !clip.textAnim && !clip.field;
}
