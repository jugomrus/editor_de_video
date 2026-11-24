'use strict';

function assert(condition, detail) {
  if (!condition) throw new Error(detail);
}

window.addEventListener('load', () => {
  const results = document.getElementById('results');
  function test(name, check) {
    const item = document.createElement('li');
    try {
      check();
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
  test('Carga del editor', () => assert(editor.document.querySelector('#board .row'), 'No se inicializó la línea de tiempo.'));
  test('Curvas', () => {
    for (const name of ['linear', 'smooth', 'easeIn', 'easeOut', 'easeInOut', 'backOut', 'spring', 'hold']) {
      assert(editor.animationProgress(name, 0) === 0 && editor.animationProgress(name, 1) === 1, 'Extremos de ' + name);
    }
    assert(editor.animationProgress('spring', 0.25) > 1 && editor.animationProgress('hold', 0.99) === 0,
      'Curvas de rebote y mantenimiento.');
  });
  test('Claves de proyectos antiguos y nuevos', () => {
    const keys = [{ time: 0, x: 0, y: 0.5, scale: 1 }, { time: 2, x: 1, y: 0.5, scale: 2, opacity: 0.2, blur: 20 }];
    const clip = { start: 4, offset: 0, length: 3, cameraKeys: keys };
    const smooth = editor.compositionTransformAt(clip, 4.5);
    assert(smooth.x === 0.15625 && smooth.opacity > 0.8, 'Suavizado antiguo y valores heredados.');
    clip.cameraKeys = [{ ...keys[0], ease: 'hold' }, keys[1]];
    assert(editor.compositionTransformAt(clip, 5.99).blur === 0, 'Mantenimiento antes de la clave.');
    assert(editor.compositionTransformAt(clip, 6).blur === 20, 'Valor en el punto exacto.');
  });
  test('Entrada, salida y recorte', () => {
    const clip = { start: 0, length: 2, animIn: { type: 'slideUp', duration: 1, ease: 'linear' },
      animOut: { type: 'fade', duration: 1, ease: 'linear' } };
    assert(editor.presetModifier(clip, 0).y === 0.15, 'Posición al entrar.');
    assert(editor.presetModifier(clip, 1.5).opacity === 0.5, 'Opacidad al salir.');
    const trimmed = editor.fitClipAnimations({ ...clip, length: 0.5 });
    assert(clip.animIn.duration === 1 && trimmed.animIn.duration === 0.25 && trimmed.animOut.duration === 0.25,
      'El recorte conserva los datos de la versión anterior.');
  });
  test('Proyectos de las versiones 1, 2 y 3', () => {
    const base = { name: 'Prueba', assets: [], clips: [], version: 1, tracks: ['Vídeo 1'] };
    assert(editor.readProject(structuredClone(base)), 'Versión 1.');
    const tracks = [{ kind: 'video', name: 'Vídeo 1', muted: false }];
    assert(editor.readProject({ ...base, version: 2, tracks }), 'Versión 2.');
    const text = { ...textStyle };
    const clips = [{ id: 'prueba', asset: '@texto', track: 0, start: 0, offset: 0, length: 4, text }];
    assert(editor.readProject({ ...base, version: 3, tracks, clips }), 'Versión 3 con texto.');
  });
  test('Subtítulos SRT y VTT', () => {
    const srt = '\uFEFF1\r\n00:01:02,500 --> 00:01:04,000\r\nUno\r\nDos\r\n';
    const vtt = 'WEBVTT\n\nNOTE comentario\n\n00:01.050 --> 00:02.000 line:90%\nHola';
    assert(editor.parseSrt(srt)[0].text === 'Uno\nDos' && editor.parseSrt(srt)[0].start === 62.5, 'Tiempos y líneas SRT.');
    assert(editor.parseVtt(vtt)[0].start === 1.05, 'Tiempos y metadatos VTT.');
    assert(!editor.activeSubtitle(editor.parseVtt(vtt), 2), 'El final de un intervalo es exclusivo.');
  });
  test('Plantilla y CSV', () => {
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
  });
});
