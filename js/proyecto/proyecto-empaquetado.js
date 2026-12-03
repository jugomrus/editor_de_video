'use strict';

const projectArchiveName = 'proyecto.json';
const packageMediaName = index => 'medios/' + index;

async function readStoredZipIndex(file) {
  const tailOffset = Math.max(0, file.size - 65557);
  const tail = new DataView(await file.slice(tailOffset).arrayBuffer());
  let end = tail.byteLength - 22;
  while (end >= 0 && (tail.getUint32(end, true) !== 0x06054b50 ||
      end + 22 + tail.getUint16(end + 20, true) !== tail.byteLength)) end--;
  if (end < 0 || tail.getUint16(end + 4, true) || tail.getUint16(end + 6, true)) throw new Error('El ZIP está dañado o dividido.');
  const count = tail.getUint16(end + 10, true);
  const length = tail.getUint32(end + 12, true), offset = tail.getUint32(end + 16, true);
  if (length > 16 * 1024 * 1024 || offset + length !== tailOffset + end) throw new Error('El índice del ZIP no es válido.');
  const directory = new DataView(await file.slice(offset, offset + length).arrayBuffer());
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const entries = new Map();
  let cursor = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > length || directory.getUint32(cursor, true) !== 0x02014b50) throw new Error('El índice del ZIP está incompleto.');
    const flags = directory.getUint16(cursor + 8, true), method = directory.getUint16(cursor + 10, true);
    const crc = directory.getUint32(cursor + 16, true), packed = directory.getUint32(cursor + 20, true);
    const size = directory.getUint32(cursor + 24, true);
    const label = directory.getUint16(cursor + 28, true), extra = directory.getUint16(cursor + 30, true);
    const comment = directory.getUint16(cursor + 32, true), local = directory.getUint32(cursor + 42, true);
    const next = cursor + 46 + label + extra + comment;
    if (flags & 0x0009 || method !== 0 || packed !== size || next > length || local + 30 > offset) {
      throw new Error('Abre un ZIP guardado con «Guardar proyecto con medios» sin volver a comprimirlo.');
    }
    const name = decoder.decode(new Uint8Array(directory.buffer, cursor + 46, label));
    if (entries.has(name)) throw new Error('El ZIP contiene entradas repetidas.');
    entries.set(name, { local, size, crc, label });
    cursor = next;
  }
  if (cursor !== length) throw new Error('El índice del ZIP está incompleto.');
  return { entries, limit: offset, decoder };
}

async function readPackageEntry(file, index, name, expectedSize, signal, onBytes) {
  const entry = index.entries.get(name);
  if (!entry || (expectedSize !== undefined && entry.size !== expectedSize)) throw new Error('Faltan datos del montaje o de sus medios.');
  const { local, size, crc, label } = entry;
  const header = new DataView(await file.slice(local, local + 30 + label).arrayBuffer());
  if (header.byteLength !== 30 + label || header.getUint32(0, true) !== 0x04034b50 ||
      header.getUint16(26, true) !== label || header.getUint16(8, true) !== 0 ||
      index.decoder.decode(new Uint8Array(header.buffer, 30, label)) !== name) throw new Error('Una entrada del ZIP no es válida.');
  const start = local + 30 + label + header.getUint16(28, true);
  if (start + size > index.limit) throw new Error('El ZIP está incompleto.');
  const blob = file.slice(start, start + size);
  if (await zipChecksum(blob, signal, onBytes) !== crc) throw new Error('El ZIP contiene datos dañados.');
  return blob;
}

async function openProjectPackage(file, signal = new AbortController().signal, onProgress = () => {}) {
  const index = await readStoredZipIndex(file);
  signal.throwIfAborted();
  const total = [...index.entries.values()].reduce((sum, entry) => sum + entry.size, 0);
  let processed = 0;
  const onBytes = bytes => { processed += bytes; onProgress(processed, total); };
  const meta = await readPackageEntry(file, index, projectArchiveName, undefined, signal, onBytes);
  const raw = JSON.parse(await meta.text());
  const project = readProject(raw);
  if (!project || raw.packageVersion !== 1 || !Array.isArray(raw.mediaTypes) || raw.mediaTypes.length !== project.assets.length) {
    throw new Error('Formato de proyecto empaquetado incompatible.');
  }
  const media = new Map();
  for (const [position, asset] of project.assets.entries()) {
    const blob = await readPackageEntry(file, index, packageMediaName(position), asset.size, signal, onBytes);
    const type = raw.mediaTypes[position];
    if (typeof type !== 'string' || type.length > 100 || type && !/^(audio|video|image)\/[\w.+-]+$/i.test(type)) {
      throw new Error('Tipo de archivo multimedia no válido.');
    }
    media.set(asset.id, new File([blob], asset.name, { type, lastModified: asset.modified }));
  }
  signal.throwIfAborted();
  return { project, media };
}

function packageType(file) {
  const type = file.type.split(';')[0].trim();
  return /^(audio|video|image)\/[\w.+-]+$/i.test(type) ? type : '';
}

async function withPackageProgress(title, activity, operation) {
  const dialog = makeEditorDialog(title);
  const progress = element('progress');
  progress.max = 100;
  progress.setAttribute('aria-label', activity);
  const status = element('p', 'hint', activity + '…');
  const controller = new AbortController();
  const report = (done, total) => {
    if (!total || !dialog.open) return;
    const percent = Math.floor(done * 100 / total);
    if (progress.hasAttribute('value') && progress.value === percent) return;
    progress.value = percent;
    status.textContent = activity + ' · ' + percent + ' %';
  };
  dialog.addEventListener('cancel', () => controller.abort(), { once: true });
  dialog.addEventListener('close', () => controller.abort(), { once: true });
  dialog.querySelector('form').append(status, progress, effectAction('Cancelar', () => {
    controller.abort();
    dialog.close();
  }));
  dialog.showModal();
  try {
    const result = await operation(controller.signal, report);
    controller.signal.throwIfAborted();
    return result;
  } finally { if (dialog.open) dialog.close(); }
}

async function saveProjectPackage() {
  if (busy) return;
  $('projectMenu').hidePopover();
  const missing = state.assets.find(asset => !asset.file || !asset.url || asset.file.size !== asset.size);
  if (missing) { notice('Vuelve a vincular «' + missing.name + '» antes de empaquetar el proyecto.'); return; }
  pause();
  syncPreview();
  cancelClipDrag();
  endCompositionGesture(true);
  const project = projectContents();
  const files = state.assets.map((asset, index) => ({ name: packageMediaName(index), blob: asset.file }));
  const metadata = { ...project, packageVersion: 1, mediaTypes: files.map(item => packageType(item.blob)) };
  files.unshift({ name: projectArchiveName, blob: new Blob([JSON.stringify(metadata)], { type: 'application/json' }) });
  try {
    const archive = await withPackageProgress('Guardando proyecto con medios', 'Empaquetando medios',
      (signal, report) => storeZip(files, signal, report));
    const name = safeLocalFilename(project.name.trim() || 'Proyecto') + '.zip';
    downloadLocalFile(archive, name);
    savedProject = JSON.stringify(project);
    dirty = false;
    rememberRecentProject(project, name);
    writeRecovery();
    notice('Proyecto con medios guardado en un archivo ZIP.');
  } catch (error) {
    notice(error.name === 'AbortError' ? 'Guardado cancelado.' : error.message);
  }
}

function relinkSpecificAsset(asset) {
  if (busy) return;
  const picker = $('relinkAssetInput');
  picker.onchange = async () => {
    const file = picker.files[0];
    picker.value = '';
    if (!file || busy || !state.assets.includes(asset)) return;
    busy = true;
    pause();
    updateHistoryButtons();
    const url = URL.createObjectURL(file);
    try {
      const metadata = asset.kind === 'image' ? await readStillImage(url) : await readFileMedia(file, url);
      const required = state.clips.filter(clip => clip.asset === asset.id)
        .reduce((length, clip) => Math.max(length, clip.offset + clipSourceLength(clip)), 0);
      if (metadata.kind !== asset.kind || metadata.duration + epsilon < required) {
        throw new Error('El archivo debe ser del mismo tipo y cubrir todos los tramos utilizados.');
      }
      Object.assign(asset, metadata, { url, file, name: file.name, size: file.size, modified: file.lastModified });
      render();
      refreshProjectDirty();
      notice('Archivo vinculado · ' + file.name);
    } catch (error) {
      URL.revokeObjectURL(url);
      notice('No se pudo vincular «' + file.name + '». ' + error.message);
    } finally {
      busy = false;
      updateHistoryButtons();
      updateSelection();
    }
  };
  picker.click();
}

$('savePackagedProject').onclick = saveProjectPackage;
