'use strict';

const thumbnailCache = new WeakMap();
let thumbnailQueue = Promise.resolve();

function assetThumbnail(asset) {
  if (thumbnailCache.has(asset)) return thumbnailCache.get(asset);
  const result = thumbnailQueue.then(async () => {
    const controller = new AbortController();
    const clip = { asset: asset.id, offset: 0, start: 0, length: asset.duration };
    return await withClipFrame(clip, asset, Math.min(1, asset.duration / 3), controller.signal, media => {
      const canvas = element('canvas');
      canvas.width = 160;
      canvas.height = 90;
      const ctx = canvas.getContext('2d');
      const width = media.videoWidth || media.naturalWidth, height = media.videoHeight || media.naturalHeight;
      const scale = Math.min(canvas.width / width, canvas.height / height);
      ctx.drawImage(media, (canvas.width - width * scale) / 2, (canvas.height - height * scale) / 2, width * scale, height * scale);
      return canvas.toDataURL('image/jpeg', 0.75);
    });
  }).catch(() => null);
  thumbnailQueue = result.then(() => {});
  thumbnailCache.set(asset, result);
  return result;
}

function libraryThumbnail(asset, card) {
  const container = element('div', 'libraryThumbnail');
  container.setAttribute('aria-hidden', 'true');
  if (!asset.url || asset.kind === 'audio') {
    container.textContent = asset.kind === 'audio' ? '♫' : '▧';
    return container;
  }
  const img = element('img');
  img.alt = '';
  img.draggable = false;
  container.append(img);
  if (asset.kind === 'image') img.src = asset.url;
  else {
    assetThumbnail(asset).then(url => { if (url && img.isConnected) img.src = url; });
    let preview;
    function stop() {
      if (!preview) return;
      preview.pause();
      preview.removeAttribute('src');
      preview.load();
      preview.remove();
      preview = null;
    }
    card.addEventListener('pointerenter', () => {
      if (preview || busy || !matchMedia('(hover: hover)').matches || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      preview = element('video');
      Object.assign(preview, { src: proxyFor(asset)?.url ?? asset.url, muted: true, playsInline: true, loop: true });
      preview.addEventListener('loadeddata', () => { if (preview) preview.hidden = false; }, { once: true });
      preview.hidden = true;
      container.append(preview);
      preview.play().catch(() => {});
    });
    card.addEventListener('pointerleave', stop);
    card.addEventListener('dragstart', stop);
    libraryPreviews.add(stop);
  }
  return container;
}

const libraryPreviews = new Set();
function stopLibraryPreviews() {
  for (const stop of libraryPreviews) stop();
  libraryPreviews.clear();
}

function visibleLibraryAssets() {
  const query = $('searchLibrary').value.trim().toLocaleLowerCase('es');
  return state.assets.filter(asset => asset.name.toLocaleLowerCase('es').includes(query));
}

$('searchLibrary').addEventListener('input', renderLibrary);
