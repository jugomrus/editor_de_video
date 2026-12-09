'use strict';

// Modo móvil: pantalla fija con vista previa y línea de tiempo a la vez, barra
// inferior de herramientas y biblioteca desplegable. En PC no cambia nada.
const consultaMovil = matchMedia('(max-width:760px), (pointer:coarse)');
const claveAyudaMovil = 'editor-movil-ayuda-vista';
const trasladosMovil = [];
let modoMovilActivo = false;
let modoMovilForzado = null;

function botonMovil(texto, clase, accion) {
  const boton = makeButton(texto, accion, clase);
  boton.type = 'button';
  boton.hidden = true;
  return boton;
}

function menuMovil(id, etiqueta) {
  const menu = element('div', 'editorMenu menuMovil');
  menu.id = id;
  menu.popover = 'auto';
  menu.setAttribute('role', 'group');
  menu.setAttribute('aria-label', etiqueta);
  document.body.append(menu);
  return menu;
}

// Coloca un menú emergente junto a su botón, encima si abajo no cabe.
function colocarMenuMovil(boton, menu) {
  if (!menu.matches(':popover-open')) return;
  const rect = boton.getBoundingClientRect();
  const abajo = innerHeight - rect.bottom - 12, arriba = rect.top - 12;
  const encima = menu.scrollHeight > abajo && arriba > abajo;
  menu.style.maxHeight = Math.max(40, encima ? arriba : abajo) + 'px';
  menu.style.left = Math.max(8, Math.min(rect.left, innerWidth - menu.offsetWidth - 8)) + 'px';
  menu.style.top = Math.max(8, encima ? rect.top - menu.offsetHeight - 4 : rect.bottom + 4) + 'px';
}

function enlazarMenuMovil(boton, menu) {
  boton.setAttribute('popovertarget', menu.id);
  boton.setAttribute('aria-haspopup', 'true');
  menu.addEventListener('toggle', () => colocarMenuMovil(boton, menu));
  menu.addEventListener('click', event => {
    const pulsado = event.target.closest('button');
    if (pulsado && !pulsado.classList.contains('menuButton') && pulsado.type !== 'submit') menu.hidePopover();
  });
  addEventListener('resize', () => colocarMenuMovil(boton, menu));
}

const botonMedios = botonMovil('Medios', 'botonMedios', () => abrirBibliotecaMovil(!document.body.classList.contains('bibliotecaAbierta')));
botonMedios.setAttribute('aria-controls', 'libraryPanel');
botonMedios.setAttribute('aria-expanded', 'false');
const botonAnadirMovil = botonMovil('＋ Añadir', 'botonAnadirMovil');
const menuAnadirMovil = menuMovil('menuAnadirMovil', 'Añadir texto, rótulo, forma o gráfico');
enlazarMenuMovil(botonAnadirMovil, menuAnadirMovil);
$('toolMenus').prepend(botonMedios, botonAnadirMovil);

const botonMasMovil = botonMovil('⋯', 'botonMasMovil');
botonMasMovil.title = 'Más opciones de la línea de tiempo';
botonMasMovil.setAttribute('aria-label', 'Más opciones de la línea de tiempo');
const menuMasMovil = menuMovil('menuMasMovil', 'Más opciones de la línea de tiempo');
enlazarMenuMovil(botonMasMovil, menuMasMovil);
$('fitTimeline').after(botonMasMovil);

const cerrarBibliotecaMovil = botonMovil('Cerrar', 'cerrarBiblioteca', () => abrirBibliotecaMovil(false, true));
cerrarBibliotecaMovil.setAttribute('aria-label', 'Cerrar la biblioteca');
$('libraryTitle').after(cerrarBibliotecaMovil);

function abrirBibliotecaMovil(abrir, devolverFoco = false) {
  const abierta = document.body.classList.contains('bibliotecaAbierta');
  if (abrir && !modoMovilActivo) return;
  if (abrir === abierta) return;
  document.body.classList.toggle('bibliotecaAbierta', abrir);
  botonMedios.setAttribute('aria-expanded', String(abrir));
  if (abrir) {
    closeTool();
    $('libraryPanel').querySelector('button:enabled,input')?.focus({ preventScroll: true });
  } else if (devolverFoco) botonMedios.focus({ preventScroll: true });
}

document.addEventListener('pointerdown', event => {
  if (document.body.classList.contains('bibliotecaAbierta') && !$('libraryPanel').contains(event.target) &&
      !botonMedios.contains(event.target) && !event.target.closest('dialog')) abrirBibliotecaMovil(false);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open]') &&
      document.body.classList.contains('bibliotecaAbierta')) {
    event.preventDefault();
    abrirBibliotecaMovil(false, true);
  }
});
$('toolMenus').addEventListener('click', event => {
  if (event.target.closest('button[aria-controls^="tool-"]')) abrirBibliotecaMovil(false);
}, true);

// «Añadir en el cursor»: inserta el medio en la pista activa en la posición del cursor.
function anadirEnCursorMovil(asset) {
  const antes = state.clips.length;
  insertClip(asset.id, trackFor(asset), Math.max(0, state.time));
  if (state.clips.length > antes) abrirBibliotecaMovil(false);
}
function botonesEnCursorMovil() {
  const tarjetas = $('library').querySelectorAll('.asset');
  const medios = visibleLibraryAssets();
  if (tarjetas.length !== medios.length) return;
  tarjetas.forEach((tarjeta, indice) => {
    if (tarjeta.querySelector('.assetAtCursor')) return;
    const asset = medios[indice];
    const boton = makeButton('⤓ En el cursor', () => anadirEnCursorMovil(asset), 'assetAtCursor');
    boton.type = 'button';
    boton.title = 'Añadir en el cursor de la pista activa';
    boton.setAttribute('aria-label', 'Añadir ' + asset.name + ' en el cursor');
    boton.disabled = busy || !asset.url;
    tarjeta.querySelector('.assetRemove')?.before(boton);
  });
}
new MutationObserver(botonesEnCursorMovil).observe($('library'), { childList: true });

// Etiquetas de pista abreviadas (V1, V2, A1); al tocarlas se abre su menú con el nombre completo.
function abreviaturaPista(indice) {
  const pista = state.tracks[indice];
  const numero = /(\d+)\s*$/.exec(pista.name)?.[1] ??
    state.tracks.slice(0, indice + 1).filter(item => item.kind === pista.kind).length;
  return (pista.kind === 'audio' ? 'A' : 'V') + numero;
}
function decorarEtiquetasMovil() {
  if (!modoMovilActivo) return;
  for (const etiqueta of $('board').querySelectorAll('[data-track-label]')) {
    const indice = Number(etiqueta.dataset.trackLabel), pista = state.tracks[indice];
    const boton = etiqueta.querySelector('button'), menu = etiqueta.querySelector('select');
    if (!pista || !boton || !menu || menu.dataset.movil) continue;
    boton.dataset.abrev = abreviaturaPista(indice);
    menu.dataset.movil = '1';
    menu.options[0].text = pista.name + (pista.muted ? ' · Silenciada' : '');
    menu.addEventListener('focus', () => {
      if (state.active === indice) return;
      state.active = indice;
      updateTrackLabels();
      renderLibrary();
    });
  }
}
// Los tiradores de recorte solo se muestran en los clips seleccionados.
function marcarTiradoresMovil() {
  for (const capa of $('board').querySelectorAll('.trimLayer')) {
    const clip = capa.querySelector('.trimHandle')?.dataset.clip;
    capa.classList.toggle('clipElegido', state.selection.has(clip));
  }
}
new MutationObserver(registros => {
  if (registros.some(registro => registro.type === 'childList')) decorarEtiquetasMovil();
  marcarTiradoresMovil();
}).observe($('board'), { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-pressed'] });

function trasladarMovil(nodo, destino) {
  const marcador = document.createComment('modo móvil');
  nodo.before(marcador);
  trasladosMovil.push({ nodo, marcador });
  destino.append(nodo);
}

function mostrarAyudaMovil() {
  let vista = false;
  try { vista = localStorage.getItem(claveAyudaMovil) === '1'; } catch {}
  if (vista) return;
  notice('Desliza para recorrer la línea de tiempo y pellizca para el zoom. Mantén pulsado un clip para moverlo o recortarlo; con otros ya seleccionados, la pulsación larga lo añade o lo quita.');
  try { localStorage.setItem(claveAyudaMovil, '1'); } catch {}
}

function aplicarModoMovil(inicial = false) {
  const activo = modoMovilForzado ?? consultaMovil.matches;
  if (activo === modoMovilActivo) return;
  modoMovilActivo = activo;
  document.body.classList.toggle('modoMovil', activo);
  for (const boton of [botonMedios, botonAnadirMovil, botonMasMovil, cerrarBibliotecaMovil]) boton.hidden = !activo;
  for (const menu of [menuAnadirMovil, menuMasMovil]) if (menu.matches(':popover-open')) menu.hidePopover();
  if (activo) {
    const cabecera = $('addText').parentElement;
    for (const nodo of [...cabecera.children]) trasladarMovil(nodo, menuAnadirMovil);
    for (const id of ['seekExact', 'editTimelineEffects', 'shortcutHelp']) trasladarMovil($(id), menuMasMovil);
    trasladarMovil($('zoom').closest('label'), menuMasMovil);
  } else {
    abrirBibliotecaMovil(false);
    for (const { nodo, marcador } of trasladosMovil.splice(0)) marcador.replaceWith(nodo);
  }
  document.dispatchEvent(new CustomEvent('modomovil', { detail: activo }));
  if (!inicial) { renderTimeline(); syncPreview(); }
  if (activo) mostrarAyudaMovil();
}
aplicarModoMovil(true);
consultaMovil.addEventListener('change', () => aplicarModoMovil());
// Fuerza el modo móvil (true/false) o vuelve a seguir el tamaño y el puntero (null). Lo usan las pruebas.
function activarModoMovil(valor = null) {
  modoMovilForzado = typeof valor === 'boolean' ? valor : null;
  aplicarModoMovil();
}
