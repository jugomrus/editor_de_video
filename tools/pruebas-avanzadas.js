'use strict';

async function advancedFixture(editor, length = 3, prepare = () => {}) {
  const pictures = [];
  for (const [index, color] of ['red', 'blue', 'green', 'orange'].entries()) {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 36;
    const context = canvas.getContext('2d');
    context.fillStyle = color;
    context.fillRect(0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    pictures.push({ id: 'imagen-' + index, name: color + '.png', size: blob.size, blob,
      modified: 42, duration: 60, kind: 'image', videoWidth: 64, videoHeight: 36 });
  }
  const meta = {
    version: 5, packageVersion: 1, mediaTypes: pictures.map(() => 'image/png'), name: 'Pruebas avanzadas',
    tracks: pictures.map((_, index) => ({ kind: 'video', name: 'Vídeo ' + (index + 1), muted: false })),
    assets: pictures.map(({ blob, ...asset }) => asset),
    clips: pictures.map((picture, index) => ({ id: 'clip-' + index, asset: picture.id, track: index,
      start: 0, offset: 0, length, layout: { preset: 'split-horizontal', slot: index % 2,
        ...(index >= 2 ? { group: 'pareja-independiente' } : {}) } })),
  };
  prepare(meta);
  const files = [{ name: 'proyecto.json', blob: new Blob([JSON.stringify(meta)]) },
    ...pictures.map(({ blob }, index) => ({ name: 'medios/' + index, blob }))];
  const total = files.reduce((sum, item) => sum + item.blob.size, 0);
  const writes = [];
  const archive = await editor.storeZip(files, new AbortController().signal, (done, size) => {
    if (size === total) writes.push(done);
  });
  return { file: new File([archive], 'prueba.zip', { type: 'application/zip' }), writes, total, pictures };
}

async function runAdvancedEditorTests(editor, test) {
  const closeEnough = (a, b) => Math.abs(a - b) < 1e-8;

  await test('Velocidad progresiva, inversión y división', () => {
    const clip = { start: 2, length: 4, offset: 3, rate: 1, ramp: { from: 0.5, to: 1.5 } };
    assert(closeEnough(editor.clipSourceTime(clip, 4), 4.5), 'La velocidad inicial determina cuánto se avanza al principio.');
    const reversed = { ...clip, reverse: true };
    assert(editor.clipSourceTime(reversed, 2) === 7 && editor.clipSourceTime(reversed, 6) === 3, 'La inversión va del final al inicio.');
    const firstFrame = editor.visualSourceTime(reversed, 2);
    assert(firstFrame < 7 && firstFrame > 6.95, 'El fotograma inicial invertido debe caer dentro del último fotograma de origen.');
    for (const version of [clip, reversed]) {
      const left = editor.clipMotionSlice(version, { ...version, length: 2 });
      const right = editor.clipMotionSlice(version, { ...version, start: 4, length: 2 });
      for (const time of [2, 3, 4, 5, 6]) {
        const original = editor.clipSourceTime(version, time);
        assert(closeEnough(editor.clipTimelineTime(version, original), time), 'El tiempo de origen y el de montaje deben ser inversos.');
        assert(closeEnough(editor.clipSourceTime(time < 4 ? left : right, time), original), 'Dividir debe conservar los fotogramas.');
      }
    }
  });

  await test('Hora local de las grabaciones', () => {
    const timestamp = editor.localRecordingTimestamp(new editor.Date(2026, 10, 27, 9, 51, 3));
    assert(timestamp === '2026-11-27-09-51-03', 'El nombre debe usar la hora local y rellenar los ceros.');
  });

  await test('Estimación visible después de una pausa', () => {
    let now = 0, label;
    const estimate = editor.exportEstimate(() => now);
    for (let second = 0; second <= 12; second++) {
      now = second * 1000;
      label = estimate(second * 0.002);
      if (second < 12) assert(!label, 'Debe esperar a reunir muestras.');
    }
    assert(label, 'Con suficiente avance debe aparecer una estimación.');
    now = 35000;
    assert(estimate(0.026) === label, 'Con datos insuficientes tras una pausa conserva el último valor.');
    assert(!estimate(1), 'Al finalizar se retira la estimación.');
  });

  await test('Lectura y guardado de ZIP con progreso por bytes', async () => {
    const { file, total, writes, pictures } = await advancedFixture(editor);
    const reads = [];
    const { project, media } = await editor.openProjectPackage(file, new AbortController().signal, (done, size) => {
      if (size === total) reads.push(done);
    });
    for (const events of [writes, reads]) {
      assert(events.length >= 5 && events.at(-1) === total, 'Cada archivo contribuye al total de bytes.');
      assert(events.every((bytes, index) => index === 0 || bytes > events[index - 1]), 'El avance debe ser creciente.');
    }
    assert(project.clips.length === 4 && media.size === 4, 'El ZIP debe contener clips y medios.');
    for (const asset of pictures) {
      const loaded = media.get(asset.id);
      assert(loaded.name === asset.name && loaded.size === asset.size && loaded.type === 'image/png', 'Debe conservar el archivo vinculado.');
    }
    const corrupt = new Uint8Array(await file.arrayBuffer());
    corrupt[45] ^= 1;
    let rejected = false;
    try { await editor.openProjectPackage(new File([corrupt], 'dañado.zip')); }
    catch (error) { rejected = /dañados/.test(error.message); }
    assert(rejected, 'Debe detectar cambios en el contenido del ZIP.');
  });

  await test('Cancelar la lectura o el guardado del ZIP', async () => {
    const file = new Blob([new Uint8Array(131072)]);
    const writeController = new AbortController();
    const readController = new AbortController();
    const fixture = await advancedFixture(editor);
    for (const [controller, operation] of [
      [writeController, () => editor.storeZip([{ name: 'dato', blob: file }], writeController.signal, () => writeController.abort())],
      [readController, () => editor.openProjectPackage(fixture.file, readController.signal, () => readController.abort())],
    ]) {
      let aborted = false;
      try { await operation(); } catch (error) { aborted = error.name === 'AbortError'; }
      assert(controller.signal.aborted && aborted, 'Cancelar no debe devolver un ZIP ni un proyecto parcial.');
    }
  });

  await test('Pantalla dividida e imagen en imagen', () => {
    const left = editor.clipLayoutBox({ preset: 'split-horizontal', slot: 0 }, 1920, 1080);
    const right = editor.clipLayoutBox({ preset: 'split-horizontal', slot: 1 }, 1920, 1080);
    const inset = editor.clipLayoutBox({ preset: 'pip-bottom-right', slot: 0 }, 1920, 1080);
    assert(left.x === 0 && right.x === 960 && left.width === right.width && right.width === 960, 'Las dos mitades deben cubrir el encuadre.');
    assert(inset.x > 960 && inset.y > 540 && inset.x + inset.width < 1920, 'El recuadro debe quedar dentro de la esquina.');
  });

  await test('Cambiar una mitad a imagen en imagen limpia su antiguo compañero', async () => {
    const { file } = await advancedFixture(editor);
    assert(await editor.openProject(file, false, false), 'Debe abrir el ZIP con disposiciones antiguas y actuales.');
    const clips = () => editor.projectContents().clips;
    const [a, b, c, d] = clips();
    editor.openClipLayout(a);
    const dialog = [...editor.document.querySelectorAll('dialog[open]')].at(-1);
    const [preset, first, second] = dialog.querySelectorAll('select');
    preset.value = 'pip-bottom-right';
    first.value = a.id;
    second.value = '';
    dialog.querySelector('form').requestSubmit();
    assert(a.layout?.preset === 'pip-bottom-right' && !b.layout, 'El fondo debe recuperar toda la pantalla.');
    assert(c.layout?.group === 'pareja-independiente' && d.layout?.group === c.layout.group, 'Una pareja distinta conserva su disposición.');
    editor.document.getElementById('undo').click();
    const [restoredA, restoredB] = clips();
    assert(restoredA.layout?.slot === 0 && restoredB.layout?.slot === 1, 'Deshacer restaura las dos mitades.');
  });

  await test('Quitar la disposición de una mitad limpia la misma pareja', () => {
    const clips = () => editor.projectContents().clips;
    const [a, b, c, d] = clips();
    editor.chooseClip(c, false);
    editor.openAppliedEffects();
    editor.document.querySelector('#effectsToRemove button[aria-label^="Eliminar"]').click();
    assert(!c.layout && !d.layout, 'Quitar una mitad debe limpiar la pareja.');
    assert(a.layout?.slot === 0 && b.layout?.slot === 1, 'La pareja antigua coincide con una disposición distinta y se conserva.');
    editor.document.getElementById('undo').click();
    assert(clips().every(clip => clip.layout), 'Deshacer recupera la disposición y su compañero.');
  });

  await test('Quitar pantalla dividida solo libera el tramo coincidente', () => {
    const clips = () => editor.projectContents().clips;
    const source = { naturalWidth: 64, naturalHeight: 36 };
    const boxAt = (clip, time) => editor.visualLayerAt(clip, source, 640, 360, 'contain', time).box;
    const undo = editor.document.getElementById('undo');
    for (const index of [0, 2]) {
      const [a, b] = clips().slice(index, index + 2);
      editor.chooseClip(a, false);
      editor.seek(1.5);
      editor.splitClips();
      const [left, right] = clips().filter(clip => clip.track === a.track);
      editor.chooseClip(left, false);
      editor.openAppliedEffects();
      editor.document.querySelector('#effectsToRemove button[aria-label^="Eliminar"]').click();
      assert(!boxAt(left, 1) && !boxAt(b, 1), 'El tramo retirado debe recuperar el encuadre completo.');
      assert(boxAt(right, 1.5)?.x === 0 && boxAt(b, 1.5)?.x === 320,
        'Desde el punto de corte deben verse las dos mitades.');
      const previousFormat = JSON.parse(JSON.stringify(editor.projectContents()));
      previousFormat.clips.find(clip => clip.id === b.id).layout.inactive = [[0, 0.5]];
      const saved = editor.readProject(previousFormat)?.clips.find(clip => clip.id === b.id);
      assert(saved && !('inactive' in saved.layout) && !boxAt(saved, 1) && boxAt(saved, 2)?.x === 320,
        'Al abrir un proyecto anterior se descartan los intervalos y se conserva la pareja.');
      undo.click();
      assert(boxAt(clips().find(clip => clip.id === b.id), 1)?.x === 320, 'Deshacer restaura la mitad del compañero.');
      undo.click();
    }
  });

  await test('Copiar pantalla dividida crea una pareja independiente', () => {
    const clips = () => editor.projectContents().clips;
    const pair = clips().filter(clip => clip.layout?.group === 'pareja-independiente');
    editor.chooseClip(pair[0], false);
    editor.chooseClip(pair[1], true);
    editor.duplicateSelection();
    const copies = clips().filter(clip => clip.start >= 3);
    assert(copies.length === 2 && copies[0].layout?.group && copies[0].layout.group === copies[1].layout?.group &&
      copies[0].layout.group !== pair[0].layout.group, 'La copia debe conservar ambas mitades con un identificador nuevo.');
    editor.removeAppliedEffects([{ key: 'layout', clip: copies[0] }]);
    assert(!copies[0].layout && !copies[1].layout && pair.every(clip => clip.layout), 'Quitar la copia no debe tocar el original.');
  });

  await test('El ZIP pide permiso antes de comprobar los archivos', async () => {
    const { file } = await advancedFixture(editor);
    const originalConfirm = editor.confirm, originalOpen = editor.openProjectPackage;
    const previous = editor.projectContents().clips, order = [];
    let accept = false;
    editor.confirm = () => { order.push('confirmar'); return accept; };
    editor.openProjectPackage = (...args) => { order.push('leer'); return originalOpen(...args); };
    try {
      await editor.openProject(file, false, false);
      assert(order.join() === 'confirmar' && editor.projectContents().clips === previous,
        'Cancelar debe dejar el proyecto abierto intacto y evitar la lectura.');
      order.length = 0;
      accept = true;
      assert(await editor.openProject(file, false, false), 'Aceptar debe abrir el ZIP.');
      assert(order.join() === 'confirmar,leer', 'La confirmación debe preceder a la lectura y aparecer una sola vez.');
    } finally {
      editor.confirm = originalConfirm;
      editor.openProjectPackage = originalOpen;
    }
  });

  await test('La pantalla dividida incluye los tramos del fundido encadenado', async () => {
    const { file } = await advancedFixture(editor, 6, meta => {
      const [a, b] = meta.clips;
      const group = 'pareja-con-fundido';
      Object.assign(a, { start: 2, offset: 2, length: 2, layout: { ...a.layout, group } });
      Object.assign(b, { start: 1.6, length: 0.3, layout: { ...b.layout, group } });
      const outgoing = { ...b, id: 'compañero-salida', start: 4.1 };
      const before = { ...a, id: 'antes', start: 0, offset: 0, layout: undefined };
      const after = { ...a, id: 'después', start: 4, offset: 4, layout: undefined };
      meta.clips.push(before, after, outgoing);
      meta.transitions = [[before, a], [a, after]].map(([from, to]) =>
        ({ from: from.id, to: to.id, type: 'dissolve', duration: 1 }));
    });
    assert(await editor.openProject(file, false, false), 'Debe abrir el proyecto con los fundidos.');
    const clips = editor.projectContents().clips;
    const [a, b] = clips;
    const outgoing = clips.find(clip => clip.id === 'compañero-salida');
    for (const [time, companion] of [[1.75, b], [4.25, outgoing]]) {
      assert(editor.clipLayoutAt(a, time)?.slot === 0 && editor.clipLayoutAt(companion, time)?.slot === 1,
        'Las dos mitades conservan su encuadre durante el tramo extendido del fundido.');
    }
    assert(!editor.clipLayoutAt(a, 1.55) && !editor.clipLayoutAt(a, 3) && !editor.clipLayoutAt(a, 4.45),
      'Sin compañero visible, el clip recupera el encuadre completo incluso durante el fundido.');
    assert(!editor.effectsOnClips([a]).find(item => item.key === 'layout').name.includes('Inactiva'),
      'Coincidir únicamente durante un fundido basta para que la disposición esté activa.');
  });

  await test('La pantalla dividida sigue el solapamiento al mover, ralentizar y recortar', async () => {
    const { file } = await advancedFixture(editor, 6);
    assert(await editor.openProject(file, false, false), 'Debe abrir el proyecto de seis segundos.');
    const clips = () => editor.projectContents().clips;
    const [a, b] = clips();
    const currentB = () => clips().find(clip => clip.id === b.id);
    editor.chooseClip(a, false);
    editor.seek(3);
    editor.splitClips();
    const a2Id = clips().find(clip => clip.track === a.track && clip.start === 3).id;
    const currentA2 = () => clips().find(clip => clip.id === a2Id);
    editor.removeAppliedEffects([{ key: 'layout', clip: clips().find(clip => clip.id === a.id) }]);
    const boxAt = (clip, time) => editor.visualLayerAt(clip, { naturalWidth: 64, naturalHeight: 36 },
      640, 360, 'contain', time).box;
    const assertSplit = at => assert(boxAt(currentA2(), at)?.x === 0 && boxAt(currentB(), at)?.x === 320,
      'Los dos clips ocupan su mitad a los ' + at + ' s.');
    editor.chooseClip(currentB(), false);
    const moveB = start => assert(editor.moveClips([{ ...currentB(), start }]), 'Debe poder mover B.');
    moveB(2);
    assert(!boxAt(currentB(), 2.5) && !boxAt(currentB(), 6), 'B recupera el encuadre completo fuera del solapamiento.');
    assertSplit(4);
    moveB(7);
    assert(!boxAt(currentA2(), 4) && !boxAt(currentB(), 8), 'Cada mitad ocupa el encuadre completo si se separan.');
    editor.openAppliedEffects();
    const list = editor.document.getElementById('effectsToRemove');
    assert(list.textContent.includes('Inactiva (sin otra mitad visible)') &&
      list.querySelector('button[aria-label^="Eliminar"]'), 'La disposición inactiva sigue disponible para quitarla.');
    editor.document.getElementById('removeEffectsDialog').close();
    moveB(0);
    assertSplit(3);
    assert(!editor.effectsOnClips([currentB()]).find(item => item.key === 'layout').name.includes('Inactiva'),
      'El aviso desaparece al volver a coincidir.');
    editor.editClips(editor.planClipRate(currentB(), 0.5), 'Velocidad al 50 %.');
    assert(currentB().length === 12 && !boxAt(currentB(), 2.5) && !boxAt(currentB(), 6),
      'Al duplicar la duración de B, la pantalla dividida sigue limitada a los segundos 3–6.');
    assertSplit(3);
    const trim = editor.trimmedClip(currentA2(), 'end', -1.5);
    assert(editor.applyClipTrim(currentA2(), [trim]), 'Debe recortar A2.');
    assertSplit(4);
    assert(!boxAt(currentB(), 4.5), 'B vuelve al encuadre completo en el nuevo final de A2.');
  });

  await test('Zona difuminada con puntos clave', async () => {
    const near = (a, b) => Math.abs(a - b) < 1e-6;
    const base = { x: 50, y: 50, endX: 50, endY: 50, width: 23, height: 22, strength: 28 };
    const keys = [{ time: 1, x: 10, y: 20, width: 20, height: 20, strength: 20 },
      { time: 3, x: 50, y: 20, width: 40, height: 20, strength: 60 }, { time: 5, x: 90, y: 60, width: 20, height: 30, strength: 20 }];
    const zone = editor.withBlurKeys({ ...base }, keys);
    const clip = { id: 'z', asset: 'a', start: 2, length: 4, offset: 1, blurZone: zone };
    const at = (item, time) => editor.blurZoneAt(item, time);
    assert(near(at(clip, 3).x, 30) && near(at(clip, 3).width, 30) && near(at(clip, 3).strength, 40), 'Interpola entre puntos.');
    assert(at(clip, 2).x === 10 && at(clip, 6).x === 90 && at(clip, 1).x === 10, 'Fuera de los puntos mantiene el más cercano.');
    const left = editor.cropBlurMovement(clip, editor.clipMotionSlice(clip, { ...clip, length: 1.5 }));
    const right = editor.cropBlurMovement(clip, editor.clipMotionSlice(clip, { ...clip, start: 3.5, length: 2.5 }));
    assert(near(at(left, 3).x, 30) && near(at(right, 4.5).x, at(clip, 4.5).x), 'Dividir conserva el recorrido.');
    const fast = { ...clip, rate: 2, length: 2 };
    assert(near(at(fast, 3).x, 50), 'Al acelerar, la zona sigue al mismo fotograma del archivo.');
    const reversed = { ...clip, reverse: true };
    assert(at(reversed, 2).x === 90 && near(at(reversed, 4).x, 50), 'En un clip invertido la zona recorre los puntos al revés.');
    const legacy = { ...clip, blurZone: { ...base, x: 20, endX: 80 } };
    const converted = { ...legacy, blurZone: editor.keyedBlurZone(legacy, legacy.blurZone) };
    assert(converted.blurZone.keys.length === 2 && near(at(converted, 2).x, 20) && near(at(converted, 6).x, 80) &&
      near(at(converted, 4).x, at(legacy, 4).x), 'Convertir inicio y final en puntos conserva el movimiento.');
    const video = { kind: 'video', duration: 10 };
    assert(editor.validBlurZone(clip, video, 'video'), 'Acepta puntos ordenados.');
    for (const wrong of [[keys[1], keys[0]], [{ ...keys[0], width: 1 }], [{ ...keys[0], time: 11 }], []]) {
      assert(!editor.validBlurZone({ blurZone: { ...zone, keys: wrong } }, video, 'video'), 'Rechaza puntos no válidos.');
    }
    const { file } = await advancedFixture(editor, 6, meta => { meta.clips = [{ ...meta.clips[0], layout: undefined }]; });
    const originalConfirm = editor.confirm;
    editor.confirm = () => true;
    try { assert(await editor.openProject(file, false, false), 'Debe abrir el proyecto de la zona difuminada.'); }
    finally { editor.confirm = originalConfirm; }
    const target = editor.projectContents().clips[0];
    editor.seek(3);
    editor.openBlurZone(target);
    const dialog = [...editor.document.querySelectorAll('dialog[open]')].at(-1);
    const [phase] = dialog.querySelectorAll('select');
    assert(phase.value === 'start' && dialog.querySelector('input[type=range]').closest('label').hidden, 'Por defecto edita el inicio.');
    phase.value = 'cursor';
    phase.dispatchEvent(new editor.Event('change', { bubbles: true }));
    const horizontal = [...dialog.querySelectorAll('label')].find(label => label.textContent.startsWith('Centro horizontal (%)')).querySelector('input');
    horizontal.value = '70';
    horizontal.dispatchEvent(new editor.Event('input', { bubbles: true }));
    dialog.querySelector('form').requestSubmit();
    const saved = editor.projectContents().clips[0].blurZone;
    assert(saved.keys?.length === 3 && saved.keys.some(key => near(key.time, 3) && key.x === 70),
      'Editar en el cursor crea un punto entre el inicio y el final.');
    editor.openBlurZone(editor.projectContents().clips[0]);
    const again = [...editor.document.querySelectorAll('dialog[open]')].at(-1);
    const form = again.querySelector('form'), slider = again.querySelector('input[type=range]');
    assert(again.querySelector('select').value === 'cursor' && form.checkValidity(), 'Con puntos clave abre en el cursor y con todos los campos completos.');
    const button = text => [...again.querySelectorAll('button')].find(item => item.textContent.includes(text));
    assert(!button('Eliminar punto').disabled, 'Sobre un punto se puede eliminar.');
    button('Punto anterior').click();
    assert(Number(slider.value) === 0, 'Navega al punto anterior.');
    button('Punto siguiente').click();
    assert(near(Number(slider.value), 3), 'Navega al punto siguiente.');
    button('Eliminar punto').click();
    form.requestSubmit();
    assert(editor.projectContents().clips[0].blurZone.keys.length === 2, 'Eliminar un punto deja los demás.');
    const reopened = { ...editor.readProject(JSON.parse(JSON.stringify(editor.projectContents()))) };
    assert(reopened.clips[0].blurZone.keys.length === 2, 'Los puntos se guardan en el proyecto.');
  });

  await test('Alto contraste y nombres accesibles', () => {
    const document = editor.document;
    const toggle = document.getElementById('toggleContrast');
    const before = toggle.getAttribute('aria-pressed');
    toggle.click();
    assert(toggle.getAttribute('aria-pressed') !== before, 'El estado del botón se comunica a lectores de pantalla.');
    assert(document.querySelector('[aria-label="Pistas y clips"]') && document.querySelector('a[href="#scroller"]'),
      'La línea de tiempo tiene un nombre y un enlace para saltar hasta ella.');
    toggle.click();
  });
}
