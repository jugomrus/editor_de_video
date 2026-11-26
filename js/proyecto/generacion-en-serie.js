'use strict';

const batchDialog = $('batchDialog');
let batchInput, batchOriginal, batchController, batchUrl, choosingBatchFolder;
let batchStep = 0;
const showBatchFileName = filePicker($('batchFile'));
const batchPanels = [...batchDialog.querySelectorAll('[data-batch-step]')];
const batchSteps = [...batchDialog.querySelectorAll('.wizardSteps li')];
const batchMappings = new Map();
const batchAssets = new Map();

function releaseBatchAssets() {
  for (const asset of batchAssets.values()) URL.revokeObjectURL(asset.url);
  batchAssets.clear();
}

function restoreBatchPreview() {
  if (!batchOriginal) return;
  Object.assign(state, batchOriginal);
  batchOriginal = undefined;
  renderTimeline();
  renderLibrary();
  updatePreviewFrame();
  syncPreview(true);
}

function displayBatchProject(project, rowIndex) {
  if (!batchOriginal) {
    batchOriginal = Object.fromEntries(['assets', 'clips', 'tracks', 'transitions', 'source', 'time', 'selection', 'active']
      .map(key => [key, state[key]]));
  }
  Object.assign(state, { assets: project.assets, clips: project.clips, tracks: project.tracks,
    transitions: project.transitions, source: null, time: 0, selection: new Set(), active: 0 });
  if (rowIndex !== undefined) {
    const first = state.clips.find(clip => clipTemplateFields(clip).size || batchOriginal.clips.some(original =>
      original.id === clip.id && clipTemplateFields(original).size));
    state.time = first?.start ?? 0;
    renderTimeline();
    updatePreviewFrame();
    syncPreview(true);
  } else rebuildTransitionCuts();
}

async function findBatchMedia(names, sourceAssets, signal) {
  const missing = new Set(names);
  const found = new Map();
  for (const name of names) {
    const matches = sourceAssets.filter(asset => asset.name === name && asset.url);
    if (matches.length === 1) { found.set(name, matches[0]); missing.delete(name); }
    if (batchAssets.has(name)) { found.set(name, batchAssets.get(name)); missing.delete(name); }
  }
  if (!missing.size) return found;
  const folder = await folderStore('readonly', store => store.get(folderKey)).catch(() => null);
  if (!folder || await folder.queryPermission({ mode: 'read' }) !== 'granted') return found;
  const scanned = new Map();
  async function scan(handle, prefix = '') {
    for await (const entry of handle.values()) {
      signal.throwIfAborted();
      const path = prefix + entry.name;
      if (entry.kind === 'directory') await scan(entry, path + '/');
      else for (const key of new Set([path, entry.name])) {
        if (!missing.has(key)) continue;
        scanned.set(key, scanned.has(key) ? null : entry);
      }
    }
  }
  await scan(folder);
  for (const [name, handle] of scanned) {
    if (!handle) continue;
    signal.throwIfAborted();
    const file = await handle.getFile();
    const url = URL.createObjectURL(file);
    try {
      const image = file.type.startsWith('image/') || /\.(png|jpe?g|webp|avif|bmp|gif|svg|ico|heic|heif|tiff?|jxl)$/i.test(file.name);
      const meta = await (image ? readStillImage : readMedia)(url);
      const asset = { ...meta, id: id(), name: file.name, file, url, size: file.size, modified: file.lastModified };
      batchAssets.set(name, asset);
      found.set(name, asset);
    } catch { URL.revokeObjectURL(url); }
  }
  return found;
}

function mappedBatchRow(cells) {
  const row = Object.create(null);
  for (const [field, select] of batchMappings) {
    if (select.value !== '') row[field] = cells[Number(select.value)];
  }
  return row;
}

function batchFileName(row, index, extension, used) {
  const pattern = $('batchPattern').value.trim() || 'Video_{{fila}}';
  const fields = { ...row, fila: index + 1 };
  let stem = pattern.replace(templatePattern, (_, name) => String(fields[name.trim()] ?? ''))
    .replace(/\.(mp4|webm)$/i, '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/[. ]+$/, '').slice(0, 110).trim() || 'Video';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem)) stem = '_' + stem;
  let filename = stem + '.' + extension, suffix = 2;
  while (used.has(filename.toLowerCase())) filename = stem + '_' + suffix++ + '.' + extension;
  used.add(filename.toLowerCase());
  return filename;
}

function showBatchMappings(fields, input) {
  batchMappings.clear();
  const container = $('batchMappings');
  container.replaceChildren();
  for (const field of fields.keys()) {
    const label = element('label', 'exportFormat', field);
    const select = element('select');
    select.append(new Option('Sin asignar', ''), ...input.header.flatMap((name, index) => name ? [new Option(name, index)] : []));
    const match = input.header.findIndex(name => name.toLocaleLowerCase('es') === field.toLocaleLowerCase('es'));
    select.value = match < 0 ? '' : String(match);
    select.onchange = () => {
      restoreBatchPreview();
      $('batchSample').hidden = true;
      $('batchStatus').textContent = '';
      lockBatch(false);
    };
    label.append(select);
    container.append(label);
    batchMappings.set(field, select);
  }
}

function showBatchRows(input) {
  const table = $('batchRows');
  const header = table.createTHead(), body = table.createTBody();
  const heading = header.insertRow();
  heading.append(element('th', '', 'Fila'), ...input.header.map(name => element('th', '', name)));
  input.rows.slice(0, 5).forEach((row, index) => {
    const item = body.insertRow();
    const button = makeButton('Ver fila ' + (index + 1), () => previewBatchRow(index));
    button.type = 'button';
    item.insertCell().append(button);
    input.header.forEach((_, column) => { item.insertCell().textContent = row[column] ?? ''; });
  });
}

function missingBatchFields() {
  return [...batchMappings].filter(([, select]) => !select.value).map(([name]) => name);
}

function lockBatch(locked) {
  $('batchFile').disabled = $('batchFormat').disabled = $('batchPattern').disabled = locked;
  $('batchFile').closest('.filePicker').querySelector('button').disabled = locked;
  for (const select of batchMappings.values()) select.disabled = locked;
  const missing = missingBatchFields();
  for (const button of $('batchRows').querySelectorAll('button')) button.disabled = locked || missing.length > 0;
  $('batchBack').disabled = locked;
  $('batchNext').disabled = locked || !batchInput || (batchStep === 1 && missing.length > 0);
  $('runBatch').disabled = locked || !batchInput || batchStep !== 2;
  $('closeBatch').textContent = batchController ? 'Cancelar' : 'Cerrar';
  $('closeBatch').disabled = Boolean(choosingBatchFolder);
  if (batchStep === 1) {
    $('batchColumnsHint').textContent = missing.length ? 'Asigna una columna a cada campo pendiente: ' + missing.join(', ') + '.' :
      'Comprueba las columnas y abre una fila de muestra para revisar sus valores antes de continuar.';
  }
}

function showBatchStep(step) {
  batchStep = step;
  batchPanels.forEach((panel, index) => {
    panel.hidden = index !== step;
    if (index === step) batchSteps[index].setAttribute('aria-current', 'step');
    else batchSteps[index].removeAttribute('aria-current');
  });
  $('batchBack').hidden = step === 0;
  $('batchNext').hidden = step === 2;
  $('runBatch').hidden = step !== 2;
  $('batchStatus').textContent = '';
  if (step === 2) {
    const count = batchInput.rows.length;
    $('batchSummary').textContent = count === 1 ? 'Se generará un vídeo.' : 'Se generarán ' + count + ' vídeos, uno por fila.';
  }
  lockBatch(false);
}

function clearBatchDownload() {
  if (batchUrl) URL.revokeObjectURL(batchUrl);
  batchUrl = undefined;
  $('batchDownload').removeAttribute('href');
  $('batchDownload').hidden = true;
}

function prepareBatchBase() {
  restoreBatchPreview();
  return { project: { ...projectContents(), version: 4, assets: state.assets }, settings: readExportSettings() };
}

function requestedBatchMedia(project, rows) {
  return new Set(rows.flatMap(row => project.clips.filter(clip => clip.field && Object.hasOwn(row, clip.field))
    .map(clip => String(row[clip.field] ?? '').trim())).filter(Boolean));
}

async function drawBatchPreview(signal) {
  const settings = readExportSettings();
  const plan = buildExportPlan();
  const sequences = plan.visual.map(segments => exportSequence(segments, null, signal));
  const canvas = $('batchSample');
  const { width, height } = exportDimensions(plan.reference, settings);
  const factor = Math.min(1, 720 / Math.max(width, height));
  canvas.width = Math.round(width * factor);
  canvas.height = Math.round(height * factor);
  const clip = state.clips.find(item => item.start === state.time && kindOf(item) === 'video');
  const time = state.time + Math.min(0.75, (clip?.length ?? 0) / 2);
  try {
    const layers = await Promise.all(sequences.map(sequence => sequence.atFrame(time)));
    signal.throwIfAborted();
    drawExportFrame(canvas.getContext('2d'), canvas, layers, settings.fit, time);
    canvas.hidden = false;
  } finally { for (const sequence of sequences) sequence.dispose(); }
}

async function previewBatchRow(index) {
  if (batchController || !batchInput) return;
  const controller = new AbortController();
  batchController = controller;
  lockBatch(true);
  $('batchSample').hidden = true;
  try {
    const { project } = prepareBatchBase();
    const row = mappedBatchRow(batchInput.rows[index]);
    const media = await findBatchMedia(requestedBatchMedia(project, [row]), state.assets, controller.signal);
    controller.signal.throwIfAborted();
    const interpretedNumbers = new Map();
    displayBatchProject(applyRow(project, row, media, interpretedNumbers), index);
    await drawBatchPreview(controller.signal);
    const values = [...interpretedNumbers].map(([field, { raw, number }]) =>
      field + ' («' + raw + '» → ' + String(number).replace('.', ',') + ')');
    const details = values.length ? ' Valores numéricos interpretados: ' + values.join(' · ') + '.' : '';
    $('batchStatus').textContent = 'Vista previa de la fila ' + (index + 1) + '.' + details;
  } catch (error) { $('batchStatus').textContent = error.message; }
  finally { restoreBatchPreview(); batchController = undefined; lockBatch(false); }
}

async function renderBatch(folder) {
  const controller = new AbortController();
  const { signal } = controller;
  batchController = controller;
  $('batchSample').hidden = true;
  lockBatch(true);
  clearBatchDownload();
  const errors = [], files = [], used = new Set();
  let count = 0;
  const canvas = element('canvas');
  const visibility = () => {
    if (document.hidden) controller.abort(new DOMException('Se ocultó la pestaña.', 'AbortError'));
  };
  document.addEventListener('visibilitychange', visibility);
  try {
    const { project, settings } = prepareBatchBase();
    if (folder) for await (const name of folder.keys()) used.add(name.toLowerCase());
    const rows = batchInput.rows.map(mappedBatchRow);
    const media = await findBatchMedia(requestedBatchMedia(project, rows), state.assets, signal);
    const extension = $('batchFormat').value;
    const format = { extension };
    for (const [index, row] of rows.entries()) {
      signal.throwIfAborted();
      const prefix = 'Vídeo ' + (index + 1) + ' de ' + rows.length;
      const status = $('batchStatus');
      status.textContent = prefix + ' · preparando';
      const renderController = new AbortController();
      const abortRender = () => renderController.abort(signal.reason);
      signal.addEventListener('abort', abortRender, { once: true });
      try {
        displayBatchProject(applyRow(project, row, media));
        const plan = buildExportPlan();
        const { width, height } = exportDimensions(plan.reference, settings);
        const config = await canUseWebCodecs(width, height, settings.frameRate, extension, Boolean(plan.audio.length));
        renderController.signal.throwIfAborted();
        if (!config) throw new Error('El navegador no admite la exportación por fotogramas para este formato y tamaño.');
        for (const segment of plan.audio.flat()) {
          if (segment.analyze) segment.analysis = await analyzeClipAudio(segment.clip, segment.asset, segment, renderController.signal);
        }
        const blob = await renderExportFrames(plan, format, canvas, renderController, step => {
          status.textContent = prefix + (step.audio ? ' · mezclando audio' : ' · fotograma ' + step.frame + ' de ' + step.total);
        }, settings, config);
        signal.throwIfAborted();
        const name = batchFileName(row, index, extension, used);
        if (folder) {
          const handle = await folder.getFileHandle(name, { create: true });
          const writer = await handle.createWritable();
          try { await writer.write(blob); signal.throwIfAborted(); await writer.close(); }
          catch (error) { await writer.abort().catch(() => {}); throw error; }
        } else files.push({ name, blob });
        count++;
      } catch (error) {
        signal.throwIfAborted();
        errors.push('Fila ' + (index + 1) + ' · ' + exportErrorMessage(error));
      } finally {
        signal.removeEventListener('abort', abortRender);
      }
    }
  } catch (error) {
    errors.push(signal.aborted ? 'Generación cancelada.' : error.message);
  } finally {
    restoreBatchPreview();
    try {
      if (files.length) {
        $('batchStatus').textContent = 'Preparando ZIP…';
        const blob = await storeZip(files, signal.aborted ? new AbortController().signal : signal);
        batchUrl = URL.createObjectURL(blob);
        const download = $('batchDownload');
        download.href = batchUrl;
        download.download = 'Videos_generados.zip';
        download.hidden = false;
      }
    } catch (error) { errors.push(error.message); }
    $('batchStatus').textContent = count + ' vídeos generados.';
    $('batchErrors').textContent = errors.join('\n');
    document.removeEventListener('visibilitychange', visibility);
    batchController = undefined;
    lockBatch(false);
  }
}

$('openBatch').onclick = () => {
  if (busy) return;
  pause();
  syncPreview();
  const fields = templateFields(projectContents());
  $('batchFields').textContent = fields.size ? [...fields.keys()].join(' · ') :
    'El proyecto no tiene campos. Puedes añadir {{campo}} al texto o asignar un campo a un clip de imagen o vídeo.';
  $('batchStatus').textContent = '';
  batchMappings.clear();
  $('batchErrors').textContent = '';
  $('batchSample').hidden = true;
  for (const key of ['batchMappings', 'batchRows']) $(key).replaceChildren();
  $('batchFile').value = '';
  showBatchFileName();
  batchInput = undefined;
  showBatchStep(0);
  batchDialog.showModal();
};
$('batchFile').onchange = async event => {
  restoreBatchPreview();
  $('batchSample').hidden = true;
  clearBatchDownload();
  $('batchErrors').textContent = '';
  $('batchRows').replaceChildren();
  $('batchMappings').replaceChildren();
  batchMappings.clear();
  batchInput = undefined;
  showBatchStep(0);
  const file = event.target.files[0];
  if (!file) return;
  $('batchStatus').textContent = 'Leyendo el archivo…';
  try {
    const data = await readRows(file);
    if (!batchDialog.open || event.target.files[0] !== file) return;
    batchInput = data;
    showBatchMappings(templateFields(projectContents()), data);
    showBatchRows(data);
    refreshTemplateColumns(data.header);
    $('batchStatus').textContent = data.rows.length + ' filas disponibles.';
  } catch (error) {
    if (!batchDialog.open || event.target.files[0] !== file) return;
    $('batchStatus').textContent = error.message;
  }
  lockBatch(false);
};
$('batchBack').onclick = () => {
  if (batchController || choosingBatchFolder || batchStep === 0) return;
  clearBatchDownload();
  $('batchErrors').textContent = '';
  showBatchStep(batchStep - 1);
};
$('batchNext').onclick = () => {
  if (!batchInput || batchController || choosingBatchFolder || batchStep === 2 ||
      (batchStep === 1 && missingBatchFields().length)) return;
  showBatchStep(batchStep + 1);
  batchPanels[batchStep].querySelector('select,input,button')?.focus();
};
$('runBatch').onclick = async () => {
  if (!batchInput || batchController || choosingBatchFolder || batchStep !== 2 || missingBatchFields().length) return;
  let folder;
  if (typeof window.showDirectoryPicker === 'function') {
    choosingBatchFolder = true;
    lockBatch(true);
    try { folder = await window.showDirectoryPicker({ id: 'editor-videos-generados', mode: 'readwrite' }); }
    catch (error) {
      if (error.name === 'AbortError') return;
      // Los contextos que no permiten elegir carpeta pueden descargar un ZIP.
    } finally {
      choosingBatchFolder = false;
      lockBatch(false);
    }
    if (!batchDialog.open || !batchInput) return;
  }
  renderBatch(folder);
};
$('closeBatch').onclick = () => batchController ? batchController.abort() : batchDialog.close();
batchDialog.addEventListener('cancel', event => { event.preventDefault(); $('closeBatch').click(); });
batchDialog.addEventListener('close', () => {
  restoreBatchPreview();
  releaseBatchAssets();
  clearBatchDownload();
});
