'use strict';

// Miniaturas de la pista principal (la primera pista de vídeo), solo en el modo móvil (como en CapCut).
// - Cada clip con medio vinculado lleva un lienzo que cubre solo la parte visible (más un margen de
//   una ventana a cada lado) con un fotograma cada «alto de pista» píxeles.
// - Caché por (medio, tiempo cuantizado, tamaño): al redibujar, desplazar o hacer zoom no se vuelve a
//   decodificar. El tiempo se cuantiza a potencias de dos de la duración de cada miniatura, así que al
//   cambiar el zoom se reaprovechan fotogramas; mientras llega el exacto se dibuja el más cercano.
// - Generación perezosa: una cola con solo lo que hace falta ahora, un fotograma cada vez y un vídeo
//   oculto por medio (como mucho tres a la vez, con la copia ligera si existe). Las imágenes usan la
//   propia imagen. Los medios sin archivo (pendientes de vincular) y los textos no llevan miniatura.
const cacheMiniaturas = new Map(); // grupo (medio|url|tamaño) → Map(tiempo → lienzo)
const fuentesMiniaturas = new Map(); // medio → { url, media, listo, error }
const limiteCacheMiniaturas = 300, limiteFuentesMiniaturas = 3; // 300 miniaturas a 2x ≈ 13 MB
let totalCacheMiniaturas = 0, colaMiniaturas = [], procesandoMiniaturas = false;
let cuadroMiniaturas = 0, miniaturasSucias = true;
// Generador de fotogramas: (medio, tiempo, tamaño) → lienzo cuadrado o null. Las pruebas lo sustituyen.
let generadorMiniaturas = fotogramaDeMedio;
const estadisticaMiniaturas = { pedidos: 0, dibujos: 0 };

function fijarGeneradorMiniaturas(funcion = null) {
  generadorMiniaturas = funcion ?? fotogramaDeMedio;
  vaciarMiniaturas();
}

// Medio del proyecto por su id (las pruebas lo usan para simular un archivo vinculado).
function medioDeMiniaturas(id) {
  return assetOf(id);
}

function vaciarMiniaturas() {
  cacheMiniaturas.clear();
  totalCacheMiniaturas = 0;
  colaMiniaturas = [];
  for (const fuente of fuentesMiniaturas.values()) liberarFuenteMiniatura(fuente);
  fuentesMiniaturas.clear();
  miniaturasSucias = true;
}

function liberarFuenteMiniatura(fuente) {
  if (!(fuente.media instanceof HTMLVideoElement)) return;
  fuente.media.removeAttribute('src');
  fuente.media.load();
}

function esperarMedio(media, evento, listo, espera = 5000) {
  if (listo()) return Promise.resolve();
  return new Promise((resolver, rechazar) => {
    const fin = error => {
      clearTimeout(reloj);
      media.removeEventListener(evento, bien);
      media.removeEventListener('error', mal);
      error ? rechazar(error) : resolver();
    };
    const bien = () => fin(), mal = () => fin(new Error('No se pudo leer el medio.'));
    const reloj = setTimeout(() => fin(new Error('El medio tarda demasiado.')), espera);
    media.addEventListener(evento, bien);
    media.addEventListener('error', mal);
  });
}

function fuenteMiniatura(asset) {
  let fuente = fuentesMiniaturas.get(asset.id);
  if (fuente?.url === asset.url) {
    fuentesMiniaturas.delete(asset.id);
    fuentesMiniaturas.set(asset.id, fuente);
    return fuente;
  }
  if (fuente) liberarFuenteMiniatura(fuente);
  if (asset.kind === 'image') {
    const media = new Image();
    media.src = asset.url;
    fuente = { url: asset.url, media, listo: media.decode() };
  } else {
    const media = document.createElement('video');
    Object.assign(media, { muted: true, playsInline: true, preload: 'auto', src: proxyFor(asset)?.url ?? asset.url });
    fuente = { url: asset.url, media, listo: esperarMedio(media, 'loadeddata', () => media.readyState >= 2) };
  }
  fuente.listo.catch(() => { fuente.error = true; });
  fuentesMiniaturas.set(asset.id, fuente);
  for (const [clave, vieja] of fuentesMiniaturas) {
    if (fuentesMiniaturas.size <= limiteFuentesMiniaturas) break;
    liberarFuenteMiniatura(vieja);
    fuentesMiniaturas.delete(clave);
  }
  return fuente;
}

// Fotograma real: busca el tiempo en el vídeo oculto del medio y lo recorta al centro en un cuadrado.
async function fotogramaDeMedio(asset, tiempo, tamano) {
  const fuente = fuenteMiniatura(asset);
  if (fuente.error) return null;
  await fuente.listo;
  const media = fuente.media;
  if (media instanceof HTMLVideoElement && Math.abs(media.currentTime - tiempo) > 0.001) {
    media.currentTime = tiempo;
    await esperarMedio(media, 'seeked', () => false);
  }
  const ancho = media.videoWidth || media.naturalWidth, alto = media.videoHeight || media.naturalHeight;
  if (!ancho || !alto) return null;
  const lado = Math.min(ancho, alto);
  const lienzo = document.createElement('canvas');
  lienzo.width = lienzo.height = tamano;
  lienzo.getContext('2d').drawImage(media, (ancho - lado) / 2, (alto - lado) / 2, lado, lado, 0, 0, tamano, tamano);
  return lienzo;
}

function guardarMiniatura(grupo, tiempo, lienzo) {
  if (!cacheMiniaturas.has(grupo)) cacheMiniaturas.set(grupo, new Map());
  cacheMiniaturas.get(grupo).set(tiempo, lienzo);
  totalCacheMiniaturas++;
  for (const [clave, tiempos] of cacheMiniaturas) {
    if (totalCacheMiniaturas <= limiteCacheMiniaturas) break;
    for (const viejo of tiempos.keys()) {
      if (totalCacheMiniaturas <= limiteCacheMiniaturas) break;
      tiempos.delete(viejo);
      totalCacheMiniaturas--;
    }
    if (!tiempos.size) cacheMiniaturas.delete(clave);
  }
}

// El exacto si está en caché; si no, el más cercano del mismo medio y tamaño (solo para mostrar).
function miniaturaEnCache(grupo, tiempo) {
  const tiempos = cacheMiniaturas.get(grupo);
  if (!tiempos) return { lienzo: null, exacta: false };
  if (tiempos.has(tiempo)) return { lienzo: tiempos.get(tiempo), exacta: true };
  let mejor = null, distancia = Infinity;
  for (const [otro, lienzo] of tiempos) {
    if (lienzo && Math.abs(otro - tiempo) < distancia) { mejor = lienzo; distancia = Math.abs(otro - tiempo); }
  }
  return { lienzo: mejor, exacta: false };
}

async function procesarColaMiniaturas() {
  if (procesandoMiniaturas) return;
  procesandoMiniaturas = true;
  try {
    while (colaMiniaturas.length && modoMovilActivo) {
      const { grupo, tiempo, asset, tamano } = colaMiniaturas.shift();
      if (cacheMiniaturas.get(grupo)?.has(tiempo) || fuentesMiniaturas.get(asset.id)?.error) continue;
      estadisticaMiniaturas.pedidos++;
      let lienzo = null;
      try { lienzo = await generadorMiniaturas(asset, tiempo, tamano); } catch {}
      // Un fallo también se guarda (sin lienzo) para no pedirlo una y otra vez.
      guardarMiniatura(grupo, tiempo, lienzo ?? null);
      miniaturasSucias = true;
      programarMiniaturas();
    }
  } finally { procesandoMiniaturas = false; }
}

function pistaPrincipalMovil() {
  return state.tracks.findIndex(track => track.kind === 'video');
}

function clipConMiniaturas(clip) {
  if (!clip || isGeneratedClip(clip)) return null;
  const asset = assetOf(clip.asset);
  return asset?.url && (asset.kind === 'video' || asset.kind === 'image') ? asset : null;
}

function dibujarMiniaturasClip(boton, clip, asset, vista, faltan) {
  let lienzo = boton.querySelector('canvas.miniaturasClip');
  if (!lienzo) {
    lienzo = element('canvas', 'miniaturasClip');
    lienzo.setAttribute('aria-hidden', 'true');
    boton.prepend(lienzo);
  }
  const caja = boton.getBoundingClientRect(), lado = Math.max(16, Math.round(boton.offsetHeight));
  const margen = vista.ancho, inicioVisible = vista.izquierda - caja.left, finVisible = vista.derecha - caja.left;
  const inicio = Math.max(0, Math.floor((inicioVisible - margen) / lado) * lado);
  const fin = Math.min(caja.width, Math.ceil((finVisible + margen) / lado) * lado);
  const dibujado = lienzo.dataset.ventana?.split(',').map(Number);
  if (!miniaturasSucias && dibujado && dibujado[0] <= Math.max(0, inicioVisible) && dibujado[1] >= Math.min(caja.width, finVisible)) return;
  if (fin <= inicio) { lienzo.hidden = true; return; }
  lienzo.hidden = false;
  lienzo.dataset.ventana = inicio + ',' + fin;
  const ppp = Math.min(2, devicePixelRatio || 1), tamano = Math.round(lado * ppp);
  const ancho = Math.round((fin - inicio) * ppp);
  if (lienzo.width !== ancho) lienzo.width = ancho;
  if (lienzo.height !== tamano) lienzo.height = tamano;
  lienzo.style.left = inicio - boton.clientLeft + 'px';
  lienzo.style.width = fin - inicio + 'px';
  const ctx = lienzo.getContext('2d');
  ctx.clearRect(0, 0, ancho, tamano);
  const grupo = asset.id + '|' + asset.url + '|' + tamano;
  const tramo = lado / state.zoom;
  const paso = asset.kind === 'image' ? 0 : 2 ** Math.max(-3, Math.floor(Math.log2(tramo)));
  const limite = Math.max(0, (asset.duration || 0) - 0.05);
  const centro = (vista.izquierda + vista.derecha) / 2 - caja.left;
  estadisticaMiniaturas.dibujos++;
  for (let x = inicio; x < fin; x += lado) {
    let tiempo = 0;
    if (paso) {
      const enLinea = Math.min(endOf(clip) - 0.001, clip.start + (x + lado / 2) / state.zoom);
      tiempo = Math.min(limite, Math.max(0, Math.round(visualSourceTime(clip, enLinea) / paso) * paso));
    }
    const { lienzo: imagen, exacta } = miniaturaEnCache(grupo, tiempo);
    if (imagen) ctx.drawImage(imagen, Math.round((x - inicio) * ppp), 0, tamano, tamano);
    if (!exacta && !(cacheMiniaturas.get(grupo)?.has(tiempo))) {
      faltan.set(grupo + '@' + tiempo, { grupo, tiempo, asset, tamano, distancia: Math.abs(x + lado / 2 - centro) });
    }
  }
}

function actualizarMiniaturas() {
  cuadroMiniaturas = 0;
  const board = $('board');
  const lienzos = board.querySelectorAll('canvas.miniaturasClip');
  if (!modoMovilActivo) {
    lienzos.forEach(lienzo => lienzo.remove());
    colaMiniaturas = [];
    return;
  }
  const principal = pistaPrincipalMovil();
  const carril = board.querySelector('.lane[data-track="' + principal + '"]');
  if (!carril) return;
  const scroller = $('scroller'), caja = scroller.getBoundingClientRect();
  const etiqueta = board.querySelector('[data-track-label]')?.offsetWidth ?? 0;
  const vista = { izquierda: caja.left + etiqueta, derecha: caja.left + scroller.clientWidth };
  vista.ancho = vista.derecha - vista.izquierda;
  const faltan = new Map();
  for (const boton of carril.querySelectorAll('button.clip')) {
    const clip = state.clips.find(item => item.id === boton.dataset.clip), asset = clipConMiniaturas(clip);
    if (asset) dibujarMiniaturasClip(boton, clip, asset, vista, faltan);
    else boton.querySelector('canvas.miniaturasClip')?.remove();
  }
  miniaturasSucias = false;
  colaMiniaturas = [...faltan.values()].sort((a, b) => a.distancia - b.distancia);
  if (colaMiniaturas.length) procesarColaMiniaturas();
}

function programarMiniaturas() {
  if (!cuadroMiniaturas) cuadroMiniaturas = requestAnimationFrame(actualizarMiniaturas);
}

// Tras cada redibujado de la línea de tiempo (microtarea, antes de pintar): sin parpadeo.
new MutationObserver(() => {
  miniaturasSucias = true;
  if (modoMovilActivo) actualizarMiniaturas();
}).observe($('board'), { childList: true });
$('scroller').addEventListener('scroll', () => { if (modoMovilActivo) programarMiniaturas(); }, { passive: true });
addEventListener('resize', () => { miniaturasSucias = true; if (modoMovilActivo) programarMiniaturas(); });
document.addEventListener('modomovil', event => {
  if (!event.detail) vaciarMiniaturas();
  miniaturasSucias = true;
  programarMiniaturas();
});
