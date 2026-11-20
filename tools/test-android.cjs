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
    ['android-editor', 'android-timeline', 'android-gestures', 'android-webcodecs']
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
    beginTimelineExport(name, width, height) {
      Object.assign(mock, { name, width, height, samples: [], status: 'Renderizando' });
      return true;
    },
    timelineSample(bytes, last, timestamp, key) { mock.samples.push({ bytes, last, timestamp, key }); return true; },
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

async function testRecoveryAndRelinking(page) {
  const name = 'Montaje recuperable';
  await page.locator('#projectName').fill(name);
  await page.evaluate(() => writeRecovery());
  await page.reload();
  await page.getByRole('button', { name: 'Recuperar «' + name + '»' }).tap();
  assert.equal(await page.locator('#projectName').inputValue(), name);
  assert.equal(await page.evaluate(() => state.clips.length), 2);
  await page.waitForFunction(() => !busy);
  const files = Array.from({ length: 2 }, (_, index) => ({
    name: 'Audio.wav',
    mimeType: 'audio/wav',
    buffer: Buffer.from(String(index).repeat(5)),
  }));
  await page.locator('#mediaRelinkInput').setInputFiles(files);
  await page.getByRole('dialog', { name: 'Elegir archivo para vincular' }).waitFor();
  await page.getByRole('combobox', { name: 'Archivos coincidentes' }).selectOption('1');
  await page.getByRole('button', { name: 'Vincular', exact: true }).tap();
  await page.waitForFunction(() => Boolean(state.assets[0]?.file));
  assert.equal(await page.evaluate(() => state.assets[0].file.text()), '11111');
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
  await page.locator('#startExport').tap();
  await page.waitForFunction(() => mockExport.status === 'saved' || $('exportStatus').textContent.includes('No se completó'));
  const state = await page.evaluate(() => ({ saved: mockExport, message: $('exportStatus').textContent }));
  assert.equal(state.saved.status, 'saved', state.message);
  assert.equal(state.saved.width, width);
  assert.equal(state.saved.height, height);
  assert.equal(state.saved.samples.filter(sample => sample.last).length, 3);
  assert.equal(state.saved.samples[0].key, true);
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
    assert.deepEqual(errors, []);
    console.log('Correcto: carga, gestos, fundidos, recuperación, reenlace, H.264 a 1080p y 4K y acción de compartir.');
  } finally {
    if (browser) await browser.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
