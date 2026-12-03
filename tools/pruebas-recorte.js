'use strict';

async function runDirectCropTests(editor, test) {
  const document = editor.document;
  const frame = document.getElementById('previewFrame');
  const iframe = editor.frameElement;
  const savedStyle = iframe.getAttribute('style');
  const wasHidden = iframe.hidden;
  const find = id => editor.projectContents().clips.find(clip => clip.id === id);
  const clip = () => find('clip-0');
  const handle = edge => frame.querySelector('[data-crop-edge="' + edge + '"]');
  const shown = () => [...frame.querySelectorAll('.cropEdgeHandle:not([hidden])')].length;
  const select = id => document.querySelector('button.clip[data-clip="' + id + '"]').click();
  const near = (a, b, tolerance = 0.00001) => Math.abs(a - b) <= tolerance;
  const mediaSize = { videoWidth: 64, videoHeight: 36 };
  const full = { format: 'manual', x: 50, y: 50, width: 100, height: 100 };

  async function openFixture(prepare = () => {}, split = false) {
    const { file } = await advancedFixture(editor, 4, meta => {
      meta.clips = meta.clips.slice(0, split ? 2 : 1);
      if (!split) delete meta.clips[0].layout;
      prepare(meta);
    });
    const confirm = editor.confirm;
    editor.confirm = () => true;
    try { assert(await editor.openProject(file, false, false), 'Debe abrir el proyecto de recorte.'); }
    finally { editor.confirm = confirm; }
    select('clip-0');
    editor.seek(1);
    editor.setCompositionLayout(640, 360, 'contain');
  }

  function pointer(target, phase, x, y) {
    const box = frame.getBoundingClientRect();
    target.dispatchEvent(new editor.PointerEvent('pointer' + phase, {
      bubbles: true, cancelable: true, pointerId: 42, pointerType: 'mouse',
      button: phase === 'move' ? -1 : 0, buttons: phase === 'up' ? 0 : 1,
      clientX: box.left + x * box.width / 640, clientY: box.top + y * box.height / 360,
    }));
  }

  function key(target, value, shiftKey = false) {
    target.dispatchEvent(new editor.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: value, shiftKey }));
  }

  const visual = (item, fit = 'contain') => editor.visualLayerAt(item, mediaSize, 640, 360, fit, 1);
  function draftFor(item, edge, fraction, fit = 'contain') {
    const { rect, box } = visual(item, fit);
    const bounds = editor.clipCropBounds(item.crop ?? full, mediaSize);
    const axis = editor.cropEdgeAxis(rect, edge);
    const amount = (axis.horizontal ? bounds.w : bounds.h) * fraction * rect.drawWidth / bounds.w;
    const gesture = { clip: item, rect, box, source: mediaSize, bounds, cropEdge: edge, point: { x: 0, y: 0 },
      original: editor.compositionTransformAt(item, 1), fit: box && item.layout.preset.startsWith('split') ? 'cover' : fit,
      pixelScale: rect.drawWidth / bounds.w };
    return editor.cropEdgeDraft(gesture, { x: amount * axis.x, y: amount * axis.y });
  }

  function edgePoint(rect, edge) {
    const axis = editor.cropEdgeAxis(rect, edge);
    const span = (axis.horizontal ? rect.drawWidth : rect.drawHeight) * axis.sign / 2;
    return [rect.cx + span * axis.x, rect.cy + span * axis.y];
  }

  iframe.style.cssText = 'position:fixed;left:0;top:0;width:900px;height:1100px;border:0;opacity:0;pointer-events:none';
  iframe.hidden = false;
  try {
    await test('Tiradores de recorte directo y condiciones de visibilidad', async () => {
      await openFixture();
      assert(shown() === 4, 'Una imagen seleccionada muestra los cuatro bordes.');
      await editor.togglePlayback();
      assert(shown() === 0, 'Los tiradores se ocultan durante la reproducción.');
      editor.pause();
      editor.seek(1);
      for (const effect of [
        { brandLogoWidth: 0.12 },
        { cameraKeys: [{ time: 0, ...editor.compositionTransformAt(clip(), 0) }] },
      ]) {
        Object.assign(clip(), effect);
        editor.updateCompositionGeometry();
        assert(shown() === 0, 'El logotipo y los fotogramas clave desactivan el recorte directo.');
        for (const name of Object.keys(effect)) delete clip()[name];
      }
      await openFixture(meta => {
        const original = meta.clips[0];
        meta.clips.push({ ...original, id: 'forma', asset: '@forma', start: 5,
          shape: { type: 'fullFrame', width: 100, height: 100, radius: 0, fill: { kind: 'solid', colors: ['#0b5394'], angle: 90 },
            stroke: 0, strokeColor: '#ffffff', opacity: 100, progress: 100 } });
        meta.clips.push({ ...original, id: 'texto', asset: '@texto', start: 10,
          text: { value: 'Prueba', family: 'Arial', size: 72, weight: 700, italic: false, underline: false, strike: false,
            align: 'center', letterSpacing: 0, lineHeight: 1.2, maxWidth: 85, color: '#ffffff', opacity: 100,
            stroke: 0, strokeColor: '#000000', background: false, backgroundColor: '#000000', padding: 12,
            shadow: false, shadowColor: '#000000', casing: 'original' } });
      });
      select('forma');
      assert(shown() === 0 && frame.querySelectorAll('.frameResizeHandle:not([hidden])').length === 2,
        'Un fondo mantiene sus dos tiradores de tamaño.');
      select('texto');
      assert(shown() === 0, 'Un texto no muestra tiradores de recorte.');
      await openFixture(meta => { meta.assets[0].kind = 'video'; });
      assert(shown() === 4, 'Una capa de vídeo seleccionada también muestra los cuatro bordes.');
    });

    await test('Recorte de un borde con relleno, giro, volteo y disposición', async () => {
      await openFixture(undefined, true);
      for (const [label, edge, opposite, fraction, transform, fit, linked] of [
        ['Encajar', 'bottom', 'top', -0.25, {}, 'contain', false],
        ['Rellenar', 'bottom', 'top', -0.25, {}, 'cover', false],
        ['Giro de 90°', 'bottom', 'top', -0.25, { rotation: 90 }, 'contain', false],
        ['Volteo horizontal', 'right', 'left', 0.25, { flipX: true }, 'contain', false],
        ['Pantalla dividida', 'bottom', 'top', -0.25, {}, 'contain', true],
      ]) {
        const item = { ...clip(), layout: linked ? clip().layout : undefined, transform };
        const before = visual(item, fit);
        const draft = draftFor(item, edge, fraction, fit);
        assert(draft?.changed, label + ': tiene un recorte válido.');
        const after = visual({ ...item, crop: draft.crop, transform: draft.transform }, fit);
        const horizontal = edge === 'right';
        const kept = horizontal ? 'width' : 'height';
        const other = horizontal ? 'height' : 'width';
        assert(draft.crop[kept] === 75 && draft.crop[other] === 100, label + ': solo cambia la medida del borde arrastrado.');
        assert(edgePoint(before.rect, opposite).every((value, i) => near(value, edgePoint(after.rect, opposite)[i], 0.5)),
          label + ': el borde opuesto permanece en su sitio.');
        assert(near(before.rect[horizontal ? 'drawHeight' : 'drawWidth'], after.rect[horizontal ? 'drawHeight' : 'drawWidth'], 0.5),
          label + ': se conserva la medida en pantalla del eje perpendicular.');
        if (horizontal) assert(near(draft.bounds.x, 16), 'El volteo horizontal recorta el lado izquierdo del archivo.');
        if (linked) assert(Boolean(before.box && after.box), 'La pantalla dividida conserva su caja.');
      }
      const minimum = draftFor({ ...clip(), layout: undefined }, 'bottom', -2);
      assert(minimum?.crop.height === 5, 'El recorte no baja del 5 %.');
      const fixed = { ...clip(), layout: undefined, crop: { ...full, format: 'square' } };
      assert(draftFor(fixed, 'bottom', -0.25)?.crop.format === 'manual', 'Arrastrar con un formato fijo lo convierte en manual.');
    });

    await test('Recorte directo, Esc, atajos, doble clic y un solo paso en Deshacer', async () => {
      await openFixture();
      pointer(handle('bottom'), 'down', 320, 348);
      pointer(handle('bottom'), 'move', 320, 258);
      assert(!clip().crop && !frame.querySelector('.cropGhost').hidden, 'La franja se oscurece mientras el recorte es provisional.');
      key(handle('bottom'), 'Escape');
      assert(!clip().crop && !clip().transform && frame.querySelector('.cropGhost').hidden &&
        document.getElementById('undo').disabled, 'Esc conserva el proyecto y el historial.');

      pointer(handle('bottom'), 'down', 320, 348);
      pointer(handle('bottom'), 'move', 320, 258);
      pointer(handle('bottom'), 'up', 320, 258);
      assert(clip().crop?.height === 75 && clip().transform, 'Soltar guarda juntos el recorte y la posición.');
      document.getElementById('undo').click();
      assert(!clip().crop && !clip().transform && document.getElementById('undo').disabled, 'Un Deshacer restaura ambos valores.');
      editor.setCompositionLayout(640, 360, 'contain');
      key(handle('bottom'), 'ArrowUp');
      assert(clip().crop?.height === 99, 'Una flecha mueve el borde un 1 %.');
      key(handle('bottom'), 'ArrowUp', true);
      assert(clip().crop?.height === 94, 'Mayús y flecha mueven el borde un 5 %.');
      handle('bottom').dispatchEvent(new editor.MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      assert(!clip().crop && near(clip().transform.y, 0.5), 'Doble clic restablece el borde y compensa el centro.');
    });

    await test('Recorte directo coherente en vista previa, exportación y proyecto', async () => {
      await openFixture();
      key(handle('bottom'), 'ArrowUp', true);
      const item = clip();
      const { rect, crop } = visual(item);
      const image = frame.querySelector('img.compositionMedia');
      await image.decode();
      const previewInsets = [...image.style.clipPath.matchAll(/[\d.]+(?=%)/g)].map(match => Number(match[0]));
      assert(near(previewInsets[2], 5) && near(parseFloat(image.style.height), 100),
        'La vista previa aplica el recorte al archivo manteniendo su escala.');
      const canvas = editor.document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 360;
      const context = canvas.getContext('2d');
      editor.drawExportFrame(context, canvas, [{ clip: item, asset: mediaSize, media: image }], 'contain', 1, 30, { isolated: true });
      const bottom = rect.cy + rect.drawHeight / 2;
      assert(near(crop.h / crop.height, 0.95) && context.getImageData(320, bottom - 2, 1, 1).data[0] > 200 &&
        context.getImageData(320, bottom + 2, 1, 1).data[0] === 0, 'La exportación recorta en el mismo borde que la vista previa.');
      const saved = new editor.File([JSON.stringify(editor.projectContents())], 'recorte.json');
      const confirm = editor.confirm;
      editor.confirm = () => true;
      try { assert(await editor.openProject(saved, false, false), 'Se puede volver a abrir el proyecto guardado.'); }
      finally { editor.confirm = confirm; }
      assert(JSON.stringify(clip().crop) === JSON.stringify(item.crop) && near(clip().transform.y, item.transform.y),
        'Recorte y transformación se conservan al reabrir.');
    });
  } finally {
    iframe.hidden = wasHidden;
    if (savedStyle === null) iframe.removeAttribute('style');
    else iframe.setAttribute('style', savedStyle);
  }
}
