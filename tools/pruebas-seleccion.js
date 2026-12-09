'use strict';

async function runAreaSelectionTests(editor, test) {
  const document = editor.document;
  const get = id => document.getElementById(id);
  const board = get('board'), scroller = get('scroller');
  const lane = track => board.querySelector('.lane[data-track="' + track + '"]');
  const button = id => board.querySelector('button.clip[data-clip="' + id + '"]');
  const ids = () => [...board.querySelectorAll('button.clip[aria-pressed="true"]')]
    .map(node => node.dataset.clip).sort().join(',');
  const marked = () => [...board.querySelectorAll('.clip.areaHit')].map(node => node.dataset.clip).sort().join(',');
  const time = () => Number(get('playheadThumb').getAttribute('aria-valuenow'));
  const active = () => board.querySelector('[data-track-label].active').dataset.trackLabel;
  const point = (track, seconds) => {
    const rect = lane(track).getBoundingClientRect();
    return { clientX: rect.left + seconds * editor.zoomDesdeDeslizador(get('zoom').value), clientY: rect.top + rect.height / 2 };
  };
  function pointer(target, phase, position, options) {
    target.dispatchEvent(new editor.PointerEvent('pointer' + phase, {
      bubbles: true, cancelable: true, pointerId: 42, pointerType: 'mouse',
      button: phase === 'move' ? -1 : 0, buttons: ['down', 'move'].includes(phase) ? 1 : 0,
      ...position, ...options,
    }));
  }
  const click = (target, position) => target.dispatchEvent(new editor.MouseEvent('click', {
    bubbles: true, cancelable: true, detail: 1, ...position,
  }));
  const key = (target, value, options) => target.dispatchEvent(new editor.KeyboardEvent('keydown', {
    bubbles: true, cancelable: true, key: value, ...options,
  }));
  const begin = options => pointer(lane(0), 'down', point(0, 1), options);
  const move = (track = 1, end = 4.5) => pointer(lane(track), 'move', point(track, end));
  const finish = (track = 1, end = 4.5) => pointer(lane(track), 'up', point(track, end));
  const select = id => button(id).click();
  const clean = () => !board.querySelector('.areaSelection, .areaHit') && !board.classList.contains('selectingArea');

  async function fixture() {
    const tracks = ['video', 'video', 'audio'].map((kind, i) => ({ kind, name: 'Pista ' + i, muted: false }));
    const assets = [{ id: 'medio', name: 'prueba.mp4', size: 0, modified: 0, duration: 30, kind: 'video' }];
    const clips = [
      { id: 'video', track: 0, start: 2, linkId: 'pareja' },
      { id: 'otro', track: 1, start: 3 },
      { id: 'extra', track: 1, start: 7 },
      { id: 'audio', track: 2, start: 2, linkId: 'pareja' },
    ].map(clip => ({ ...clip, asset: 'medio', offset: 0, length: 1.5 }));
    const file = new editor.File([JSON.stringify({ version: 2, name: 'Selección por área', tracks, assets, clips })], 'prueba.json');
    const originalConfirm = editor.confirm;
    editor.confirm = () => true;
    try { assert(await editor.openProject(file, false, false), 'Debe abrir el proyecto de prueba.'); }
    finally { editor.confirm = originalConfirm; }
    const deadline = performance.now() + 5000;
    do {
      await new Promise(resolve => requestAnimationFrame(resolve));
    } while (get('open').disabled && performance.now() < deadline);
    assert(!get('open').disabled, 'Abrir debe volver a estar disponible tras la reconexión automática.');
    const zoom = get('zoom');
    zoom.value = editor.deslizadorDesdeZoom(36);
    zoom.dispatchEvent(new editor.Event('input'));
    scroller.scrollLeft = scroller.scrollTop = 0;
    scroller.scrollIntoView({ block: 'center' });
  }

  const iframe = editor.frameElement;
  const previousStyle = iframe.getAttribute('style');
  iframe.style.cssText = 'position:fixed;left:-2000px;top:0;width:900px;height:1100px;border:0';
  iframe.hidden = false;
  try {
    await test('La pista conserva el clic y el umbral de 5 px', async () => {
      await fixture();
      select('video');
      const start = point(1, 1), end = { ...start, clientX: start.clientX + 5 };
      pointer(lane(1), 'down', start);
      pointer(lane(1), 'move', end);
      assert(clean() && ids() === 'audio,video', 'Cinco píxeles se conservan como clic.');
      pointer(lane(1), 'up', end);
      click(lane(1), end);
      assert(ids() === '' && time() > 1 && active() === '1', 'El clic deselecciona, activa la pista y mueve el cursor.');
    });

    await test('Selección por intersección y audio vinculado, sin mover el cursor ni registrar un cambio', () => {
      const before = time(), track = active();
      assert(get('undo').disabled && get('redo').disabled, 'La prueba empieza con el historial vacío.');
      begin();
      move();
      assert(ids() === '' && marked() === 'audio,otro,video', 'La previsualización alcanza dos pistas y el audio vinculado.');
      finish();
      click(lane(1), point(1, 4.5));
      assert(ids() === 'audio,otro,video' && clean(), 'Al soltar se guardan los tres clips y se limpia la previsualización.');
      assert(time() === before && active() === track, 'El clic del arrastre conserva el cursor y la pista activa.');
      assert(get('undo').disabled && get('redo').disabled, 'Seleccionar no crea entradas de historial.');
      begin();
      move(0, 2.25);
      finish(0, 2.25);
      assert(ids() === 'audio,video', 'Cruzar solo el borde de un vídeo basta e incluye su audio.');
      const next = point(1, 1.5);
      pointer(lane(1), 'down', next);
      pointer(lane(1), 'up', next);
      click(lane(1), next);
      assert(ids() === '' && Math.abs(time() - 1.5) < 1e-6, 'El siguiente clic real funciona aunque el arrastre no haya generado clic.');
    });

    await test('Mayús añade y Ctrl o Cmd alternan los clips alcanzados', () => {
      select('extra');
      begin({ shiftKey: true });
      move();
      finish();
      assert(ids() === 'audio,extra,otro,video', 'Mayús une ambas selecciones.');
      begin({ ctrlKey: true });
      move(0, 2.25);
      finish(0, 2.25);
      assert(ids() === 'extra,otro', 'Ctrl quita el vídeo y su audio.');
      begin({ metaKey: true, pointerType: 'pen' });
      pointer(lane(1), 'move', point(1, 4.5), { pointerType: 'pen' });
      pointer(lane(1), 'up', point(1, 4.5), { pointerType: 'pen' });
      assert(ids() === 'audio,extra,video', 'Cmd quita el clip seleccionado y añade los demás, también con lápiz.');
    });

    await test('Esc, cancelación del puntero y redibujado limpian el arrastre', () => {
      select('extra');
      const original = ids();
      for (const cancel of [
        () => key(board, 'Escape'),
        () => pointer(board, 'cancel', point(1, 4.5)),
        () => board.dispatchEvent(new editor.PointerEvent('lostpointercapture', { pointerId: 42, bubbles: true })),
        () => editor.renderTimeline(),
      ]) {
        begin();
        move();
        assert(!clean(), 'El gesto debe haber superado el umbral.');
        cancel();
        assert(clean() && ids() === original, 'La cancelación conserva la selección inicial.');
        finish();
        click(lane(1), point(1, 4.5));
        assert(ids() === original, 'El clic del gesto cancelado se consume.');
      }
    });

    await test('El tacto no inicia una selección por área', () => {
      const original = ids();
      begin({ pointerType: 'touch' });
      pointer(lane(1), 'move', point(1, 4.5), { pointerType: 'touch' });
      pointer(lane(1), 'up', point(1, 4.5), { pointerType: 'touch' });
      assert(clean() && ids() === original, 'El gesto táctil queda libre para desplazar la línea de tiempo.');
    });

    await test('Ctrl y Cmd + A seleccionan todo salvo en campos de texto', () => {
      select('extra');
      assert(key(get('projectName'), 'a', { ctrlKey: true }), 'El campo conserva la acción nativa.');
      assert(ids() === 'extra', 'El atajo dentro del campo no cambia los clips.');
      for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
        select('extra');
        assert(!key(board, 'a', modifier) && ids() === 'audio,extra,otro,video', 'El atajo selecciona todos los clips.');
      }
    });

    await test('La selección se amplía al desplazar la línea de tiempo desde dentro y fuera del borde', async () => {
      const zoom = get('zoom');
      zoom.value = editor.deslizadorDesdeZoom(120);
      zoom.dispatchEvent(new editor.Event('input'));
      scroller.scrollLeft = 0;
      const view = scroller.getBoundingClientRect();
      const edge = { ...point(1, 0), clientX: view.left + scroller.clientWidth - 2 };
      const outside = { ...edge, clientX: view.right + 30 };
      try {
        assert(button('extra').getBoundingClientRect().left > edge.clientX, 'El último clip empieza fuera del rectángulo visible.');
        begin();
        pointer(lane(1), 'move', edge);
        for (let frame = 0; frame < 60 && !scroller.scrollLeft; frame++) {
          await new Promise(resolve => requestAnimationFrame(resolve));
        }
        const insideScroll = scroller.scrollLeft;
        assert(insideScroll > 0, 'El desplazamiento empieza dentro de la franja del borde.');
        pointer(board, 'move', outside);
        for (let frame = 0; frame < 60 && !marked().includes('extra'); frame++) {
          await new Promise(resolve => requestAnimationFrame(resolve));
        }
        assert(scroller.scrollLeft > insideScroll && marked().includes('extra'),
          'El tablero sigue desplazándose fuera del borde hasta alcanzar el clip.');
        pointer(board, 'up', outside);
        assert(ids() === 'audio,extra,otro,video', 'La selección incluye clips alcanzados durante el desplazamiento.');
      } finally {
        editor.cancelClipDrag();
        zoom.value = editor.deslizadorDesdeZoom(36);
        zoom.dispatchEvent(new editor.Event('input'));
        scroller.scrollLeft = 0;
      }
    });

    await test('Se mantienen el arrastre de clips y los tiradores de recorte', () => {
      const clip = () => editor.projectContents().clips.find(item => item.id === 'otro');
      get('snapClips').checked = false;
      select('otro');
      const start = point(1, 3.75), end = point(1, 4.75);
      const target = button('otro');
      target.setPointerCapture = () => {};
      pointer(target, 'down', start);
      pointer(target, 'move', end);
      pointer(target, 'up', end);
      assert(clip().start === 4 && clean(), 'Arrastrar el clip lo mueve un segundo sin seleccionar por área.');
      const handle = lane(1).querySelector('.trimHandle[data-clip="otro"][data-edge="end"]');
      handle.setPointerCapture = () => {};
      pointer(handle, 'down', point(1, 5.5));
      pointer(handle, 'move', point(1, 5));
      pointer(handle, 'up', point(1, 5));
      assert(clip().length === 1 && clean(), 'El tirador acorta el clip medio segundo.');
      get('snapClips').checked = true;
    });

    const touch = (target, phase, position) => pointer(target, phase, position, {
      pointerType: 'touch', isPrimary: true,
    });
    const touchTarget = id => {
      const target = button(id);
      target.setPointerCapture = () => {};
      return target;
    };
    const waitForHold = () => new Promise(resolve => setTimeout(resolve, 550));
    const hold = async (target, position) => {
      touch(target, 'down', position);
      await waitForHold();
      touch(target, 'up', position);
    };

    await test('En móvil, un toque elige solo el clip tocado', async () => {
      await fixture();
      select('extra');
      const target = touchTarget('otro'), position = point(1, 3.75);
      touch(target, 'down', position);
      touch(target, 'up', position);
      click(target, position);
      assert(ids() === 'otro' && time() === 3, 'El toque sustituye la selección y sitúa el cursor en el clip.');
    });

    await test('La pulsación larga añade y quita clips sin mover el cursor', async () => {
      const target = touchTarget('extra'), position = point(1, 7.5);
      await hold(target, position);
      assert(ids() === 'extra,otro' && time() === 3, 'La pulsación añade el clip y mantiene el cursor.');
      assert(!click(target, position) && ids() === 'extra,otro', 'Se consume el clic posterior a la pulsación larga.');
      assert(!get('selectionChip').hidden && get('selectionChipText').textContent === '2 seleccionados', 'Se muestra el contador.');
      assert(['remove', 'cut', 'copy'].every(id => get(id).textContent.endsWith('2 clips')), 'Las acciones indican cuántos clips afectan.');
      assert(!get('toolsSelectionNote').hidden && get('adjustClipColor').disabled &&
        get('adjustClipColor').title === 'Selecciona un solo clip', 'Herramientas explica la selección múltiple.');
      await hold(target, position);
      assert(!click(target, position) && ids() === 'otro' && time() === 3, 'Repetir el gesto quita el clip sin alterar el cursor.');
      assert(get('selectionChip').hidden && get('toolsSelectionNote').hidden && get('copy').textContent === 'Copiar', 'Se restaura la interfaz de un solo clip.');
      await hold(target, position);
      get('clearSelectionChip').click();
      assert(ids() === '' && get('selectionChip').hidden && time() === 3, 'El aspa deselecciona todo y conserva el cursor.');
    });

    await test('Cancelar el toque o arrastrar lo suficiente impide la pulsación larga', async () => {
      select('extra');
      const target = touchTarget('otro'), start = point(1, 3.75), end = point(1, 4.75);
      touch(target, 'down', start);
      touch(target, 'cancel', start);
      await waitForHold();
      assert(ids() === 'extra', 'La cancelación conserva la selección.');
      get('snapClips').checked = false;
      try {
        touch(target, 'down', start);
        touch(target, 'move', end);
        await waitForHold();
        assert(board.classList.contains('dragging') && ids() === 'otro', 'El movimiento inicia el arrastre y cancela el temporizador.');
        touch(target, 'up', end);
        assert(editor.projectContents().clips.find(clip => clip.id === 'otro').start === 4, 'Al soltar se aplica el desplazamiento del clip.');
      } finally {
        editor.cancelClipDrag();
        get('snapClips').checked = true;
      }
    });
  } finally {
    iframe.hidden = true;
    if (previousStyle === null) iframe.removeAttribute('style');
    else iframe.setAttribute('style', previousStyle);
  }
}
