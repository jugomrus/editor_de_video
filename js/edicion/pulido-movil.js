'use strict';

// Pulido del modo móvil (solo con la clase modoMovil; en PC no cambia nada):
// - Pistas secundarias plegadas: las pistas distintas de la principal (la primera de vídeo) se ven
//   como barras finas; la pista activa (la del clip elegido o la de la etiqueta tocada) se amplía.
// - Separador arrastrable entre la vista previa y la línea de tiempo (en vertical), guardado en
//   localStorage; doble toque (o Intro) lo restablece.
// - Vibración breve al encajar con el imán y al dividir.
const claveAltoVista = 'editor-movil-alto-vista';
const altoVistaMinimo = 0.2, altoVistaMaximo = 0.6, altoVistaInicial = 0.38;
const altoControlesVista = 84; // cabecera y transporte de la vista previa (ver --stage-height en movil.css)

function vibrarMovil() {
  if (modoMovilActivo && typeof navigator.vibrate === 'function') {
    try { navigator.vibrate(10); } catch {}
  }
}

// Pistas plegadas
function plegarPistasMovil() {
  const principal = pistaPrincipalMovil();
  for (const carril of $('board').querySelectorAll('.lane[data-track]')) {
    const indice = Number(carril.dataset.track);
    const esPrincipal = modoMovilActivo && indice === principal;
    const ampliada = modoMovilActivo && !esPrincipal && indice === state.active;
    carril.classList.toggle('pistaPrincipal', esPrincipal);
    carril.classList.toggle('pistaAmpliada', ampliada);
    carril.classList.toggle('pistaPlegada', modoMovilActivo && !esPrincipal && !ampliada);
  }
}
const actualizarEtiquetasSinPlegar = updateTrackLabels;
updateTrackLabels = function () {
  actualizarEtiquetasSinPlegar();
  plegarPistasMovil();
};

// Separador entre la vista previa y la línea de tiempo
const separadorVista = element('div', 'separadorVista');
separadorVista.tabIndex = 0;
separadorVista.title = 'Arrastra para cambiar el alto de la vista previa; doble toque para restablecerlo';
separadorVista.setAttribute('role', 'separator');
separadorVista.setAttribute('aria-orientation', 'horizontal');
separadorVista.setAttribute('aria-label', 'Alto de la vista previa');
separadorVista.setAttribute('aria-valuemin', String(altoVistaMinimo * 100));
separadorVista.setAttribute('aria-valuemax', String(altoVistaMaximo * 100));
separadorVista.append(element('span', 'asaSeparador'));
let arrastreSeparador = null, ultimoToqueSeparador = 0;

function leerAltoVista() {
  let valor = NaN;
  try { valor = Number(localStorage.getItem(claveAltoVista)); } catch {}
  return valor >= altoVistaMinimo && valor <= altoVistaMaximo ? valor : null;
}

// fraccion: parte del alto de la ventana (dvh / 100) o null para el valor inicial.
function fijarAltoVista(fraccion, guardar = true) {
  if (fraccion === null) {
    document.body.style.removeProperty('--alto-vista');
    if (guardar) try { localStorage.removeItem(claveAltoVista); } catch {}
  } else {
    fraccion = Math.min(altoVistaMaximo, Math.max(altoVistaMinimo, fraccion));
    document.body.style.setProperty('--alto-vista', (fraccion * 100).toFixed(2) + 'dvh');
    if (guardar) try { localStorage.setItem(claveAltoVista, fraccion.toFixed(4)); } catch {}
  }
  const actual = Math.round((fraccion ?? altoVistaInicial) * 100);
  separadorVista.setAttribute('aria-valuenow', String(actual));
  separadorVista.setAttribute('aria-valuetext', 'Vista previa al ' + actual + ' % del alto');
}

function altoVistaActual() {
  return ($('previewStage').offsetHeight + altoControlesVista) / innerHeight;
}

separadorVista.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  event.preventDefault();
  try { separadorVista.setPointerCapture(event.pointerId); } catch { /* Los eventos simulados no tienen captura. */ }
  arrastreSeparador = { id: event.pointerId, y: event.clientY, inicio: altoVistaActual(), movido: false };
  separadorVista.classList.add('arrastrando');
});
separadorVista.addEventListener('pointermove', event => {
  if (arrastreSeparador?.id !== event.pointerId) return;
  const desplazamiento = event.clientY - arrastreSeparador.y;
  if (!arrastreSeparador.movido && Math.abs(desplazamiento) < 4) return;
  arrastreSeparador.movido = true;
  fijarAltoVista(arrastreSeparador.inicio + desplazamiento / innerHeight, false);
});
function terminarSeparador(event) {
  if (arrastreSeparador?.id !== event.pointerId) return;
  const { movido } = arrastreSeparador;
  arrastreSeparador = null;
  separadorVista.classList.remove('arrastrando');
  if (movido) {
    fijarAltoVista(altoVistaActual());
    ultimoToqueSeparador = 0;
  } else if (event.type === 'pointerup') {
    if (event.timeStamp - ultimoToqueSeparador < 350) {
      fijarAltoVista(null);
      ultimoToqueSeparador = 0;
    } else ultimoToqueSeparador = event.timeStamp;
  }
}
for (const tipo of ['pointerup', 'pointercancel']) separadorVista.addEventListener(tipo, terminarSeparador);
separadorVista.addEventListener('keydown', event => {
  const paso = { ArrowUp: -0.02, ArrowDown: 0.02 }[event.key];
  if (paso) fijarAltoVista(altoVistaActual() + paso);
  else if (event.key === 'Enter' || event.key === 'Home') fijarAltoVista(null);
  else return;
  event.preventDefault();
});

// Vibración al encajar con el imán: la guía #snapGuide aparece o cambia de sitio.
// Se vigila solo la guía (se crea de nuevo en cada redibujado de la línea de tiempo).
let encajeAnterior = null;
const guiasVigiladas = new WeakSet();
const vigiaEncaje = new MutationObserver(registros => {
  const guia = registros.at(-1).target;
  const encaje = guia.hidden ? null : guia.style.left;
  if (encaje && encaje !== encajeAnterior) vibrarMovil();
  encajeAnterior = encaje;
});
function vigilarGuiaEncaje() {
  const guia = $('snapGuide');
  if (!guia || guiasVigiladas.has(guia)) return;
  guiasVigiladas.add(guia);
  encajeAnterior = null;
  vigiaEncaje.observe(guia, { attributes: true, attributeFilter: ['hidden', 'style'] });
}
new MutationObserver(vigilarGuiaEncaje).observe($('board'), { childList: true });
vigilarGuiaEncaje();
// Al recortar no hay guía: se vibra cuando el borde encaja en un punto nuevo.
let encajeRecorte;
const encajarRecorteSinVibrar = snapClipTrim;
snapClipTrim = function (...argumentos) {
  const desplazamiento = encajarRecorteSinVibrar.apply(this, argumentos);
  if (desplazamiento !== undefined && desplazamiento !== encajeRecorte) vibrarMovil();
  encajeRecorte = desplazamiento;
  return desplazamiento;
};

// Vibración al dividir (botón, barra contextual o atajo: todos llaman a splitClips).
const dividirSinVibrar = splitClips;
splitClips = function (...argumentos) {
  const habia = state.clips.length;
  const resultado = dividirSinVibrar.apply(this, argumentos);
  if (state.clips.length > habia) vibrarMovil();
  return resultado;
};

function aplicarPulidoMovil(activo) {
  if (activo) {
    document.querySelector('main > .timeline').before(separadorVista);
    fijarAltoVista(leerAltoVista(), false);
  } else {
    separadorVista.remove();
    document.body.style.removeProperty('--alto-vista');
  }
  plegarPistasMovil();
}
document.addEventListener('modomovil', event => aplicarPulidoMovil(event.detail));
aplicarPulidoMovil(modoMovilActivo);
