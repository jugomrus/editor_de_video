'use strict';

// Pruebas de la barra contextual y de las hojas inferiores del modo móvil (js/edicion/barra-contextual.js).
// Las llama runMobileTests con el modo móvil ya forzado y el proyecto tools/fixture-movil.json abierto.
async function runContextBarTests({ editor, test, get, board, scroller, frames, structure, desktopBar, openFixture }) {
  const document = editor.document;
  const clips = () => editor.projectContents().clips;
  const onTrack = track => clips().filter(clip => clip.track === track).sort((a, b) => a.start - b.start);
  const visibleBar = () => [...get('toolMenus').querySelectorAll('button')].filter(button => button.getClientRects().length)
    .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
  const labels = () => visibleBar().map(button => button.dataset.corto).join(',');
  const actions = () => visibleBar().map(button => button.dataset.accion).filter(Boolean).join(',');
  const kind = () => document.body.dataset.barraClip;
  const choose = (clip, multiple = false) => editor.chooseClip(clip, multiple, { keepPlayhead: true });
  const action = name => get('toolMenus').querySelector('.accionMovil[data-accion="' + name + '"]');
  const openPanel = () => document.querySelector('.toolBody:popover-open');
  const inside = (rect, view) => rect.top >= -1 && rect.left >= -1 && rect.bottom <= view.innerHeight + 1 && rect.right <= view.innerWidth + 1;

  await test('Móvil: la barra inferior cambia con la selección y vuelve al deseleccionar', async () => {
    get('clear').click();
    await frames();
    assert(!document.body.classList.contains('barraClip') && labels() === 'Medios,Añadir,Audio,Texto,Transición,Más',
      'Sin selección: Medios, Añadir, Audio, Texto, Transiciones y Más: ' + labels());
    const bar = get('toolMenus');
    assert(bar.scrollWidth <= bar.clientWidth + 1 && visibleBar().every(button => button.offsetHeight >= 44),
      'La barra cabe sin desplazamiento y sus botones miden al menos 44 px de alto.');
    const [video] = onTrack(0), [image] = onTrack(1), [music] = onTrack(2);
    const expected = [
      [video, 'video', 'dividir,recortar,velocidad,volumen,animacion,duplicar,borrar'],
      [image, 'imagen', 'dividir,recortar,imagen,animacion,duplicar,borrar'],
      [music, 'audio', 'dividir,recortar,volumen,fundidos,velocidad,borrar'],
    ];
    for (const [clip, type, list] of expected) {
      choose(clip);
      assert(kind() === type && actions() === list, 'Acciones de ' + type + ': ' + actions());
      assert(visibleBar().at(-1).classList.contains('botonMasBarra') && bar.scrollWidth <= bar.clientWidth + 1, 'Con «Más» al final y sin desplazamiento.');
    }
    choose(video);
    choose(image, true);
    assert(kind() === 'varios' && actions() === 'borrar,deseleccionar,mover,duplicar', 'Con varios clips, acciones comunes: ' + actions());
    action('deseleccionar').click();
    assert(!board.querySelector('.clip[aria-pressed="true"]') && !kind() && labels().startsWith('Medios'), 'Deseleccionar devuelve la barra normal.');
    get('addText').click();
    const form = document.querySelector('dialog[open] form'), field = form.elements.namedItem('value');
    field.value = 'Hola';
    field.dispatchEvent(new editor.Event('input', { bubbles: true }));
    const apply = get('applyText');
    for (let i = 0; i < 60 && apply.disabled; i++) await new Promise(resolve => setTimeout(resolve, 50));
    form.requestSubmit();
    for (let i = 0; i < 40 && !clips().some(clip => clip.text); i++) await new Promise(resolve => setTimeout(resolve, 50));
    document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
    const text = clips().find(clip => clip.text);
    assert(text, 'Se añade un clip de texto.');
    choose(text);
    assert(kind() === 'generado' && actions() === 'editar,dividir,animacion,duplicar,borrar', 'Acciones de texto: ' + actions());
    action('editar').click();
    assert(document.querySelector('dialog[open]'), '«Editar» abre el editor de texto.');
    document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
    action('borrar').click();
    assert(!clips().some(clip => clip.text) && !kind(), 'Borrar quita el texto.');
    await openFixture();
    await frames();
  });

  await test('Móvil: los botones contextuales disparan su acción', async () => {
    const [, video] = onTrack(0);
    let count = clips().length;
    choose(video);
    editor.seek(video.start + 1);
    action('dividir').click();
    assert(clips().length === count + 1, 'Dividir parte el clip en el cursor.');
    count = clips().length;
    choose(onTrack(0)[0]);
    action('duplicar').click();
    assert(clips().length === count + 1, 'Duplicar añade una copia.');
    choose(onTrack(0)[0]);
    action('borrar').click();
    assert(clips().length === count && !kind(), 'Borrar quita el clip y la barra vuelve a la normal.');
    choose(onTrack(0)[0]);
    action('recortar').click();
    await frames();
    assert(!scroller.classList.contains('timelinePan') && board.querySelector('.trimLayer.clipElegido')?.getClientRects().length,
      'Recortar entra en el modo editar con los tiradores visibles.');
    document.querySelector('.botonEditarClips').click();
    action('velocidad').click();
    const rate = get('clipRateDialog');
    assert(rate.open, 'Velocidad abre el cuadro de duración y velocidad.');
    rate.close();
    action('animacion').click();
    assert(openPanel()?.id === 'tool-animation', 'Animación abre su panel.');
    action('volumen').click();
    assert(openPanel()?.id === 'tool-audio', 'Volumen abre el panel de audio.');
  });

  await test('Móvil: los paneles de herramientas son una hoja inferior con la vista previa visible', async () => {
    const panel = openPanel(), sheet = panel.getBoundingClientRect(), bar = get('toolMenus').getBoundingClientRect();
    assert(inside(sheet, editor) && Math.abs(sheet.width - editor.innerWidth) < 2, 'La hoja ocupa todo el ancho dentro de la ventana.');
    assert(sheet.height <= editor.innerHeight / 2 + 1 && sheet.bottom <= bar.top + 1, 'Mide como mucho 50dvh y queda encima de la barra.');
    assert(get('previewStage').getBoundingClientRect().bottom <= sheet.top + 1, 'La vista previa sigue visible encima.');
    const head = panel.querySelector('.cabeceraHoja'), close = head?.querySelector('.cerrarHoja');
    assert(head && head.getBoundingClientRect().top <= sheet.top + 1 && /Audio/.test(head.textContent), 'Tiene asa y título arriba.');
    close.click();
    assert(!openPanel(), '«Cerrar» la oculta.');
    get('clear').click();
    document.querySelector('.botonMasBarra').click();
    const more = get('menuMasBarra');
    assert(more.matches(':popover-open') && [...more.querySelectorAll('button')].map(button => button.textContent).join(',') ===
      'Montaje,Imagen,Animación,Pistas y vista', '«Más» lista el resto de pestañas.');
    more.querySelector('button').click();
    assert(openPanel()?.id === 'tool-montage' && inside(openPanel().getBoundingClientRect(), editor), 'Abre la pestaña elegida como hoja.');
    editor.closeTool();
  });

  await test('Al salir del modo móvil la barra y los paneles vuelven a ser los de PC', async () => {
    choose(onTrack(0)[0]);
    editor.activarModoMovil(false);
    await frames();
    assert(structure(get('toolMenus')) === desktopBar, 'La barra de pestañas queda como en PC.');
    assert(!document.querySelector('.accionesClip,.botonMasBarra,.cabeceraHoja') && !document.body.classList.contains('barraClip'),
      'No quedan elementos de la barra contextual ni de las hojas.');
    get('tab-audio').click();
    const panel = openPanel().getBoundingClientRect();
    assert(panel.width <= 521 && panel.top >= get('tab-audio').getBoundingClientRect().bottom, 'El panel vuelve a abrirse bajo su pestaña.');
    editor.closeTool();
    editor.activarModoMovil(true);
    await frames();
    assert(kind() === 'video', 'Al volver al modo móvil la barra recupera la selección.');
    get('clear').click();
  });
}
