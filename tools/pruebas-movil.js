'use strict';

// Pruebas de los gestos táctiles del modo móvil (js/edicion/gestos-tactiles.js). El marco de pruebas
// mide 900 px, así que se fuerza el modo móvil con activarModoMovil(true) y se restaura al terminar.
async function runMobileTests(editor, test) {
  const document = editor.document;
  const get = id => document.getElementById(id);
  const board = get('board'), scroller = get('scroller');
  const button = id => board.querySelector('button.clip[data-clip="' + id + '"]');
  const ruler = () => board.querySelector('.ruler');
  const zoom = () => editor.zoomDesdeDeslizador(get('zoom').value);
  const time = () => Number(get('playheadThumb').getAttribute('aria-valuenow'));
  const ids = () => [...board.querySelectorAll('button.clip[aria-pressed="true"]')]
    .map(node => node.dataset.clip).sort().join(',');
  const startOf = id => editor.projectContents().clips.find(clip => clip.id === id).start;
  const panning = () => scroller.classList.contains('timelinePan');
  const frames = async (count = 3) => {
    for (let i = 0; i < count; i++) await new Promise(resolve => editor.requestAnimationFrame(resolve));
  };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const center = node => {
    const rect = node.getBoundingClientRect();
    return { clientX: rect.left + Math.min(rect.width / 2, 30), clientY: rect.top + rect.height / 2 };
  };
  const touch = (target, phase, position) => target.dispatchEvent(new editor.PointerEvent('pointer' + phase, {
    bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch', isPrimary: true,
    button: phase === 'move' ? -1 : 0, buttons: ['down', 'move'].includes(phase) ? 1 : 0, ...position,
  }));
  const click = (target, position) => target.dispatchEvent(new editor.MouseEvent('click', {
    bubbles: true, cancelable: true, detail: 1, ...position,
  }));
  async function hold(id) {
    const target = button(id), position = center(target);
    touch(target, 'down', position);
    await wait(600);
    touch(target, 'up', position);
    click(target, position);
  }
  function touches(type, points) {
    const list = points.map(([clientX, clientY], identifier) => editor.Touch
      ? new editor.Touch({ identifier, target: scroller, clientX, clientY })
      : { identifier, target: scroller, clientX, clientY });
    const options = { bubbles: true, cancelable: true, touches: list, targetTouches: list, changedTouches: list };
    let event;
    try { event = new editor.TouchEvent(type, options); } catch {
      event = new editor.Event(type, options);
      Object.defineProperty(event, 'touches', { value: list });
    }
    scroller.dispatchEvent(event);
  }
  const centerX = () => {
    const rect = scroller.getBoundingClientRect(), label = board.querySelector('.trackLabel').offsetWidth;
    return rect.left + label + (scroller.clientWidth - label) / 2;
  };
  const timeAtScreen = x => (x - ruler().getBoundingClientRect().left) / zoom();

  const iframe = editor.frameElement;
  const previousStyle = iframe.getAttribute('style'), wasHidden = iframe.hidden;
  iframe.style.cssText = 'position:fixed;left:0;top:0;width:900px;height:1100px;border:0;opacity:0;pointer-events:none';
  iframe.hidden = false;
  const structure = node => [node, ...node.querySelectorAll('*')]
    .map(item => item.tagName + '#' + item.id + '.' + item.className + JSON.stringify({ ...item.dataset })).join('|');
  const text = await (await fetch('tools/fixture-movil.json')).text();
  async function openFixture() {
    const originalConfirm = editor.confirm;
    editor.confirm = () => true;
    try { assert(await editor.openProject(new editor.File([text], 'movil.json'), false, false), 'Debe abrir el proyecto móvil.'); }
    finally { editor.confirm = originalConfirm; }
    document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
  }
  try {
    editor.activarModoMovil(false);
    const desktopBar = structure(get('toolMenus'));
    editor.activarModoMovil(true);
    await openFixture();
    editor.fijarZoomLineaDeTiempo(30);
    await frames();
    const clips = editor.projectContents().clips.filter(clip => clip.track === 0).sort((a, b) => a.start - b.start);
    const [first, second, third] = clips.map(clip => clip.id);

    await test('Móvil: deslizar sobre un clip desplaza sin moverlo', async () => {
      assert(document.body.classList.contains('modoMovil') && panning(), 'El modo móvil empieza en modo desplazar.');
      const editButton = board.closest('.timeline').querySelector('.botonEditarClips');
      assert(editButton && !editButton.hidden && editButton.getAttribute('aria-pressed') === 'false' &&
        editButton.textContent === 'Editar', 'Se muestra el botón «Editar».');
      get('clear').click();
      const target = button(second), start = center(target), before = startOf(second);
      touch(target, 'down', start);
      touch(target, 'move', { ...start, clientX: start.clientX - 80 });
      assert(!board.classList.contains('dragging'), 'No empieza a arrastrar el clip.');
      scroller.scrollLeft += 80;
      touch(target, 'cancel', start);
      await frames();
      assert(startOf(second) === before && !board.classList.contains('dragging') && ids() === '', 'El clip no se mueve ni se selecciona.');
      assert(Math.abs(time() - scroller.scrollLeft / zoom()) < 0.05, 'El tiempo sigue al desplazamiento.');
      const position = center(button(second));
      touch(button(second), 'down', position);
      touch(button(second), 'up', position);
      click(button(second), position);
      assert(ids().split(',').includes(second) && panning(), 'Tocar selecciona el clip sin salir del modo desplazar.');
    });

    await test('Móvil: la pulsación larga sin otra selección entra en el modo editar', async () => {
      get('clear').click();
      const timeBefore = time();
      await hold(third);
      const editButton = document.querySelector('.botonEditarClips');
      assert(!panning() && editButton.getAttribute('aria-pressed') === 'true' && editButton.textContent === 'Listo',
        'Entra en el modo editar y el botón muestra «Listo».');
      assert(ids().split(',').includes(third) && Math.abs(time() - timeBefore) < 0.01, 'Selecciona el clip sin mover el cursor.');
      assert(board.querySelector('.trimLayer.clipElegido')?.getClientRects().length, 'Los tiradores de recorte quedan visibles.');
      editButton.click();
      assert(panning() && editButton.getAttribute('aria-pressed') === 'false' && editButton.textContent === 'Editar', '«Listo» vuelve a desplazar.');
      assert(!board.querySelector('.trimLayer.clipElegido')?.getClientRects().length, 'En modo desplazar no se recorta.');
      await hold(third);
      assert(!panning(), 'Con solo ese clip seleccionado también entra en el modo editar.');
      editButton.click();
    });

    await test('Móvil: la pulsación larga con otros clips seleccionados alterna la selección', async () => {
      get('clear').click();
      const position = center(button(first));
      click(button(first), position);
      await hold(second);
      assert(panning() && ids() === [first, second].sort().join(','), 'Añade el clip y sigue en modo desplazar.');
      await hold(second);
      assert(panning() && ids() === first, 'Repetir el gesto lo quita.');
      get('clear').click();
    });

    async function pinch(x, y) {
      touches('touchstart', [[x - 40, y], [x + 40, y]]);
      touches('touchmove', [[x - 60, y], [x + 60, y]]);
      await frames();
      touches('touchmove', [[x - 80, y], [x + 80, y]]);
      await frames();
      touches('touchend', []);
      await frames(4);
    }

    await test('Móvil: el pellizco se ancla al cursor central (y en PC al punto medio)', async () => {
      editor.fijarZoomLineaDeTiempo(30);
      await frames();
      scroller.scrollLeft = 20 * zoom();
      await frames();
      const before = time(), y = scroller.getBoundingClientRect().top + 60;
      await pinch(centerX() + 120, y);
      assert(Math.abs(zoom() - 60) < 0.01, 'El zoom se duplica al duplicar la distancia: ' + zoom());
      assert(Math.abs(time() - before) * zoom() < 1.5, 'El tiempo del cursor no cambia con el pellizco: ' + time());
      assert(Math.abs(timeAtScreen(centerX()) - before) * zoom() < 1.5, 'El tiempo bajo el cursor central no cambia.');
      assert(Math.abs(scroller.scrollLeft - before * zoom()) < 1.5, 'La línea queda alineada con el cursor central.');
      editor.activarModoMovil(false);
      editor.fijarZoomLineaDeTiempo(30);
      await frames();
      scroller.scrollLeft = 200;
      await frames();
      const x = scroller.getBoundingClientRect().left + 400, anchored = timeAtScreen(x);
      await pinch(x, scroller.getBoundingClientRect().top + 60);
      assert(Math.abs(zoom() - 60) < 0.01 && Math.abs(timeAtScreen(x) - anchored) * zoom() < 1.5,
        'Sin cursor centrado, el tiempo bajo los dedos no salta.');
      editor.activarModoMovil(true);
      editor.fijarZoomLineaDeTiempo(30);
      await frames();
    });

    await test('Redibujar la línea de tiempo deja el cursor en su tiempo (móvil y PC)', async () => {
      for (const mobile of [true, false]) {
        editor.activarModoMovil(mobile);
        editor.fijarZoomLineaDeTiempo(30);
        editor.seek(mobile ? 12 : 7);
        await frames();
        get('playhead').style.left = get('playheadThumb').style.left = '';
        editor.renderTimeline();
        const expected = mobile ? 12 : 7, thumb = get('playheadThumb');
        assert(Math.abs(parseFloat(thumb.style.left) - expected * zoom()) < 0.01 && Number(thumb.getAttribute('aria-valuenow')) === expected,
          'El tirador queda en el tiempo del cursor.');
        const line = get('playhead').getBoundingClientRect();
        assert(get('playhead').style.left && Math.abs(line.left + line.width / 2 - (ruler().getBoundingClientRect().left + expected * zoom())) < 2,
          'La línea del cursor queda en su tiempo.');
        if (mobile) assert(Math.abs(line.left + line.width / 2 - centerX()) < 2, 'En el móvil queda en el centro.');
      }
      editor.activarModoMovil(true);
      await frames();
    });

    await runContextBarTests({ editor, test, get, board, scroller, frames, structure, desktopBar, openFixture });
    await openFixture();
    await runMobilePolishTests({ editor, test, get, board, scroller, frames, openFixture });
    await openFixture();

    await test('Móvil: el tiempo bajo el cursor central coincide con el reloj', async () => {
      editor.fijarZoomLineaDeTiempo(30);
      await frames();
      for (const offset of [400, 913, 120]) {
        scroller.scrollLeft = offset;
        await frames();
        const playhead = get('playhead').getBoundingClientRect();
        assert(Math.abs(time() - offset / zoom()) < 0.02, 'El cursor toma el tiempo del desplazamiento.');
        assert(Math.abs(playhead.left + playhead.width / 2 - centerX()) < 2, 'El cursor queda en el centro.');
        assert(Math.abs(timeAtScreen(centerX()) - time()) * zoom() < 1, 'El tiempo bajo el centro es el del cursor.');
        assert(get('clock').textContent.startsWith(editor.previewClockText(time())), 'El reloj muestra el mismo tiempo.');
      }
      const target = ruler().getBoundingClientRect(), x = centerX() + 150;
      const expected = timeAtScreen(x);
      click(ruler(), { clientX: x, clientY: target.top + 10 });
      await frames();
      assert(Math.abs(time() - expected) < 0.05 && Math.abs(timeAtScreen(centerX()) - expected) * zoom() < 1,
        'Tocar la regla lleva ese tiempo al centro.');
      editor.seek(12);
      await frames();
      assert(Math.abs(scroller.scrollLeft - 12 * zoom()) < 1, 'Ir a un tiempo desplaza la línea para centrarlo.');
    });

    await test('Zoom logarítmico de ida y vuelta', () => {
      assert(Math.abs(editor.deslizadorDesdeZoom(0.005)) < 1e-9 && Math.abs(editor.deslizadorDesdeZoom(120) - 1000) < 1e-9, 'Extremos del deslizador.');
      assert(Math.abs(editor.zoomDesdeDeslizador(500) - Math.sqrt(0.005 * 120)) < 1e-9, 'La mitad es la media geométrica.');
      for (const value of [0.005, 0.02, 0.5, 1, 4.4, 30, 36, 99, 120]) {
        const back = editor.zoomDesdeDeslizador(editor.deslizadorDesdeZoom(value));
        assert(Math.abs(back - value) / value < 1e-9, 'Ida y vuelta de ' + value);
      }
      editor.fijarZoomLineaDeTiempo(36);
      assert(Math.abs(zoom() - 36) < 1e-9 && /36 píxeles por segundo/.test(get('zoom').getAttribute('aria-valuetext')), 'El deslizador refleja el zoom.');
    });

    await test('Móvil: «Ajustar a la ventana» encaja todo y al salir del modo móvil nada cambia', async () => {
      get('fitTimeline').click();
      await frames();
      assert(zoom() < 30 && Math.abs(zoom() * 46 - (scroller.clientWidth - 44)) < 20, 'Ajustar encaja el montaje aunque baje de 30 px/s.');
      editor.activarModoMovil(false);
      await frames();
      assert(!panning() && !scroller.style.getPropertyValue('--relleno-cursor') &&
        document.querySelector('.botonEditarClips').hidden, 'En PC no hay modo desplazar, relleno ni botón.');
    });
  } finally {
    editor.activarModoMovil(null);
    editor.fijarZoomLineaDeTiempo(36);
    get('scroller').scrollLeft = 0;
    iframe.hidden = wasHidden;
    if (previousStyle === null) iframe.removeAttribute('style');
    else iframe.setAttribute('style', previousStyle);
  }
}
