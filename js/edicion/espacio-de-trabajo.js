'use strict';

const previewPanel = $('previewPanel');
const enlargePreview = $('enlargePreview');
const fullscreenPreview = $('fullscreenPreview');
enlargePreview.onclick = () => {
  const expanded = previewPanel.classList.toggle('previewExpanded');
  enlargePreview.setAttribute('aria-pressed', String(expanded));
  enlargePreview.textContent = expanded ? 'Reducir' : 'Ampliar';
};
function setPreviewFullscreenFallback(active) {
  previewPanel.classList.toggle('previewFullscreenFallback', active);
  fullscreenPreview.textContent = active ? 'Salir de pantalla completa' : 'Pantalla completa';
}
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && previewPanel.classList.contains('previewFullscreenFallback')) {
    event.preventDefault();
    setPreviewFullscreenFallback(false);
    fullscreenPreview.focus();
  }
});
fullscreenPreview.onclick = async () => {
  if (previewPanel.classList.contains('previewFullscreenFallback')) {
    setPreviewFullscreenFallback(false);
    return;
  }
  try {
    if (document.fullscreenElement === previewPanel) await document.exitFullscreen();
    else await previewPanel.requestFullscreen();
  } catch { setPreviewFullscreenFallback(true); }
};
document.addEventListener('fullscreenchange', () => {
  fullscreenPreview.textContent = document.fullscreenElement === previewPanel ? 'Salir de pantalla completa' : 'Pantalla completa';
});

function exactSeconds(value) {
  const match = /^(?:(\d+):([0-5]\d):|(\d+):)?(\d+(?:[.,]\d{1,3})?)$/.exec(value.trim());
  if (!match || ((match[1] || match[3]) && Number(match[4].replace(',', '.')) >= 60)) return NaN;
  return Number(match[1] ?? 0) * 3600 + Number(match[2] ?? match[3] ?? 0) * 60 + Number(match[4].replace(',', '.'));
}

const exactTime = $('exactTime');
exactTime.oninput = () => exactTime.setCustomValidity('');
$('seekExact').onsubmit = event => {
  event.preventDefault();
  const seconds = exactSeconds(exactTime.value);
  if (!Number.isFinite(seconds) || seconds > duration()) {
    exactTime.setCustomValidity('Introduce un tiempo dentro del montaje, en segundos o como mm:ss.mmm.');
    exactTime.reportValidity();
    return;
  }
  const scroller = $('scroller');
  scroller.focus({ preventScroll: true });
  seek(seconds);
  const position = seconds * state.zoom;
  if (position < scroller.scrollLeft || position > scroller.scrollLeft + timelineViewportWidth()) {
    scroller.scrollLeft = Math.max(0, position - timelineViewportWidth() / 2);
  }
};

let timelineFit = true;
// En el modo móvil el zoom ajustado no baja de 30 px/s salvo que se pida «Ajustar a la ventana».
let ajusteAVentanaPedido = false;
const zoomMinimo = 0.005, zoomMaximo = 120, zoomMinimoMovil = 30;
// El deslizador de zoom (0–1000) es logarítmico: cada tramo igual multiplica el zoom por el mismo factor.
function zoomDesdeDeslizador(posicion) {
  const parte = Math.max(0, Math.min(1000, Number(posicion) || 0)) / 1000;
  // Diez cifras significativas: la ida y vuelta de un zoom como 36 vuelve a dar exactamente 36.
  return Number((zoomMinimo * (zoomMaximo / zoomMinimo) ** parte).toPrecision(10));
}
function deslizadorDesdeZoom(zoom) {
  const valor = Math.max(zoomMinimo, Math.min(zoomMaximo, Number(zoom) || zoomMinimo));
  return 1000 * Math.log(valor / zoomMinimo) / Math.log(zoomMaximo / zoomMinimo);
}
function fijarZoomLineaDeTiempo(zoom) {
  const control = $('zoom');
  control.value = deslizadorDesdeZoom(zoom);
  control.dispatchEvent(new Event('input'));
}
function timelineViewportWidth() {
  const scroller = $('scroller');
  const label = parseFloat(getComputedStyle(scroller).getPropertyValue('--label')) || 148;
  return Math.max(1, scroller.clientWidth - label);
}
function updateTimelineScale() {
  const control = $('zoom');
  control.setAttribute('aria-valuetext', zoomLegible(state.zoom));
  if (!timelineFit) return;
  state.zoom = Math.min(120, (timelineViewportWidth() - Math.min(12, timelineViewportWidth() / 2)) / Math.max(15, duration()));
  if (!ajusteAVentanaPedido && document.body.classList.contains('modoMovil')) state.zoom = Math.max(zoomMinimoMovil, state.zoom);
  control.value = deslizadorDesdeZoom(state.zoom);
  control.setAttribute('aria-valuetext', zoomLegible(state.zoom));
}
function zoomLegible(zoom) {
  return String(zoom < 1 ? zoom.toFixed(3) : zoom < 10 ? zoom.toFixed(1) : Math.round(zoom)).replace('.', ',') + ' píxeles por segundo';
}
$('fitTimeline').onclick = () => {
  timelineFit = true;
  ajusteAVentanaPedido = true;
  $('scroller').scrollLeft = 0;
  renderTimeline();
  syncPreview();
};
let lastTimelineWidth;
document.addEventListener('DOMContentLoaded', () => new ResizeObserver(([entry]) => {
  const width = entry.target.clientWidth;
  if (width === lastTimelineWidth || !width) return;
  lastTimelineWidth = width;
  if (timelineFit) {
    renderTimeline();
    syncPreview();
  }
}).observe($('scroller')), { once: true });

const positionDialog = $('positionDialog');
const positionX = $('positionX'), positionY = $('positionY'), positionPreset = $('positionPreset');
const presetPositions = { top: 15, center: 50, lower: 78 };
let positionClip;
$('openPosition').onclick = () => {
  const clip = selectedClips().find(item => kindOf(item) === 'video');
  if (!clip || busy) return;
  if (state.source || state.time < clip.start || state.time >= endOf(clip)) seek(clip.start);
  positionClip = clip;
  const position = compositionTransformAt(clip, state.time);
  positionX.value = Number((position.x * 100).toFixed(4));
  positionY.value = Number((position.y * 100).toFixed(4));
  positionPreset.value = '';
  $('positionHint').textContent = (clipLayoutAt(clip, state.time) ? 'Los porcentajes se miden dentro de la sección asignada.' :
    'Los porcentajes se miden desde la izquierda y desde arriba.') +
    (clip.cameraKeys?.length ? ' El ajuste se guarda como fotograma clave en el cursor.' : '');
  positionDialog.showModal();
};
positionPreset.onchange = () => {
  if (!positionPreset.value) return;
  positionX.value = 50;
  positionY.value = presetPositions[positionPreset.value];
};
positionX.oninput = positionY.oninput = () => { positionPreset.value = ''; };
$('cancelPosition').onclick = () => positionDialog.close();
$('positionForm').onsubmit = event => {
  event.preventDefault();
  const transform = compositionTransformAt(positionClip, state.time);
  transform.x = positionX.valueAsNumber / 100;
  transform.y = positionY.valueAsNumber / 100;
  commitCameraTransform(positionClip, transform);
  positionDialog.close();
};

let endingFade = 0;
const endingFadeDialog = $('endingFadeDialog');
const fadeSeconds = $('endingFadeSeconds');
const previewFade = element('div', 'previewEndingFade');
previewFade.setAttribute('aria-hidden', 'true');
$('previewFrame').append(previewFade);
function finalFadeAt(time, frameRate = outputFrameRate) {
  if (!endingFade) return 0;
  const end = duration();
  const length = Math.min(endingFade, end);
  const lastFrame = (Math.ceil(end * frameRate - epsilon) - 1) / frameRate;
  if (!length || time < end - length) return 0;
  return Math.max(0, Math.min(1, (time - (end - length)) / Math.max(epsilon, lastFrame - (end - length))));
}
$('openEndingFade').onclick = () => {
  if (busy || duration() <= 0) return;
  pause();
  fadeSeconds.value = endingFade || 1;
  $('removeEndingFade').hidden = !endingFade;
  endingFadeDialog.showModal();
};
function setEndingFade(seconds) {
  if (endingFade !== seconds) {
    recordEdit();
    endingFade = seconds;
    updateToolsContext(selectedClips());
    refreshProjectDirty();
    syncPreview();
  }
  endingFadeDialog.close();
}
$('endingFadeForm').onsubmit = event => { event.preventDefault(); setEndingFade(fadeSeconds.valueAsNumber); };
$('removeEndingFade').onclick = () => setEndingFade(0);
$('cancelEndingFade').onclick = () => endingFadeDialog.close();

function formatFrameRate(value) {
  return new Intl.NumberFormat('es-ES', { maximumFractionDigits: 3 }).format(value);
}

async function inspectVideoFrameRate(file) {
  const signature = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  let rate;
  if (signature[0] === 0x1a && signature[1] === 0x45 && signature[2] === 0xdf && signature[3] === 0xa3) {
    const reader = webmReader(file, new AbortController().signal);
    for (let offset = 0; offset < file.size && offset < 1024 * 1024;) {
      const box = await reader.header(offset, file.size);
      if (box.id === webmIds.segment) {
        for (offset = box.data; offset < box.end && offset < 1024 * 1024;) {
          const part = await reader.header(offset, box.end);
          if (part.id === webmIds.cluster || part.unknown) break;
          if (part.id === webmIds.tracks && part.end - part.data <= 65536) {
            for (const track of (await reader.children(part)).filter(child => child.id === webmIds.track)) {
              const fields = await reader.children(track);
              const type = fields.find(child => child.id === webmIds.type);
              const period = fields.find(child => child.id === webmIds.defaultDuration);
              if (type && period && await reader.uint(type) === 1) return sourceFrameRate(1e9 / await reader.uint(period));
            }
            break;
          }
          offset = part.end;
        }
        break;
      }
      offset = box.end;
    }
  } else if (signature.length >= 8) {
    const boxes = await topLevelAudioBoxes(file);
    const movie = boxes.find(box => box.type === 'moov');
    if (!movie || movie.end - movie.data > 24 * 1024 * 1024) return undefined;
    const bytes = new Uint8Array(await file.slice(movie.data, movie.end).arrayBuffer());
    const view = new DataView(bytes.buffer);
    const children = box => box ? mp4Children(bytes, box) : [];
    const find = (box, type) => children(box).find(child => child.type === type);
    for (const track of children({ data: 0, end: bytes.length }).filter(child => child.type === 'trak')) {
      const media = find(track, 'mdia'), handler = find(media, 'hdlr');
      if (!handler || handler.end - handler.data < 12 || view.getUint32(handler.data + 8) !== 0x76696465) continue;
      const header = find(media, 'mdhd'), timing = find(find(find(media, 'minf'), 'stbl'), 'stts');
      if (!header || !timing || timing.end - timing.data < 8 || header.end === header.data) continue;
      const scaleOffset = header.data + (view.getUint8(header.data) === 1 ? 20 : 12);
      if (scaleOffset + 4 > header.end) continue;
      const scale = view.getUint32(scaleOffset), entries = view.getUint32(timing.data + 4);
      if (!entries || entries > 1000000 || timing.data + 8 + entries * 8 > timing.end) continue;
      let frames = 0, ticks = 0;
      for (let index = 0, offset = timing.data + 8; index < entries; index++, offset += 8) {
        const count = view.getUint32(offset);
        frames += count;
        ticks += count * view.getUint32(offset + 4);
      }
      rate = scale * frames / ticks;
      break;
    }
  }
  return sourceFrameRate(rate);
}

// Se guarda la frecuencia real del archivo (16, 23,976…), sin redondear a una estándar: la exportación
// automática la necesita exacta para no repartir los fotogramas con tirones.
function sourceFrameRate(rate) {
  return rate >= 1 && rate <= 240 ? Math.round(rate * 1000) / 1000 : undefined;
}

// Los proyectos guardados antes de este cambio traen la frecuencia ya redondeada (16 fps → 24).
// Se vuelve a leer del archivo una vez por recurso, sin bloquear al usuario.
const exactFrameRateChecks = new WeakMap();
function ensureExactFrameRates() {
  return Promise.all(state.assets.filter(asset => asset.kind === 'video' && asset.file).map(asset => {
    if (!exactFrameRateChecks.has(asset)) {
      exactFrameRateChecks.set(asset, inspectVideoFrameRate(asset.file).then(rate => {
        if (rate) asset.frameRate = rate;
      }).catch(() => {}));
    }
    return exactFrameRateChecks.get(asset);
  }));
}

async function readFileMedia(file, url) {
  const media = await readMedia(url);
  if (media.kind === 'video') {
    const frameRate = await inspectVideoFrameRate(file).catch(() => undefined);
    if (frameRate) media.frameRate = frameRate;
  }
  return media;
}

function confirmMontageExtension(end) {
  const dialog = $('extendMontageDialog');
  if (dialog.open) return Promise.resolve(false);
  pause();
  $('extendMontageMessage').textContent = 'El montaje pasará de ' + previewClockText(duration()) +
    ' a ' + previewClockText(end) + '.';
  dialog.returnValue = 'cancel';
  dialog.showModal();
  return new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'apply'), { once: true }));
}

function addStandaloneAudio(asset) {
  if (busy) return;
  const videoEnd = state.clips.reduce((end, clip) => {
    const source = assetOf(clip.asset);
    return kindOf(clip) === 'video' && ['video', 'image'].includes(source?.kind) ? Math.max(end, endOf(clip)) : end;
  }, 0);
  const length = assetLength(asset);
  const add = amount => insertClip(asset.id, -1, 0, { length: amount, standaloneAudio: true });
  if (!videoEnd || length <= videoEnd + epsilon) { add(length); return; }

  pause();
  syncPreview();
  const dialog = makeEditorDialog('Añadir audio al inicio');
  const form = dialog.querySelector('form');
  form.append(element('p', '', 'El audio se añadirá en una pista propia. Dura ' +
    previewClockText(length) + ' y el vídeo termina en ' + previewClockText(videoEnd) + '.'));
  const setting = element('label', 'actions');
  const trim = element('input');
  Object.assign(trim, { type: 'checkbox', checked: true });
  setting.append(trim, element('span', '', 'Ajustar a la duración del vídeo'));
  const actions = element('div', 'actions');
  actions.append(effectAction('Cancelar', () => dialog.close()), element('button', 'primary', 'Añadir audio'));
  form.append(setting, actions);
  form.onsubmit = event => {
    event.preventDefault();
    dialog.close();
    add(trim.checked ? videoEnd : length);
  };
  dialog.showModal();
}
