'use strict';

const previewProxies = new Map();
let proxiesEnabled = true;

function proxyFor(asset) {
  return proxiesEnabled && asset?.file ? previewProxies.get(asset.file) : null;
}

function syncProxyStorage() {
  const used = new Set(state.assets.map(asset => asset.file));
  for (const [file, proxy] of previewProxies) {
    if (used.has(file)) continue;
    URL.revokeObjectURL(proxy.url);
    previewProxies.delete(file);
  }
}

function proxyRecordingType() {
  if (typeof MediaRecorder !== 'function' || typeof HTMLCanvasElement.prototype.captureStream !== 'function') return '';
  return ['video/webm;codecs=vp8', 'video/webm'].find(type => MediaRecorder.isTypeSupported(type)) ?? '';
}

async function renderPreviewProxy(asset, controller, progress) {
  const { signal } = controller;
  const mimeType = proxyRecordingType();
  if (!mimeType) throw new Error('Este navegador no permite crear copias WebM.');
  const media = element('video');
  Object.assign(media, { src: asset.url, muted: true, playsInline: true, preload: 'auto' });
  let stream, frame, done;
  const hidden = () => { if (document.hidden) controller.abort(new Error('La copia se interrumpió al ocultar la pestaña.')); };
  document.addEventListener('visibilitychange', hidden);
  try {
    await waitForExportMedia(media, () => media.readyState >= 2, signal, asset.name);
    const scale = Math.min(1, 960 / Math.max(media.videoWidth, media.videoHeight));
    const canvas = element('canvas');
    canvas.width = evenExportSize(media.videoWidth * scale);
    canvas.height = evenExportSize(media.videoHeight * scale);
    const ctx = canvas.getContext('2d');
    const paint = () => ctx.drawImage(media, 0, 0, canvas.width, canvas.height);
    paint();
    stream = canvas.captureStream(30);
    const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 900000 });
    done = recordExport(recorder, signal);
    done.catch(() => {});
    const ended = new Promise((resolve, reject) => {
      media.onended = resolve;
      media.onerror = () => reject(new Error('Error al reproducir el original.'));
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    ended.catch(() => {});
    await media.play();
    const tick = () => {
      if (media.ended || signal.aborted) return;
      paint();
      progress(media.currentTime / asset.duration);
      frame = requestAnimationFrame(tick);
    };
    tick();
    await ended;
    if (recorder.state !== 'inactive') recorder.stop();
    const recorded = await done;
    signal.throwIfAborted();
    const blob = await finalizeWebm(recorded, signal);
    const url = URL.createObjectURL(blob);
    const probe = element('video');
    try {
      probe.src = url;
      await waitForExportMedia(probe, () => probe.readyState >= 1, signal, asset.name);
      if (!Number.isFinite(probe.duration) || Math.abs(probe.duration - asset.duration) > 0.5) {
        throw new Error('La copia no coincide con la duración del original.');
      }
      return { url, bytes: blob.size };
    } catch (error) {
      URL.revokeObjectURL(url);
      throw error;
    } finally {
      probe.removeAttribute('src');
      probe.load();
    }
  } catch (error) {
    controller.abort(error);
    throw error;
  } finally {
    cancelAnimationFrame(frame);
    document.removeEventListener('visibilitychange', hidden);
    stream?.getTracks().forEach(track => track.stop());
    media.pause();
    media.removeAttribute('src');
    media.load();
  }
}

function openProxyManager() {
  if (busy) return;
  closeTool();
  pause();
  syncPreview();
  const dialog = makeEditorDialog('Copias ligeras para la vista previa');
  const form = dialog.querySelector('form');
  form.append(element('p', 'hint', 'Genera copias WebM a 30 fps y hasta 960 px para reproducir con fluidez. La edición fotograma a fotograma, el audio y la exportación usan los originales. Las copias están disponibles durante esta sesión.'));
  const toggle = element('input');
  Object.assign(toggle, { type: 'checkbox', checked: proxiesEnabled });
  const enabled = element('label', 'actions', 'Usar copias durante la reproducción');
  enabled.prepend(toggle);
  toggle.onchange = () => { proxiesEnabled = toggle.checked; syncPreview(true); };
  const items = element('div', 'dialogStack');
  const status = element('p', 'hint');
  status.setAttribute('role', 'status');
  let active, controller;
  const available = state.assets.filter(asset => asset.kind === 'video' && asset.file && asset.url);
  function rows() {
    if (!available.length) items.textContent = 'Importa un vídeo para generar una copia.';
    else items.replaceChildren(...available.map(asset => {
      const row = element('div', 'actions');
      const hasProxy = previewProxies.has(asset.file);
      const generate = effectAction(active === asset ? 'Cancelar' : hasProxy ? 'Eliminar copia' : 'Generar copia', async () => {
        if (active === asset) { controller.abort(); return; }
        if (hasProxy) {
          URL.revokeObjectURL(previewProxies.get(asset.file).url);
          previewProxies.delete(asset.file);
          rows();
          return;
        }
        active = asset;
        controller = new AbortController();
        rows();
        status.textContent = 'Preparando «' + asset.name + '»…';
        try {
          const proxy = await renderPreviewProxy(asset, controller, fraction => {
            status.textContent = 'Generando «' + asset.name + '» · ' + Math.min(99, Math.floor(fraction * 100)) + ' %';
          });
          previewProxies.set(asset.file, proxy);
          status.textContent = 'Copia lista · ' + (proxy.bytes / 1e6).toFixed(1) + ' MB';
        } catch (error) {
          status.textContent = error.name === 'AbortError' ? 'Generación cancelada.' : error.message;
        } finally { active = controller = null; if (dialog.open) rows(); }
      }, 'Gestionar copia de ' + asset.name);
      generate.disabled = Boolean(active && active !== asset) || !proxyRecordingType();
      row.append(element('span', '', asset.name + (hasProxy ? ' · Copia lista' : '')), generate);
      return row;
    }));
  }
  rows();
  form.append(enabled, items, status, effectAction('Cerrar', () => dialog.close()));
  form.onsubmit = event => event.preventDefault();
  dialog.addEventListener('close', () => controller?.abort(), { once: true });
  dialog.showModal();
}

$('manageProxies').onclick = openProxyManager;
