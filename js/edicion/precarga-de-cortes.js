'use strict';

// Con la vista previa detenida, los clips de vídeo vecinos de un corte se cargan ocultos y ya
// colocados en el fotograma al que se llegará con las flechas. Sin esto, al cruzar el corte el
// navegador tiene que abrir el otro archivo y decodificar desde el fotograma clave anterior,
// y mientras tanto la vista previa se queda en negro.
const cutPreloadWindow = 2;

function firstPreviewFrameTime(range) {
  return Math.min(range.end, Math.ceil(range.start * outputFrameRate - epsilon) / outputFrameRate);
}

function lastPreviewFrameTime(range) {
  return Math.max(range.start, (Math.ceil(range.end * outputFrameRate - epsilon) - 1) / outputFrameRate);
}

// Devuelve, por pista, el clip anterior y el siguiente cercanos al cursor, con el instante
// de la línea de tiempo en el que conviene dejarlos preparados.
function cutPreloadClips(current, time, { clips = state.clips, asset: lookup = assetOf, kind = kindOf } = {}) {
  const active = new Set(current.map(clip => clip.id));
  const nearest = new Map();
  for (const clip of clips) {
    if (active.has(clip.id) || kind(clip) !== 'video' || isGeneratedClip(clip)) continue;
    const asset = lookup(clip.asset);
    if (asset?.kind !== 'video' || !asset.url) continue;
    const range = effectClipRange(clip);
    const after = range.start > time;
    const distance = after ? range.start - time : time - range.end;
    if (distance < -epsilon || distance > cutPreloadWindow) continue;
    const key = clip.track + (after ? ':siguiente' : ':anterior');
    if (nearest.has(key) && nearest.get(key).distance <= distance) continue;
    nearest.set(key, { clip, distance, time: after ? firstPreviewFrameTime(range) : lastPreviewFrameTime(range) });
  }
  return [...nearest.values()];
}
