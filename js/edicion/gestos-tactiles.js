'use strict';

// Gestos táctiles de la línea de tiempo, comunes a la web y a Android (sin nativeEditor):
// - Modo móvil: modo DESPLAZAR por defecto (clase timelinePan en #scroller). Deslizar sobre clips o
//   regla recorre la línea de tiempo sin mover clips y tocar selecciona. «Editar» pasa al modo EDITAR
//   (mover y recortar como en PC) y «Listo» vuelve a desplazar.
// - Pulsación larga sobre un clip (la detecta seleccion-tactil.js): sin otros clips seleccionados entra
//   en el modo editar con ese clip; si ya hay otros seleccionados, lo añade o lo quita de la selección.
// - Pellizco con dos dedos: zoom anclado al cursor central en el modo móvil (como en CapCut) y, sin
//   cursor centrado, al punto medio entre los dedos.
// - Modo móvil: cursor fijo en el centro. Desplazar mueve el tiempo y al reproducir se desplaza la línea.
const lineaTactil = $('scroller');
let pellizco = null, puntoPellizco = null, cuadroPellizco = 0;
let desplazamientoPropio = null, cuadroDesplazamiento = 0, esperaSeleccionTactil = 0;

const botonEditarClips = makeButton('Editar', () => fijarModoEdicion(lineaTactil.classList.contains('timelinePan')), 'botonEditarClips');
botonEditarClips.type = 'button';
botonEditarClips.hidden = true;
botonEditarClips.setAttribute('aria-pressed', 'false');
$('undo').before(botonEditarClips);

function modoEdicionTactil() {
  return cursorCentradoActivo() && !lineaTactil.classList.contains('timelinePan');
}

function fijarModoEdicion(editando) {
  cancelClipDrag();
  const movil = cursorCentradoActivo();
  editando = movil && editando;
  lineaTactil.classList.toggle('timelinePan', movil && !editando);
  botonEditarClips.setAttribute('aria-pressed', String(editando));
  botonEditarClips.textContent = editando ? 'Listo' : 'Editar';
  botonEditarClips.title = editando ? 'Volver a desplazar la línea de tiempo con el dedo' :
    'Mover y recortar clips con el dedo (también con una pulsación larga sobre un clip)';
}

// Decide qué hace la pulsación larga sobre un clip. Devuelve true si entra en el modo editar;
// con false, seleccion-tactil.js alterna el clip en la selección como siempre.
function pulsacionLargaParaEditar(clip) {
  if (!cursorCentradoActivo() || modoEdicionTactil()) return false;
  const propias = clipSelection([clip]);
  if ([...state.selection].some(id => !propias.has(id))) return false;
  chooseClip(clip, false, { keepPlayhead: true });
  fijarModoEdicion(true);
  notice('Modo editar: arrastra el clip para moverlo o sus extremos para recortarlo. Pulsa «Listo» para volver a desplazar.');
  return true;
}

// Relleno de media ventana a cada lado para que el principio y el final lleguen al cursor central.
function ajustarRellenoCursor() {
  if (!cursorCentradoActivo()) {
    lineaTactil.style.removeProperty('--relleno-cursor');
    return;
  }
  const relleno = timelineViewportWidth() / 2 + 'px';
  if (lineaTactil.style.getPropertyValue('--relleno-cursor') !== relleno) lineaTactil.style.setProperty('--relleno-cursor', relleno);
}

// Con el cursor centrado, el tiempo t queda en el centro cuando scrollLeft = t · zoom.
function alinearCursorCentrado() {
  if (!cursorCentradoActivo() || pellizco || cuadroDesplazamiento) return;
  ajustarRellenoCursor();
  const destino = state.time * state.zoom;
  if (Math.abs(lineaTactil.scrollLeft - destino) < 0.5) return;
  lineaTactil.scrollLeft = destino;
  desplazamientoPropio = lineaTactil.scrollLeft;
}

function tiempoBajoCursorCentral() {
  return Math.max(0, lineaTactil.scrollLeft / state.zoom);
}

function seguirDesplazamiento() {
  cuadroDesplazamiento = 0;
  if (!cursorCentradoActivo()) return;
  const tiempo = tiempoBajoCursorCentral();
  if (Math.abs(tiempo - state.time) * state.zoom < 0.5) return;
  seek(tiempo, false);
  clearTimeout(esperaSeleccionTactil);
  esperaSeleccionTactil = setTimeout(updateSelection, 150);
}

lineaTactil.addEventListener('scroll', () => {
  if (!cursorCentradoActivo()) return;
  if (desplazamientoPropio !== null && Math.abs(lineaTactil.scrollLeft - desplazamientoPropio) < 1) return;
  desplazamientoPropio = null;
  if (!cuadroDesplazamiento) cuadroDesplazamiento = requestAnimationFrame(seguirDesplazamiento);
}, { passive: true });

// Tocar la regla lleva ese tiempo al cursor central (la regla nunca arrastra el cursor en el móvil).
lineaTactil.addEventListener('click', event => {
  if (!cursorCentradoActivo()) return;
  const regla = event.target.closest('.ruler');
  if (!regla || event.target.closest('button')) return;
  seek(Math.max(0, (event.clientX - regla.getBoundingClientRect().left) / state.zoom));
});

function coordenadasPellizco(toques) {
  const [uno, otro] = toques;
  return {
    distancia: Math.hypot(uno.clientX - otro.clientX, uno.clientY - otro.clientY),
    x: (uno.clientX + otro.clientX) / 2,
  };
}

// Al cambiar el zoom se redibuja la línea de tiempo y el elemento donde empezó cada dedo sale del
// documento; sus eventos táctiles ya no llegan a #scroller, así que se escuchan en esos elementos.
const tiposPellizco = ['touchmove', 'touchend', 'touchcancel'];
const eventosPellizco = new WeakSet();
let destinosPellizco = [];

function escucharDestinosPellizco(toques) {
  for (const destino of new Set([...toques].map(toque => toque.target))) {
    if (destinosPellizco.includes(destino)) continue;
    destinosPellizco.push(destino);
    for (const tipo of tiposPellizco) destino.addEventListener(tipo, eventoPellizco, { passive: false });
  }
}

function terminarPellizco(aplicar) {
  if (cuadroPellizco) cancelAnimationFrame(cuadroPellizco);
  cuadroPellizco = 0;
  if (aplicar) aplicarPellizco();
  pellizco = puntoPellizco = null;
  for (const destino of destinosPellizco.splice(0)) {
    for (const tipo of tiposPellizco) destino.removeEventListener(tipo, eventoPellizco);
  }
  seguirDesplazamiento();
}

lineaTactil.addEventListener('touchstart', event => {
  if (event.touches.length !== 2) return;
  if (event.cancelable) event.preventDefault();
  cancelClipDrag();
  if (pellizco) terminarPellizco(false);
  const punto = coordenadasPellizco(event.touches);
  const regla = $('board').querySelector('.ruler');
  if (punto.distancia < 1 || !regla) return;
  // La posición en pantalla del tiempo 0 es base − scrollLeft, aunque se redibuje la línea de tiempo.
  const base = regla.getBoundingClientRect().left + lineaTactil.scrollLeft;
  const centrado = cursorCentradoActivo();
  pellizco = { ...punto, base, centrado, zoom: state.zoom,
    tiempo: centrado ? state.time : (punto.x - base + lineaTactil.scrollLeft) / state.zoom };
  puntoPellizco = null;
  escucharDestinosPellizco(event.touches);
}, { passive: false });

function aplicarPellizco() {
  cuadroPellizco = 0;
  if (!pellizco || !puntoPellizco) return;
  fijarZoomLineaDeTiempo(pellizco.zoom * puntoPellizco.distancia / pellizco.distancia);
  // Con el cursor centrado, el tiempo t queda en el centro cuando scrollLeft = t · zoom.
  lineaTactil.scrollLeft = pellizco.centrado ? pellizco.tiempo * state.zoom :
    pellizco.base + pellizco.tiempo * state.zoom - puntoPellizco.x;
  puntoPellizco = null;
}

function eventoPellizco(event) {
  if (!pellizco || eventosPellizco.has(event)) return;
  eventosPellizco.add(event);
  if (event.type !== 'touchmove') {
    if (event.touches.length !== 2) terminarPellizco(event.type === 'touchend');
    return;
  }
  if (event.touches.length !== 2) return;
  if (event.cancelable) event.preventDefault();
  puntoPellizco = coordenadasPellizco(event.touches);
  if (!cuadroPellizco) cuadroPellizco = requestAnimationFrame(aplicarPellizco);
}

function aplicarGestosMovil(activo) {
  botonEditarClips.hidden = !activo;
  fijarModoEdicion(false);
  ajustarRellenoCursor();
}
document.addEventListener('modomovil', event => aplicarGestosMovil(event.detail));
aplicarGestosMovil(cursorCentradoActivo());
new ResizeObserver(() => {
  if (!cursorCentradoActivo()) return;
  ajustarRellenoCursor();
  alinearCursorCentrado();
}).observe(lineaTactil);
