'use strict';

// Barra contextual inferior del modo móvil (como en CapCut):
// - Sin selección: Medios, ＋ Añadir, Audio, Texto, Transiciones y «Más» con el resto de pestañas.
// - Con un clip (o un vídeo con su audio vinculado): acciones según su tipo.
// - Con varios clips: acciones comunes.
// Solo reutiliza acciones existentes (botones del editor, showToolsTab, duplicateSelection,
// openGeneratedEditor y el modo editar de gestos-tactiles.js). Sus elementos se añaden al entrar en
// el modo móvil y se quitan al salir; los botones originales nunca cambian de sitio.
const barraInferior = $('toolMenus');
const pestanasSinSeleccion = ['tab-audio', 'tab-text', 'tab-transitions'];
const pestanasEnMas = ['tab-montage', 'tab-image', 'tab-animation', 'tab-tracks'];
const iconosBarra = {
  botonMedios: ['▦', 'Medios'], botonAnadirMovil: ['＋', 'Añadir'], 'tab-audio': ['♫', 'Audio'],
  'tab-text': ['T', 'Texto'], 'tab-transitions': ['⧉', 'Transición'],
};
const accionesClipMovil = element('div', 'accionesClip');
accionesClipMovil.setAttribute('role', 'group');
const botonMasBarra = botonMovil('Más herramientas', 'botonMasBarra');
botonMasBarra.hidden = false;
botonMasBarra.dataset.icono = '⋯';
botonMasBarra.dataset.corto = 'Más';
const menuMasBarra = menuMovil('menuMasBarra', 'Más herramientas');
enlazarMenuMovil(botonMasBarra, menuMasBarra);
let firmaBarra = '', accionesBarra = [];

function abrirPanelMovil(pestana, destino) {
  showToolsTab($(pestana));
  if (destino) $(destino)?.scrollIntoView({ block: 'center' });
}

function entrarEnRecorte() {
  fijarModoEdicion(true);
  notice('Arrastra los extremos del clip para recortarlo o el clip para moverlo. Pulsa «Listo» al terminar.');
}

// Cada acción: [texto completo, texto corto, icono, función, ¿desactivada?]
const accionesMovil = {
  dividir: ['Dividir en el cursor', 'Dividir', '✂', () => $('split').click(), () => $('split').disabled],
  recortar: ['Recortar con los tiradores', 'Recortar', '⇹', entrarEnRecorte, () => busy],
  velocidad: ['Duración y velocidad', 'Velocidad', '»', () => $('editClipRate').click(), () => $('editClipRate').disabled],
  volumen: ['Volumen', 'Volumen', '♪', () => abrirPanelMovil('tab-audio', 'clipGainDb'), () => busy],
  fundidos: ['Fundidos de audio', 'Fundidos', '◿', () => abrirPanelMovil('tab-audio', 'audioEffects'), () => busy],
  animacion: ['Animación', 'Animar', '✦', () => abrirPanelMovil('tab-animation'), () => busy],
  imagen: ['Imagen y encuadre', 'Imagen', '▣', () => abrirPanelMovil('tab-image'), () => busy],
  editar: ['Editar texto', 'Editar', 'T', () => openGeneratedEditor(clipPrincipalMovil()), () => busy],
  duplicar: ['Duplicar', 'Duplicar', '⧉', () => duplicateSelection(), () => busy],
  mover: ['Mover a tiempo exacto', 'Mover', '⇥', () => $('moveTimeExact').click(), () => $('moveTimeExact').disabled],
  borrar: ['Borrar', 'Borrar', '✕', () => $('remove').click(), () => $('remove').disabled],
  deseleccionar: ['Deseleccionar', 'Ninguno', '○', () => $('clear').click(), () => $('clear').disabled],
  copiar: ['Copiar', 'Copiar', '⎘', () => $('copy').click(), () => $('copy').disabled],
  cortar: ['Cortar', 'Cortar', '✄', () => $('cut').click(), () => $('cut').disabled],
};
const accionesPorTipo = {
  video: ['dividir', 'recortar', 'velocidad', 'volumen', 'animacion', 'duplicar', 'borrar'],
  imagen: ['dividir', 'recortar', 'imagen', 'animacion', 'duplicar', 'borrar'],
  audio: ['dividir', 'recortar', 'volumen', 'fundidos', 'velocidad', 'borrar'],
  generado: ['editar', 'dividir', 'animacion', 'duplicar', 'borrar'],
  varios: ['borrar', 'deseleccionar', 'mover', 'duplicar'],
};

function clipPrincipalMovil(clips = selectedClips()) {
  return clips.find(clip => kindOf(clip) === 'video') ?? clips[0];
}

// Tipo de la selección: un vídeo con su audio vinculado cuenta como un solo clip.
function tipoSeleccionMovil() {
  const clips = selectedClips();
  if (!clips.length) return null;
  if (new Set(clips.map(clip => clip.linkId ?? clip.id)).size > 1) return 'varios';
  const clip = clipPrincipalMovil(clips);
  if (isGeneratedClip(clip)) return 'generado';
  if (kindOf(clip) === 'audio') return 'audio';
  return assetOf(clip.asset)?.kind === 'image' ? 'imagen' : 'video';
}

function botonAccionMovil(clave) {
  const [texto, corto, icono, accion, apagado] = accionesMovil[clave];
  const boton = makeButton(texto, () => { if (!apagado()) accion(); }, 'accionMovil');
  boton.type = 'button';
  boton.dataset.accion = clave;
  boton.dataset.icono = icono;
  boton.dataset.corto = corto;
  return boton;
}

function botonPestanaMovil(id) {
  const pestana = $(id);
  const boton = makeButton(pestana.textContent, () => showToolsTab(pestana));
  boton.type = 'button';
  boton.dataset.pestana = id;
  return boton;
}

function actualizarBarraContextual() {
  if (!modoMovilActivo) return;
  const tipo = tipoSeleccionMovil();
  const editarTexto = tipo === 'generado' && !clipPrincipalMovil().text;
  const firma = (tipo ?? '') + (editarTexto ? '+' : '');
  if (firma !== firmaBarra) {
    firmaBarra = firma;
    if (menuMasBarra.matches(':popover-open')) menuMasBarra.hidePopover();
    accionesBarra = (accionesPorTipo[tipo] ?? []).map(botonAccionMovil);
    if (editarTexto) accionesBarra[0].firstChild.textContent = 'Editar';
    accionesClipMovil.replaceChildren(...accionesBarra);
    accionesClipMovil.setAttribute('aria-label', tipo === 'varios' ? 'Acciones de los clips seleccionados' : 'Acciones del clip seleccionado');
    document.body.classList.toggle('barraClip', Boolean(tipo));
    document.body.dataset.barraClip = tipo ?? '';
  }
  for (const boton of accionesBarra) {
    const apagado = accionesMovil[boton.dataset.accion][4]();
    if (boton.disabled !== apagado) boton.disabled = apagado;
  }
}

// «Más»: las pestañas que no caben en la barra y, con selección, el resto de acciones del clip.
menuMasBarra.addEventListener('beforetoggle', event => {
  if (event.newState !== 'open') return;
  const enBarra = new Set(accionesBarra.map(boton => boton.dataset.accion));
  const extra = firmaBarra ? ['deseleccionar', 'duplicar', 'copiar', 'cortar'].filter(clave => !enBarra.has(clave)) : [];
  const pestanas = firmaBarra ? ['tab-montage', 'tab-image', 'tab-audio', 'tab-transitions', 'tab-tracks'] : pestanasEnMas;
  const botones = [...extra.map(botonAccionMovil), ...pestanas.map(botonPestanaMovil)];
  for (const boton of botones) if (boton.dataset.accion) boton.disabled = accionesMovil[boton.dataset.accion][4]();
  menuMasBarra.replaceChildren(...botones);
});

// Paneles de herramientas como hoja inferior: asa, título y botón «Cerrar».
const cabecerasHoja = [...document.querySelectorAll('.toolBody')].map(panel => {
  const cabecera = element('div', 'cabeceraHoja');
  const titulo = element('h3', '', $(panel.getAttribute('aria-labelledby'))?.textContent ?? '');
  const cerrar = makeButton('Cerrar', () => closeTool(true), 'cerrarHoja');
  cerrar.type = 'button';
  cerrar.setAttribute('aria-label', 'Cerrar ' + titulo.textContent);
  cabecera.append(element('span', 'asaHoja'), titulo, cerrar);
  return [panel, cabecera];
});

function aplicarBarraContextual(activo) {
  for (const [id, [icono, corto]] of Object.entries(iconosBarra)) {
    const boton = $(id) ?? barraInferior.querySelector('.' + id);
    if (activo) Object.assign(boton.dataset, { icono, corto });
    else { delete boton.dataset.icono; delete boton.dataset.corto; }
  }
  if (activo) {
    barraInferior.append(accionesClipMovil, botonMasBarra);
    for (const [panel, cabecera] of cabecerasHoja) panel.append(cabecera);
  } else {
    if (menuMasBarra.matches(':popover-open')) menuMasBarra.hidePopover();
    accionesClipMovil.remove();
    botonMasBarra.remove();
    for (const [, cabecera] of cabecerasHoja) cabecera.remove();
    document.body.classList.remove('barraClip');
    delete document.body.dataset.barraClip;
    firmaBarra = '';
    accionesBarra = [];
  }
  actualizarBarraContextual();
}
document.addEventListener('modomovil', event => aplicarBarraContextual(event.detail));
if (modoMovilActivo) aplicarBarraContextual(true);
