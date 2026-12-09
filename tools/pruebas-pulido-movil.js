'use strict';

// Pruebas del pulido del modo móvil (js/edicion/miniaturas-linea.js y js/edicion/pulido-movil.js):
// miniaturas con caché, pistas plegadas, separador de la vista previa y vibración.
// Las llama runMobileTests con el modo móvil ya forzado y el proyecto tools/fixture-movil.json abierto.
async function runMobilePolishTests({ editor, test, get, board, scroller, frames, openFixture }) {
  const document = editor.document;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const lane = track => board.querySelector('.lane[data-track="' + track + '"]');
  const clipButton = id => board.querySelector('button.clip[data-clip="' + id + '"]');
  const canvasOf = id => clipButton(id)?.querySelector('canvas.miniaturasClip:not([hidden])');
  const zoom = () => editor.zoomDesdeDeslizador(get('zoom').value);
  const pixel = (canvas, x) => [...canvas.getContext('2d').getImageData(Math.floor(x), Math.floor(canvas.height / 2), 1, 1).data].join(',');
  async function settle(ms = 150) {
    await frames(3);
    await wait(ms);
    await frames(2);
  }
  // Generador falso: un color distinto para cada tiempo y un contador de fotogramas pedidos.
  const requests = [];
  function fakeFrames(asset, time, size) {
    requests.push(asset.id + '@' + time + '#' + size);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'rgb(' + Math.round(time * 37) % 256 + ',' + Math.round(time * 91) % 256 + ',200)';
    ctx.fillRect(0, 0, size, size);
    return Promise.resolve(canvas);
  }

  await test('Móvil: miniaturas de la pista principal con caché', async () => {
    const video = editor.medioDeMiniaturas('toma-a');
    assert(!video.url && !board.querySelector('canvas.miniaturasClip'), 'Sin archivo vinculado no hay miniaturas.');
    editor.fijarGeneradorMiniaturas(fakeFrames);
    video.url = 'blob:prueba-miniaturas';
    try {
      editor.fijarZoomLineaDeTiempo(30);
      editor.seek(28);
      editor.renderTimeline();
      await settle();
      const canvas = canvasOf('v1-5');
      assert(canvas && requests.length, 'El clip vinculado lleva un lienzo con fotogramas pedidos.');
      assert(!canvasOf('v1-4') && !canvasOf('v1-6'), 'Los clips pendientes de vincular no llevan miniatura.');
      assert(!lane(1).querySelector('canvas.miniaturasClip'), 'Solo la pista principal lleva miniaturas.');
      const side = canvas.height, colors = new Set();
      for (let x = side / 2; x < canvas.width; x += side) colors.add(pixel(canvas, x));
      assert(colors.size >= 3 && !colors.has('0,0,0,0'), 'Fotogramas distintos a lo largo del clip: ' + [...colors].join(' '));
      const button = clipButton('v1-5');
      assert(Math.abs(side / Math.min(2, editor.devicePixelRatio || 1) - button.offsetHeight) < 1, 'Una miniatura cada «alto de pista» píxeles.');
      const first = requests.length;
      editor.renderTimeline();
      await settle();
      assert(requests.length === first, 'Redibujar no pide fotogramas nuevos: ' + (requests.length - first));
      assert(canvasOf('v1-5') && pixel(canvasOf('v1-5'), side / 2) !== '0,0,0,0', 'Y se pinta al momento desde la caché.');
      editor.fijarZoomLineaDeTiempo(60);
      await settle();
      const zoomed = requests.length;
      assert(zoomed >= first, 'Al acercar se piden los fotogramas que faltan.');
      editor.fijarZoomLineaDeTiempo(30);
      await settle();
      assert(requests.length === zoomed, 'Volver al zoom anterior no vuelve a decodificar.');
      editor.seek(40);
      await settle();
      const far = requests.length;
      editor.seek(28);
      await settle();
      assert(requests.length === far, 'Volver a una zona ya vista tampoco.');
      assert(new Set(requests).size === requests.length, 'Nunca se pide dos veces el mismo fotograma.');
    } finally {
      delete video.url;
      editor.fijarGeneradorMiniaturas(null);
      editor.renderTimeline();
    }
  });

  await test('Móvil: miniatura real de una imagen importada', async () => {
    const source = document.createElement('canvas');
    source.width = 64;
    source.height = 36;
    const ctx = source.getContext('2d');
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(0, 0, 64, 36);
    const blob = await new Promise(resolve => source.toBlob(resolve, 'image/png'));
    const before = editor.projectContents().assets.length;
    await editor.importFiles([new editor.File([blob], 'miniatura-roja.png', { type: 'image/png' })]);
    document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
    const asset = editor.projectContents().assets.slice(before).find(item => item.name === 'miniatura-roja.png');
    assert(asset, 'Se importa la imagen.');
    editor.insertClip(asset.id, 0, 47);
    const clip = editor.projectContents().clips.find(item => item.asset === asset.id);
    assert(clip, 'Se coloca en la pista principal.');
    editor.seek(48);
    let canvas, color = '';
    for (let i = 0; i < 30 && !color.startsWith('255,0,0'); i++) {
      await settle(50);
      canvas = canvasOf(clip.id);
      color = canvas ? pixel(canvas, Math.min(canvas.width - 1, canvas.height / 2)) : '';
    }
    assert(color.startsWith('255,0,0,'), 'La miniatura es la propia imagen: ' + color);
    await openFixture();
    await frames();
  });

  await test('Móvil: pistas secundarias plegadas que se amplían al usarlas', async () => {
    get('clear').click();
    editor.fijarZoomLineaDeTiempo(30);
    const label = track => board.querySelector('[data-track-label="' + track + '"]');
    const heights = () => [0, 1, 2].map(track => lane(track).offsetHeight);
    const activate = track => { label(track).querySelector('select').focus(); label(track).querySelector('select').blur(); };
    activate(0);
    await frames();
    assert(heights().join() === '64,36,36', 'Principal de 64 px y las demás de 36 px: ' + heights());
    assert(label(1).offsetHeight === 36, 'La etiqueta sigue el alto de su pista.');
    assert(!clipButton('v2-1').querySelector('small').getClientRects().length, 'Las pistas plegadas no muestran el texto secundario.');
    editor.chooseClip(editor.projectContents().clips.find(clip => clip.id === 'v2-1'), false, { keepPlayhead: true });
    await frames();
    assert(heights().join() === '64,64,36', 'Elegir un clip amplía su pista: ' + heights());
    activate(2);
    await frames();
    assert(heights().join() === '64,36,64', 'Tocar la etiqueta amplía esa pista: ' + heights());
    activate(0);
    get('clear').click();
    await frames();
    for (const track of [0, 1, 2]) {
      const rect = lane(track).getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + 2, rect.top + rect.height / 2)?.closest('.lane');
      assert(hit === lane(track), 'Cada pista recibe los puntos de su franja (arrastre entre pistas): ' + track);
    }
    // Selección por área desde la pista plegada V2 hasta la principal.
    editor.seek(31);
    await frames();
    const point = (track, seconds, dy = 0) => {
      const rect = lane(track).getBoundingClientRect();
      return { clientX: rect.left + seconds * zoom(), clientY: rect.top + rect.height / 2 + dy };
    };
    const pointer = (target, phase, position) => target.dispatchEvent(new editor.PointerEvent('pointer' + phase, {
      bubbles: true, cancelable: true, pointerId: 43, pointerType: 'mouse',
      button: phase === 'move' ? -1 : 0, buttons: phase === 'up' ? 0 : 1, ...position,
    }));
    const selected = () => [...board.querySelectorAll('button.clip[aria-pressed="true"]')].map(node => node.dataset.clip).sort().join(',');
    pointer(lane(1), 'down', point(1, 29));
    pointer(lane(0), 'move', point(0, 33));
    pointer(lane(0), 'up', point(0, 33));
    assert(selected() === 'v1-5,v1-6,v2-2', 'La selección por área respeta las alturas: ' + selected());
    get('clear').click();
    await frames();
    pointer(lane(1), 'down', point(1, 29));
    pointer(lane(2), 'move', point(2, 33, -10));
    pointer(lane(2), 'up', point(2, 33, -10));
    assert(selected() === 'a1-1,v2-2', 'También hacia la pista de audio plegada: ' + selected());
    get('clear').click();
  });

  await test('Móvil: separador entre la vista previa y la línea de tiempo', async () => {
    const key = 'editor-movil-alto-vista';
    editor.localStorage.removeItem(key);
    editor.activarModoMovil(false);
    editor.activarModoMovil(true);
    await frames();
    const handle = document.querySelector('.separadorVista'), stage = get('previewStage');
    assert(handle && handle.previousElementSibling.classList.contains('work') && handle.nextElementSibling.classList.contains('timeline'),
      'El separador queda entre la vista previa y la línea de tiempo.');
    assert(handle.getBoundingClientRect().height >= 24, 'Su zona táctil mide al menos 24 px de alto.');
    const initial = stage.offsetHeight, timelineBefore = scroller.offsetHeight;
    const at = y => { const rect = handle.getBoundingClientRect(); return { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 + y }; };
    const pointer = (phase, position) => handle.dispatchEvent(new editor.PointerEvent('pointer' + phase, {
      bubbles: true, cancelable: true, pointerId: 44, pointerType: 'touch', isPrimary: true,
      button: phase === 'move' ? -1 : 0, buttons: phase === 'up' ? 0 : 1, ...position,
    }));
    const drag = async dy => {
      const start = at(0);
      pointer('down', start);
      pointer('move', { ...start, clientY: start.clientY + dy });
      pointer('up', { ...start, clientY: start.clientY + dy });
      await frames();
    };
    await drag(100);
    assert(Math.abs(stage.offsetHeight - initial - 100) <= 2, 'Arrastrar hacia abajo agranda la vista previa: ' + initial + ' → ' + stage.offsetHeight);
    assert(scroller.offsetHeight < timelineBefore, 'Y la línea de tiempo se encoge.');
    const saved = Number(editor.localStorage.getItem(key));
    assert(Math.abs(saved * editor.innerHeight - (stage.offsetHeight + 84)) < 2, 'Se guarda en localStorage: ' + saved);
    editor.activarModoMovil(false);
    assert(!document.querySelector('.separadorVista') && stage.offsetHeight !== initial + 100, 'En PC no hay separador ni alto guardado.');
    editor.activarModoMovil(true);
    await frames();
    assert(Math.abs(stage.offsetHeight - initial - 100) <= 2, 'Al volver se recupera el alto guardado.');
    await drag(-2000);
    assert(Math.abs(stage.offsetHeight + 84 - editor.innerHeight * 0.2) < 2, 'No baja del 20 % del alto.');
    await drag(4000);
    assert(Math.abs(stage.offsetHeight + 84 - editor.innerHeight * 0.6) < 2, 'Ni pasa del 60 %.');
    const tap = () => { pointer('down', at(0)); pointer('up', at(0)); };
    tap();
    tap();
    await frames();
    assert(Math.abs(stage.offsetHeight - initial) <= 1 && editor.localStorage.getItem(key) === null, 'El doble toque lo restablece.');
  });

  await test('Móvil: vibración al dividir y al encajar con el imán (y en PC no)', async () => {
    const navigator = editor.navigator, calls = [];
    navigator.vibrate = pattern => { calls.push(pattern); return true; };
    try {
      const [, second] = editor.projectContents().clips.filter(clip => clip.track === 0).sort((a, b) => a.start - b.start);
      editor.chooseClip(second, false, { keepPlayhead: true });
      editor.seek(second.start + 1);
      get('split').click();
      assert(calls.length === 1 && calls[0] === 10, 'Dividir vibra 10 ms: ' + JSON.stringify(calls));
      get('clear').click();
      editor.seek(2.5);
      get('split').click();
      assert(calls.length === 2, 'También al dividir sin selección.');
      editor.seek(46.5);
      get('split').click();
      assert(calls.length === 2, 'Sin nada que dividir no vibra.');
      await Promise.resolve();
      const guide = get('snapGuide');
      guide.style.left = '120px';
      guide.hidden = false;
      await Promise.resolve();
      assert(calls.length === 3, 'Vibra cuando la guía del imán aparece.');
      guide.style.left = '120px';
      await Promise.resolve();
      assert(calls.length === 3, 'No repite en el mismo punto.');
      guide.hidden = true;
      await Promise.resolve();
      editor.activarModoMovil(false);
      editor.seek(8);
      get('split').click();
      await Promise.resolve();
      get('snapGuide').style.left = '90px';
      get('snapGuide').hidden = false;
      await Promise.resolve();
      assert(calls.length === 3, 'En PC no vibra.');
      get('snapGuide').hidden = true;
    } finally {
      delete navigator.vibrate;
      editor.activarModoMovil(true);
    }
    await openFixture();
    await frames();
  });

  await test('Fuera del modo móvil no hay miniaturas, pliegues ni separador', async () => {
    editor.fijarGeneradorMiniaturas(fakeFrames);
    const video = editor.medioDeMiniaturas('toma-a');
    video.url = 'blob:prueba-miniaturas';
    try {
      editor.activarModoMovil(false);
      editor.renderTimeline();
      await settle();
      assert(!board.querySelector('canvas.miniaturasClip'), 'Sin miniaturas.');
      assert(!board.querySelector('.lane:is(.pistaPrincipal,.pistaAmpliada,.pistaPlegada)'), 'Sin clases de pliegue.');
      assert([0, 1, 2].every(track => lane(track).offsetHeight === 60), 'Todas las pistas con su alto de PC.');
      assert(!document.querySelector('.separadorVista') && !document.body.style.getPropertyValue('--alto-vista'), 'Sin separador.');
    } finally {
      delete video.url;
      editor.fijarGeneradorMiniaturas(null);
      editor.activarModoMovil(true);
      await frames();
    }
  });
}
