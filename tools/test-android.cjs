'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');

const source = path.resolve(__dirname, '..');
const androidAssets = path.join(source, 'android/app/src/main/assets');
const html = fs.readFileSync(path.join(source, 'Editor de video.html'), 'utf8')
  .replace('media-src blob:', 'connect-src blob:; media-src blob:')
  .replace('</head>', '<link rel="stylesheet" href="android-timeline.css">' +
    ['android-editor', 'android-timeline', 'android-gestures', 'android-export-audio', 'android-webcodecs']
      .map(script => '<script defer src="' + script + '.js"></script>').join('') + '</head>');
const origin = 'https://editor.local';

function routeEditor(route) {
  const file = new URL(route.request().url()).pathname.slice(1);
  if (file === 'editor.html') return route.fulfill({ body: html, contentType: 'text/html; charset=UTF-8' });
  const root = file.startsWith('android-') ? androidAssets : source;
  return route.fulfill({ path: path.join(root, file), contentType: file.endsWith('.js')
    ? 'application/javascript; charset=UTF-8' : 'text/css; charset=UTF-8' });
}

function mockAndroidBridge() {
  const mock = window.mockExport = { samples: [] };
  window.EditorAndroid = {
    pickVideo() {},
    message(text) { mock.message = text; },
    hasSharedVideo() { return Boolean(mock.shared); },
    receiveSharedInChooser() { mock.received = true; return true; },
    setExportRendering(active, keep) { (mock.renderStates ??= []).push([active, keep]); },
    beginTimelineExport(name, width, height, audio) {
      Object.assign(mock, { name, width, height, audio, samples: [], status: 'Renderizando' });
      return true;
    },
    timelineSample(bytes, last, timestamp, key, audio) { mock.samples.push({ bytes, last, timestamp, key, audio }); return true; },
    timelineProgress() {},
    timelineExportStatus() { return mock.status; },
    finishTimelineExport() { mock.status = 'saved'; return true; },
    cancelTimelineExport() { mock.status = 'error:Cancelada'; },
    shareTimelineExport() { mock.sharedResult = true; },
  };
}

async function testGallery(page) {
  const importButton = page.getByRole('button', { name: 'Importar vídeo compartido' });
  await page.evaluate(() => {
    mockExport.shared = true;
    window.offerSharedAndroidVideo();
  });
  const chooser = page.waitForEvent('filechooser');
  await importButton.tap();
  await (await chooser).setFiles([]);
  assert.equal(await page.evaluate(() => mockExport.received), true);
  assert.equal(await importButton.isVisible(), false);
}

async function testGesturesAndFades(page) {
  await page.evaluate(() => {
    const audio = { id: 'audio', name: 'Audio.wav', duration: 42, kind: 'audio', size: 5, modified: 0, url: null };
    state.assets.push(audio);
    const track = appendTrack('audio');
    state.clips.push(
      { id: 'left', asset: audio.id, track, start: 0, offset: 1, length: 10 },
      { id: 'right', asset: audio.id, track, start: 10, offset: 1, length: 30 }
    );
    render();
  });
  const clip = page.locator('button.clip[data-clip=left]');
  await clip.scrollIntoViewIfNeeded();
  const board = page.locator('#scroller');
  const { x, width } = await board.boundingBox();
  const clipBounds = await clip.boundingBox();
  const y = Math.round(clipBounds.y + 26);
  const cx = Math.round(x + width * 0.76);
  const touch = await page.context().newCDPSession(page);
  const points = (...positions) => positions.map((px, id) => ({ x: px, y, id }));
  const send = (type, ...positions) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: points(...positions) });
  await send('touchStart', cx);
  for (let i = 1; i <= 8; i++) await send('touchMove', cx - 18 * i);
  await send('touchEnd');
  await page.waitForFunction(() => $('scroller').scrollLeft > 20);
  assert.equal(await page.evaluate(() => state.clips[0].start), 0);

  await send('touchStart', cx - 55);
  await page.waitForTimeout(140);
  await send('touchStart', cx - 55, cx + 5);
  await send('touchMove', cx - 94, cx + 38);
  await send('touchEnd');
  await page.waitForFunction(() => state.zoom > 36);

  await page.getByRole('button', { name: 'Inicio', exact: true }).tap();
  await clip.scrollIntoViewIfNeeded();
  const next = await clip.boundingBox();
  const point = { x: Math.round(x + 150), y: Math.round(next.y + 28) };
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  await page.waitForFunction(() => !$('scroller').classList.contains('androidTimelinePan'));
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

  await page.evaluate(() => chooseClip(state.clips[0], false));
  await page.getByRole('button', { name: 'Efectos de audio', exact: true }).tap();
  for (const [label, field] of [['Fundido de entrada', 'fadeIn'], ['Fundido de salida', 'fadeOut']]) {
    await page.getByRole('button', { name: label, exact: true }).tap();
    await page.locator('#transitionDuration').fill('0.90');
    await page.getByRole('button', { name: 'Aplicar efecto' }).tap();
    assert.equal(await page.evaluate(field => state.clips[0][field], field), 0.9);
  }
  await page.getByRole('button', { name: 'Cruzar con siguiente' }).tap();
  await page.locator('#transitionDuration').fill('0.50');
  await page.getByRole('button', { name: 'Aplicar efecto' }).tap();
  assert.deepEqual(await page.evaluate(() => state.transitions), [
    { from: 'left', to: 'right', type: 'audioCross', duration: 0.5 },
  ]);
  await page.locator('#closeTools').tap();
}

function sampleWav(value) {
  const length = 8000;
  const wave = Buffer.alloc(44 + 2 * length);
  wave.write('RIFF', 0);
  wave.writeUInt32LE(wave.length - 8, 4);
  wave.write('WAVEfmt ', 8);
  wave.writeUInt32LE(16, 16);
  wave.writeUInt16LE(1, 20);
  wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(8000, 24);
  wave.writeUInt32LE(16000, 28);
  wave.writeUInt16LE(2, 32);
  wave.writeUInt16LE(16, 34);
  wave.write('data', 36);
  wave.writeUInt32LE(length * 2, 40);
  for (let i = 0; i < length; i++) wave.writeInt16LE(value, 44 + i * 2);
  return wave;
}

async function testRecoveryAndRelinking(page) {
  const name = 'Montaje recuperable';
  await page.locator('#projectName').fill(name);
  await page.evaluate(async size => {
    state.assets[0].size = size;
    await recoveryQueue;
    clearTimeout(recoveryTimer);
    pendingRecovery = undefined;
    localStorage.setItem(recoveryKey, JSON.stringify({ project: projectContents() }));
    await recoveryStore('readwrite', store => store.delete(recoveryKey));
  }, sampleWav(1).length);
  await page.reload();
  await page.getByRole('button', { name: 'Recuperar «' + name + '»' }).tap();
  assert.equal(await page.locator('#projectName').inputValue(), name);
  assert.equal(await page.evaluate(() => localStorage.getItem(recoveryKey)), null);
  assert.equal(await page.evaluate(() => state.clips.length), 2);
  await page.waitForFunction(() => !busy);
  const files = Array.from({ length: 2 }, (_, index) => ({
    name: 'Audio.wav',
    mimeType: 'audio/wav',
    buffer: sampleWav(100 + index),
  }));
  await page.locator('#mediaRelinkInput').setInputFiles(files);
  await page.getByRole('dialog', { name: 'Elegir archivo para vincular' }).waitFor();
  await page.getByRole('combobox', { name: 'Archivos coincidentes' }).selectOption('1');
  await page.getByRole('button', { name: 'Vincular', exact: true }).tap();
  await page.waitForFunction(() => Boolean(state.assets[0]?.file));
  assert.equal(await page.evaluate(async () => new DataView(await state.assets[0].file.arrayBuffer()).getInt16(44, true)), 101);
  assert.equal(await page.evaluate(() => state.assets[0].hasAudio), true);
}

async function testExport(page, resolution, width, height, work) {
  await page.evaluate(async () => {
    const image = new File(['<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="red"/></svg>'],
      'Fondo.svg', { type: 'image/svg+xml' });
    state.assets = [];
    state.clips = [];
    state.transitions = [];
    state.tracks = [makeTrack('video', 'Vídeo 1')];
    state.selection = new Set();
    state.time = 0;
    await importFiles([image]);
    insertClip(state.assets[0].id, 0, 0);
    state.clips[0].length = 0.1;
    render();
  });
  await page.locator('#exportOrientation').evaluate(select => { select.value = 'landscape'; });
  await page.locator('#exportResolution').evaluate((select, value) => { select.value = value; }, resolution);
  await page.locator('#exportVideo').tap();
  await page.locator('#exportFormat').selectOption('android-mp4');
  await page.locator('#androidKeepScreenOn').check();
  await page.locator('#startExport').tap();
  await page.waitForFunction(() => mockExport.status === 'saved' || $('exportStatus').textContent.includes('No se completó'));
  const state = await page.evaluate(() => ({ saved: mockExport, message: $('exportStatus').textContent }));
  assert.equal(state.saved.status, 'saved', state.message);
  assert.equal(state.saved.width, width);
  assert.equal(state.saved.height, height);
  assert.equal(state.saved.samples.filter(sample => sample.last).length, 3);
  assert.equal(state.saved.samples[0].key, true);
  assert.deepEqual(state.saved.renderStates.slice(-2), [[true, true], [false, false]]);
  const stream = path.join(work, 'video-' + resolution + '.h264');
  const mp4 = path.join(work, 'video-' + resolution + '.mp4');
  fs.writeFileSync(stream, Buffer.concat(state.saved.samples.map(sample => Buffer.from(sample.bytes, 'base64'))));
  execFileSync('ffmpeg', ['-v', 'error', '-r', '30', '-f', 'h264', '-i', stream, '-c', 'copy', mp4]);
  const output = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,width,height', '-of', 'json', mp4]));
  assert.deepEqual(output.streams[0], { codec_name: 'h264', width, height });
  await page.getByRole('button', { name: 'Compartir MP4' }).tap();
  assert.equal(await page.evaluate(() => mockExport.sharedResult), true);
  await page.locator('#closeExport').tap();
}

async function testLargeMp4(page, work) {
  const original = path.join(work, 'mp4-grande.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=10:d=1',
    '-f', 'lavfi', '-i', 'sine=f=400:r=48000:d=1', '-c:v', 'mpeg4', '-c:a', 'aac', original]);
  const size = fs.statSync(original).size;
  const additional = 257 * 1024 * 1024;
  const padding = Buffer.alloc(8);
  padding.writeUInt32BE(additional);
  padding.write('free', 4, 'ascii');
  fs.appendFileSync(original, padding);
  fs.truncateSync(original, size + additional);
  await page.evaluate(() => {
    const input = document.createElement('input');
    input.type = 'file';
    input.id = 'largeInputTest';
    input.hidden = true;
    document.body.append(input);
  });
  await page.locator('#largeInputTest').setInputFiles(original);
  const extracted = await page.evaluate(async () => {
    const file = $('largeInputTest').files[0];
    file.arrayBuffer = () => { throw new Error('Intento de leer completo el MP4 grande'); };
    const audio = await extractLargeMp4Audio(file, 1024 * 1024);
    const asset = { file, name: file.name, duration: 1 };
    const waveform = await readWaveform(asset);
    const analysis = await analyzeClipAudio({ normalizePeak: true }, asset, { offset: 0, start: 0, end: 1 },
      new AbortController().signal);
    return {
      size: file.size,
      bytes: [...new Uint8Array(await audio.arrayBuffer())],
      peak: Math.max(...waveform.peaks),
      normalization: analysis.normalization,
    };
  });
  assert.ok(extracted.size > 256 * 1024 * 1024);
  assert.ok(extracted.bytes.length < 100000);
  assert.ok(extracted.peak > 0.05);
  assert.ok(extracted.normalization > 1);
  const audioFile = path.join(work, 'pista-extraida.m4a');
  fs.writeFileSync(audioFile, Buffer.from(extracted.bytes));
  const output = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,sample_rate', '-of', 'json', audioFile]));
  assert.deepEqual(output.streams, [{ codec_name: 'aac', sample_rate: '48000' }]);
}

async function testAudioMemoryRegression(page, work) {
  const original = path.join(work, 'movil-107MB.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=navy:s=1920x1080:r=2:d=40',
    '-f', 'lavfi', '-i', 'sine=f=420:r=48000:d=40', '-c:v', 'mpeg4', '-b:a', '144k', '-c:a', 'aac', original]);
  const size = fs.statSync(original).size;
  const target = 107_000_000;
  const padding = Buffer.alloc(8);
  padding.writeUInt32BE(target - size);
  padding.write('free', 4, 'ascii');
  fs.appendFileSync(original, padding);
  fs.truncateSync(original, target);
  await page.locator('#largeInputTest').setInputFiles(original);
  const result = await page.evaluate(async () => {
    const file = $('largeInputTest').files[0];
    file.arrayBuffer = () => { throw new Error('Se intentó cargar completo el vídeo de 107 MB.'); };
    const asset = { id: 'android-memory-regression', file, name: file.name, kind: 'video', duration: 40 };
    const clip = { start: 0, offset: 30, length: 5 };
    const plan = { audio: [[{ asset, clip, start: 0, offset: 30, end: 5 }]], length: 5 };
    const signal = new AbortController().signal;
    const originalEncoder = window.AudioEncoder;
    window.AudioEncoder = class { static async isConfigSupported() { return { supported: true }; } };
    try {
      const mixer = await prepareAndroidAudio(plan, signal);
      let frames = 0, peak = 0;
      await mixer.encodeThrough({ encode(data) {
        const samples = new Float32Array(data.numberOfFrames);
        data.copyTo(samples, { planeIndex: 0 });
        frames += samples.length;
        peak = Math.max(peak, ...samples.map(Math.abs));
      } }, plan.length, signal);
      const waveform = await readWaveform(asset);
      const analyzed = await analyzeClipAudio({ normalizePeak: true }, asset, { offset: 30, start: 0, end: 5 }, signal);
      const fragment = new File([file, new Uint8Array([0, 0, 0, 8, 109, 111, 111, 102])], 'fragmentado.mp4');
      const safeFallback = await audioDecodeSource({ file: fragment, name: fragment.name, kind: 'video' }, 128 * 1024 * 1024);
      let rejectedOverBudget = false;
      try { await audioDecodeSource({ file: fragment, name: fragment.name, kind: 'video' }, 80 * 1024 * 1024); }
      catch { rejectedOverBudget = true; }
      const compact = new Map();
      const demo = new AudioBuffer({ length: 48000, numberOfChannels: 2, sampleRate: 48000 });
      const compactBytes = await retainAndroidAudio([
        { start: 0, offset: 0.25, end: 0.25 }, { start: 0.5, offset: 0.375, end: 0.75 },
      ], demo, compact, 96 * 1024 * 1024, signal);
      const compacted = [...compact.values()];
      return { frames, peak, waveformPeak: Math.max(...waveform.peaks), normalization: analyzed.normalization,
        fallback: safeFallback === fragment, rejectedOverBudget, compactBytes, sharedRange: compacted[0] === compacted[1],
        packed: compacted[0].left instanceof Int16Array, rangeStart: compacted[0].start };
    } finally {
      window.AudioEncoder = originalEncoder;
    }
  });
  assert.equal(result.frames, 240000);
  assert.ok(result.peak > 0.05);
  assert.ok(result.waveformPeak > 0.05);
  assert.ok(result.normalization > 1);
  assert.equal(result.fallback, true);
  assert.equal(result.rejectedOverBudget, true);
  assert.equal(result.compactBytes, 72000);
  assert.ok(result.sharedRange && result.packed);
  assert.equal(result.rangeStart, 12000);
}

async function testLongAudioWindows(page, work) {
  const original = path.join(work, 'origen-330s.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=navy:s=160x90:r=2:d=330', '-f', 'lavfi', '-i',
    'aevalsrc=if(lt(t\\,160)\\,0.1*sin(2*PI*300*t)\\,0.3*sin(2*PI*600*t)):s=48000:d=330',
    '-c:v', 'mpeg4', '-c:a', 'aac', original]);
  await page.locator('#largeInputTest').setInputFiles(original);
  const result = await page.evaluate(async () => {
    const file = $('largeInputTest').files[0];
    file.arrayBuffer = () => { throw new Error('Se intentó leer el original completo.'); };
    const asset = { id: 'long-source', file, name: file.name, kind: 'video', duration: 330 };
    const first = { start: 0, offset: 20.125, length: 2 };
    const second = { start: 3, offset: 300.5, length: 2 };
    const segments = [first, second].map(clip => ({ clip, asset, start: clip.start, offset: clip.offset, end: clip.start + clip.length }));
    const signal = new AbortController().signal;
    const originalEncoder = window.AudioEncoder;
    const originalOffline = window.OfflineAudioContext;
    const referenceFile = await extractLargeMp4Audio(file, 16 * 1024 * 1024);
    const reference = (await new originalOffline(1, 1, 48000).decodeAudioData(await referenceFile.arrayBuffer())).getChannelData(0);
    let biggest = 0;
    window.AudioEncoder = class { static async isConfigSupported() { return { supported: true }; } };
    window.OfflineAudioContext = class extends originalOffline {
      async decodeAudioData(data) {
        const audio = await super.decodeAudioData(data);
        biggest = Math.max(biggest, audio.duration);
        return audio;
      }
    };
    try {
      const mixer = await prepareAndroidAudio({ audio: [segments], length: 5 }, signal);
      const output = new Float32Array(240000);
      let cursor = 0;
      await mixer.encodeThrough({ encode(data) {
        data.copyTo(output.subarray(cursor, cursor + data.numberOfFrames), { planeIndex: 0 });
        cursor += data.numberOfFrames;
      } }, 5, signal);
      let squaredError = 0;
      for (let i = 4000; i < 8000; i++) squaredError += (output[144000 + i] - reference[14424000 + i]) ** 2;
      const rms = Math.sqrt(squaredError / 4000);
      const peak = second => Math.max(...output.subarray(second * 48000, second * 48000 + 10000).map(Math.abs));
      let reads = 0;
      const fake = new File([new Blob([new Uint8Array(17 * 1024 * 1024)])], 'video.webm');
      const slice = fake.slice.bind(fake);
      fake.slice = (start, end) => { reads++; return slice(start, end); };
      const passthrough = await audioDecodeSource({ file: fake, name: fake.name, kind: 'video' }, 32 * 1024 * 1024);
      return { cursor, biggest, rms, first: peak(1), gap: peak(2), second: peak(4), reads, passthrough: passthrough === fake };
    } finally {
      window.AudioEncoder = originalEncoder;
      window.OfflineAudioContext = originalOffline;
    }
  });
  assert.equal(result.cursor, 240000);
  assert.ok(result.biggest >= 2 && result.biggest < 2.3);
  assert.ok(result.rms < 0.006, `El audio extraído perdió la posición original: ${result.rms}`);
  assert.ok(result.first > 0.08 && result.first < 0.12);
  assert.equal(result.gap, 0);
  assert.ok(result.second > 0.26 && result.second < 0.34);
  assert.equal(result.reads, 1);
  assert.equal(result.passthrough, true);
}

async function testNativeAudioPaths(page) {
  await page.evaluate(async bytes => {
    const wave = new File([Uint8Array.from(bytes)], 'Mezcla.wav', { type: 'audio/wav' });
    await importFiles([wave]);
    const asset = state.assets.find(item => item.name === 'Mezcla.wav');
    const track = appendTrack('audio');
    state.clips.push({ id: 'with-sound', asset: asset.id, track, start: 0, offset: 0, length: 0.1, gainDb: -6 });
    render();
    window.originalAudioEncoder = window.AudioEncoder;
    window.AudioEncoder = class {
      static async isConfigSupported() { return { supported: false }; }
    };
  }, [...sampleWav(10000)]);
  await page.locator('#exportVideo').tap();
  await page.locator('#exportFormat').selectOption('android-mp4');
  const dismissed = page.waitForEvent('dialog').then(dialog => {
    assert.match(dialog.message(), /¿Exportar sin sonido\?/);
    return dialog.dismiss();
  });
  await page.locator('#startExport').tap();
  await dismissed;
  await page.waitForFunction(() => $('exportStatus').textContent === 'Renderizado cancelado.');

  const accepted = page.waitForEvent('dialog').then(dialog => dialog.accept());
  await page.locator('#startExport').tap();
  await accepted;
  await page.waitForFunction(() => $('exportStatus').textContent.startsWith('MP4 guardado'));
  assert.equal(await page.evaluate(() => mockExport.audio), false);
  await page.locator('#closeExport').tap();

  await page.evaluate(() => {
    window.AudioEncoder = class {
      static async isConfigSupported() { return { supported: true }; }
      constructor(callbacks) { this.callbacks = callbacks; this.state = 'configured'; this.encodeQueueSize = 0; }
      configure(config) { mockExport.aacConfig = config; }
      encode(data) {
        const pcm = new Float32Array(data.numberOfFrames);
        data.copyTo(pcm, { planeIndex: 0 });
        mockExport.firstAudio ??= pcm[10];
        this.callbacks.output({ byteLength: 2, timestamp: data.timestamp, type: 'key',
          copyTo(target) { target.set([0xa0, 0x12]); } });
      }
      async flush() {}
      close() { this.state = 'closed'; }
    };
  });
  await page.locator('#exportVideo').tap();
  await page.locator('#exportFormat').selectOption('android-mp4');
  await page.locator('#startExport').tap();
  await page.waitForFunction(() => $('exportStatus').textContent.startsWith('MP4 guardado') ||
    $('exportStatus').textContent.startsWith('No se completó'));
  const actual = await page.evaluate(() => ({
    audio: mockExport.audio, status: $('exportStatus').textContent,
    config: mockExport.aacConfig, sample: mockExport.firstAudio,
    timestamps: mockExport.samples.filter(sample => sample.audio).map(sample => sample.timestamp),
  }));
  assert.equal(actual.audio, true, actual.status);
  assert.match(actual.status, /^MP4 guardado/);
  assert.equal(actual.config.codec, 'mp4a.40.2');
  assert.ok(Math.abs(actual.sample - (10000 / 32768) * 10 ** (-6 / 20)) < 0.025);
  assert.deepEqual(actual.timestamps, [0, 21333, 42667, 64000, 85333]);
  await page.locator('#closeExport').tap();
  await page.evaluate(() => { window.AudioEncoder = window.originalAudioEncoder; });
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'editor-android-'));
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH,
      args: process.env.CHROMIUM_SINGLE_PROCESS ? ['--no-sandbox', '--single-process', '--no-zygote'] : [],
    });
    const page = await browser.newPage({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route(origin + '/**', routeEditor);
    await page.addInitScript(mockAndroidBridge);
    await page.goto(origin + '/editor.html');
    await testGallery(page);
    await testGesturesAndFades(page);
    await testRecoveryAndRelinking(page);
    await testExport(page, '1080', 1920, 1080, work);
    await testExport(page, '2160', 3840, 2160, work);
    await testNativeAudioPaths(page);
    await testLargeMp4(page, work);
    await testAudioMemoryRegression(page, work);
    await testLongAudioWindows(page, work);
    assert.deepEqual(errors, []);
    console.log('Correcto: carga, gestos, fundidos, recuperación, reenlace, H.264 en calidad a 1080p y 4K, mezcla y contrato AAC simulado, pantalla activa, audio conservado en el caso de 107 MB, extracción en más de 256 MiB, recortes AAC en un MP4 de 330 s y acción de compartir.');
  } finally {
    if (browser) await browser.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
