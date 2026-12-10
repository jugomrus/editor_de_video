'use strict';

function assert(condition, detail) {
  if (!condition) throw new Error(detail);
}

window.addEventListener('load', async () => {
  const results = document.getElementById('results');
  async function test(name, check) {
    const item = document.createElement('li');
    try {
      await check();
      item.textContent = name + ' · Correcto';
      item.dataset.result = 'ok';
    } catch (error) {
      item.textContent = name + ' · ' + error.message;
      item.dataset.result = 'error';
    }
    results.append(item);
  }
  const editor = document.getElementById('editor').contentWindow;
  const textStyle = {
    value: 'Prueba', family: 'Arial', size: 72, weight: 700, italic: false,
    underline: false, strike: false, align: 'center', letterSpacing: 0, lineHeight: 1.2,
    maxWidth: 85, color: '#ffffff', opacity: 100, stroke: 0, strokeColor: '#000000',
    background: false, backgroundColor: '#000000', padding: 12,
    shadow: false, shadowColor: '#000000', casing: 'original',
  };
  await test('Carga del editor', () => assert(editor.document.querySelector('#board .row'), 'No se inicializó la línea de tiempo.'));
  await test('Sombra del texto', () => {
    const fonts = new Map();
    assert(editor.validClipText({ ...textStyle, shadow: true }, fonts), 'Texto antiguo sin ajustes de sombra.');
    assert(editor.validClipText({ ...textStyle, shadow: true, shadowAngle: 45, shadowDistance: 20, shadowBlur: 0 }, fonts),
      'Sombra con ángulo, distancia y desenfoque.');
    assert(!editor.validClipText({ ...textStyle, shadowAngle: 400 }, fonts) && !editor.validClipText({ ...textStyle, shadowBlur: -1 }, fonts),
      'Valores de sombra fuera de rango.');
    assert(editor.shadowReach({ ...textStyle, shadow: true }) === 16, 'El margen de la sombra antigua no cambia.');
  });
  await test('Curvas', () => {
    for (const name of ['linear', 'smooth', 'easeIn', 'easeOut', 'easeInOut', 'backOut', 'spring', 'hold']) {
      assert(editor.animationProgress(name, 0) === 0 && editor.animationProgress(name, 1) === 1, 'Extremos de ' + name);
    }
    assert(editor.animationProgress('spring', 0.25) > 1 && editor.animationProgress('hold', 0.99) === 0,
      'Curvas de rebote y mantenimiento.');
  });
  await test('Claves de proyectos antiguos y nuevos', () => {
    const keys = [{ time: 0, x: 0, y: 0.5, scale: 1 }, { time: 2, x: 1, y: 0.5, scale: 2, opacity: 0.2, blur: 20 }];
    const clip = { start: 4, offset: 0, length: 3, cameraKeys: keys };
    const smooth = editor.compositionTransformAt(clip, 4.5);
    assert(smooth.x === 0.15625 && smooth.opacity > 0.8, 'Suavizado antiguo y valores heredados.');
    clip.cameraKeys = [{ ...keys[0], ease: 'hold' }, keys[1]];
    assert(editor.compositionTransformAt(clip, 5.99).blur === 0, 'Mantenimiento antes de la clave.');
    assert(editor.compositionTransformAt(clip, 6).blur === 20, 'Valor en el punto exacto.');
  });
  await test('Entrada, salida y recorte', () => {
    const clip = { start: 0, length: 2, animIn: { type: 'slideUp', duration: 1, ease: 'linear' },
      animOut: { type: 'fade', duration: 1, ease: 'linear' } };
    assert(editor.presetModifier(clip, 0).y === 0.15, 'Posición al entrar.');
    assert(editor.presetModifier(clip, 1.5).opacity === 0.5, 'Opacidad al salir.');
    const trimmed = editor.fitClipAnimations({ ...clip, length: 0.5 });
    assert(clip.animIn.duration === 1 && trimmed.animIn.duration === 0.25 && trimmed.animOut.duration === 0.25,
      'El recorte conserva los datos de la versión anterior.');
  });
  await test('Curvas de salida y rebote', () => {
    const fade = { start: 0, length: 2, animOut: { type: 'fade', duration: 1, ease: 'easeIn' } };
    assert(editor.presetModifier(fade, 1.5).opacity === 0.875, 'Acelerar conserva más opacidad en la primera mitad.');
    fade.animOut.ease = 'easeOut';
    assert(editor.presetModifier(fade, 1.5).opacity === 0.125, 'Frenar reduce más opacidad en la primera mitad.');
    const pop = { start: 0, length: 1, animIn: { type: 'pop', duration: 1, ease: 'spring' } };
    const expected = 0.3 + 0.7 * editor.animationProgress('spring', 0.25);
    assert(expected > 1 && editor.presetModifier(pop, 0.25).scale === expected, 'El rebote se aplica una vez.');
    assert(editor.presetModifier(pop, 0).opacity === 0 && editor.presetModifier(pop, 0.125).opacity === 0.5 &&
      editor.presetModifier(pop, 0.25).opacity === 1, 'El fundido de entrada ocupa el primer cuarto.');
    const popOut = { start: 0, length: 1, animOut: { ...pop.animIn } };
    assert(editor.presetModifier(popOut, 0.75).opacity === 1 && editor.presetModifier(popOut, 0.875).opacity === 0.5 &&
      editor.presetModifier(popOut, 1).opacity === 0, 'El fundido de salida ocupa el último cuarto.');
    pop.animIn.ease = 'linear';
    assert(Math.abs(editor.presetModifier(pop, 0.5).scale - 0.65) < 1e-8, 'La escala respeta la curva elegida.');
  });
  await test('Cola de vídeo sin evento dequeue', async () => {
    const encoder = Object.assign(new EventTarget(), { encodeQueueSize: 9 });
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(new Error('La cola no se liberó.')), 1000);
    const release = setTimeout(() => { encoder.encodeQueueSize = 8; }, 30);
    try { await editor.waitForVideoQueue(encoder, controller.signal); }
    finally { clearTimeout(deadline); clearTimeout(release); }
    encoder.encodeQueueSize = 9;
    const aborting = new AbortController();
    const reason = new Error('Cancelación de prueba');
    const pending = editor.waitForVideoQueue(encoder, aborting.signal);
    aborting.abort(reason);
    try { await pending; } catch (error) { assert(error === reason, 'Motivo de cancelación.'); return; }
    throw new Error('La espera debe rechazar al cancelar.');
  });
  await test('Proyectos de las versiones 1, 2 y 3', () => {
    const base = { name: 'Prueba', assets: [], clips: [], version: 1, tracks: ['Vídeo 1'] };
    assert(editor.readProject(structuredClone(base)), 'Versión 1.');
    const tracks = [{ kind: 'video', name: 'Vídeo 1', muted: false }];
    assert(editor.readProject({ ...base, version: 2, tracks }), 'Versión 2.');
    const text = { ...textStyle };
    const clips = [{ id: 'prueba', asset: '@texto', track: 0, start: 0, offset: 0, length: 4, text }];
    assert(editor.readProject({ ...base, version: 3, tracks, clips }), 'Versión 3 con texto.');
  });
  await test('Subtítulos SRT y VTT', () => {
    const srt = '\uFEFF1\r\n00:01:02,500 --> 00:01:04,000\r\nUno\r\nDos\r\n';
    const vtt = 'WEBVTT\n\nNOTE comentario\n\n00:01.050 --> 00:02.000 line:90%\nHola';
    assert(editor.parseSrt(srt)[0].text === 'Uno\nDos' && editor.parseSrt(srt)[0].start === 62.5, 'Tiempos y líneas SRT.');
    assert(editor.parseVtt(vtt)[0].start === 1.05, 'Tiempos y metadatos VTT.');
    assert(!editor.activeSubtitle(editor.parseVtt(vtt), 2), 'El final de un intervalo es exclusivo.');
  });
  await test('Plantilla y CSV', () => {
    const project = { ...editor.projectContents(), version: 4, tracks: [{ name: 'Vídeo 1', kind: 'video', muted: false }],
      clips: [{ id: 't1', asset: '@texto', start: 0, offset: 0, length: 2, track: 0,
        text: { ...textStyle, value: 'Hola {{ ciudad }} {n}' },
        textAnim: { type: 'counter', from: 0, to: '{{cifra}}', duration: 1, decimals: 2, stagger: 0, ease: 'linear' } }] };
    const rows = editor.parseCsv('\uFEFFciudad;cifra\r\n"Córdoba; capital";"2,5"\r\n');
    const filled = editor.applyRow(project, { ciudad: rows[1][0], cifra: rows[1][1] });
    assert(filled.clips[0].text.value === 'Hola Córdoba; capital {n}' && filled.clips[0].textAnim.to === 2.5, 'Sustitución.');
    assert(project.clips[0].text.value.includes('{{'), 'La plantilla original conserva sus campos.');
    let rejected = false;
    try { editor.applyRow(project, { ciudad: 'Córdoba' }); } catch { rejected = true; }
    assert(rejected, 'Debe rechazar una columna ausente.');
    const cases = [['1.250', 1250], ['1.250,5', 1250.5], ['-1.234.567,89', -1234567.89],
      ['1.25', 1.25], ['0.125', 0.125], ['-0.500', -0.5], ['007.500', 7.5], ['1,250', 1.25], ['0', 0], [1.25, 1.25]];
    for (const [value, expected] of cases) {
      const interpreted = new Map();
      const result = editor.applyRow(project, { ciudad: 'Córdoba', cifra: value }, undefined, interpreted);
      assert(result.clips[0].textAnim.to === expected, 'Valor incorrecto para «' + value + '».');
      assert(interpreted.get('cifra')?.number === expected && interpreted.get('cifra')?.raw === value, 'Valor mostrado en la vista previa.');
    }
    for (const value of ['1.2.34,5', '   ', '1,2,3']) {
      let invalid = false;
      try { editor.applyRow(project, { ciudad: 'Córdoba', cifra: value }); } catch { invalid = true; }
      assert(invalid, 'Debe rechazar «' + value + '».');
    }
  });
  await test('Precarga de los clips vecinos de un corte', () => {
    const assets = new Map(['a', 'b', 'c'].map(id => [id, { id, kind: 'video', url: 'blob:' + id, duration: 30 }]));
    const clips = [
      { id: 'A', asset: 'a', track: 0, start: 0, offset: 0, length: 2 },
      { id: 'B', asset: 'b', track: 0, start: 2, offset: 5, length: 2 },
      { id: 'C', asset: 'c', track: 0, start: 10, offset: 0, length: 2 },
      { id: 'T', asset: '@texto', track: 0, start: 4, offset: 0, length: 1, text: { ...textStyle } },
    ];
    const options = { clips, asset: id => assets.get(id), kind: () => 'video' };
    const plan = time => {
      const current = clips.filter(clip => clip.start <= time && time < clip.start + clip.length);
      return editor.cutPreloadClips(current, time, options).map(item => item.clip.id + '@' + item.time.toFixed(4)).sort().join(' ');
    };
    assert(plan(1.9) === 'B@2.0000', 'Antes del corte se prepara el primer fotograma del clip siguiente.');
    assert(plan(2) === 'A@1.9667', 'Después del corte se prepara el último fotograma del clip anterior.');
    assert(plan(3.5) === 'A@1.9667', 'Los textos y otros clips generados no se precargan.');
    assert(plan(7) === '', 'Lejos de un corte no se precarga nada.');
  });
  await runAdvancedEditorTests(editor, test);
  await runAreaSelectionTests(editor, test);
  await runDirectCropTests(editor, test);
  await runMobileTests(editor, test);
});
