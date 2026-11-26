'use strict';

const folderKey = location.pathname;
const folderStore = (mode, operation) => localProjectStore('editor-video-local-carpetas', 'carpetas', mode, operation);
const mediaIdentity = ({ name, size, modified, lastModified }) => JSON.stringify([name, size, modified ?? lastModified]);
const mediaMatchKey = ({ name, size }) => JSON.stringify([name, size]);

function groupMediaFiles(files) {
  const groups = new Map();
  for (const file of files) {
    const key = mediaMatchKey(file);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(file);
  }
  return groups;
}

async function scanMediaFolder(folder, missing) {
  const files = [];
  const folders = [folder];
  const names = new Set(missing.map(asset => asset.name));
  const keys = new Set(missing.map(mediaMatchKey));
  while (folders.length) {
    const { handle, path } = folders.pop();
    try {
      for await (const entry of handle.values()) {
        const entryPath = path + '/' + entry.name;
        if (entry.kind === 'directory') folders.push({ handle: entry, path: entryPath });
        else if (names.has(entry.name)) {
          try {
            const file = await entry.getFile();
            if (keys.has(mediaMatchKey(file))) {
              files.push({ file, path: entryPath });
            }
          } catch { /* Otro archivo de la carpeta puede seguir disponible. */ }
        }
      }
    } catch { /* La subcarpeta puede haber cambiado durante la lectura. */ }
  }
  return files;
}

function chooseMediaMatch(asset, matches) {
  const dialog = element('dialog', 'editorDialog');
  dialog.setAttribute('aria-label', 'Elegir archivo para vincular');
  const options = element('select');
  options.setAttribute('aria-label', 'Archivos coincidentes');
  matches.forEach(({ file, path }, index) => {
    const modified = file.lastModified ? ' · ' + new Date(file.lastModified).toLocaleString() : '';
    options.add(new Option((path || file.name + ' · archivo ' + (index + 1)) + modified, String(index)));
  });
  const actions = element('div', 'actions');
  actions.append(makeButton('Omitir', () => dialog.close('')), makeButton('Vincular', () => dialog.close(options.value), 'primary'));
  dialog.append(element('h2', '', 'Elegir archivo para vincular'),
    element('p', 'hint', 'Hay varias coincidencias para «' + asset.name + '».'), options, actions);
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      const selected = dialog.returnValue === '' ? null : matches[Number(dialog.returnValue)]?.file;
      dialog.remove();
      resolve(selected);
    }, { once: true });
    dialog.showModal();
  });
}

async function linkMediaMatches(missing, files, auto) {
  const groups = groupMediaFiles(files.map(({ file }) => file));
  const paths = new Map(files.map(({ file, path }) => [file, path]));
  let linked = 0, ambiguous = 0;
  for (const asset of missing) {
    const candidates = groups.get(mediaMatchKey(asset));
    if (!candidates?.length) continue;
    if (auto && candidates.length > 1) { ambiguous++; continue; }
    const file = candidates.length === 1 ? candidates[0]
      : await chooseMediaMatch(asset, candidates.map(item => ({ file: item, path: paths.get(item) })));
    if (!file) continue;
    const url = URL.createObjectURL(file);
    try {
      const metadata = asset.kind === 'image' ? await readStillImage(url) : await readFileMedia(file, url);
      if (metadata.kind !== asset.kind) throw new Error('Tipo de medio incompatible');
      const { videoWidth, videoHeight, hasAudio, frameRate } = metadata;
      Object.assign(asset, { file, url, videoWidth, videoHeight, hasAudio, frameRate });
      linked++;
    } catch {
      URL.revokeObjectURL(url);
    }
  }
  return { linked, ambiguous };
}

async function reconnectMedia({ auto = false, files } = {}) {
  if (busy) return;
  const missing = state.assets.filter(asset => !asset.url);
  if (auto && !missing.length) return;
  if (!auto && !files && typeof window.showDirectoryPicker !== 'function') {
    $('mediaFolderInput').click();
    return;
  }

  busy = true;
  updateHistoryButtons();
  const controls = ['open', 'import', 'linkMediaFolder', 'linkMediaFiles'].map($);
  controls.forEach(control => { control.disabled = true; });
  try {
    let folder;
    let remembered = false;
    if (auto) {
      folder = await folderStore('readonly', store => store.get(folderKey));
      if (!folder || await folder.queryPermission({ mode: 'read' }) !== 'granted') return;
    } else if (!files) {
      folder = await window.showDirectoryPicker({ id: 'editor-video-medios', mode: 'read' });
      try {
        await folderStore('readwrite', store => store.put(folder, folderKey));
        remembered = true;
      } catch { /* Se puede usar la carpeta aunque no se pueda recordar. */ }
    }

    const candidates = folder && missing.length
      ? await scanMediaFolder({ handle: folder, path: folder.name }, missing)
      : (files ?? []).map(file => ({ file, path: file.webkitRelativePath }));
    const { linked, ambiguous } = await linkMediaMatches(missing, candidates, auto);
    if (linked) { render(); scheduleRecovery(); }
    if (!auto || linked || ambiguous) {
      const summary = missing.length ? 'Archivos vinculados: ' + linked + ' de ' + missing.length + '.'
        : 'El proyecto no tiene medios pendientes.';
      const next = ambiguous ? ' Hay varias coincidencias. Usa Vincular archivos para elegir.'
        : linked < missing.length ? ' Usa Vincular archivos para seleccionar los originales pendientes.' : '';
      const persistence = remembered ? ' Carpeta recordada para próximas aperturas mientras conserve el permiso.'
        : !auto ? ' Esta selección solo se usa en la sesión actual.' : '';
      notice(summary + next + persistence);
    }
  } catch (error) {
    if (auto || error.name === 'AbortError') return;
    if (error.name === 'SecurityError' || error.name === 'NotSupportedError' || error.name === 'NotAllowedError') {
      $('linkMediaFolder').onclick = () => $('mediaFolderInput').click();
      notice('El navegador no permitió guardar el acceso. Usa Vincular archivos para elegir los medios originales.');
    } else notice('No se han podido leer los medios seleccionados.');
  } finally {
    busy = false;
    controls.forEach(control => { control.disabled = false; });
    updateHistoryButtons();
  }
}

$('linkMediaFolder').onclick = () => reconnectMedia();
$('linkMediaFiles').onclick = () => $('mediaRelinkInput').click();
for (const input of [$('mediaFolderInput'), $('mediaRelinkInput')]) {
  input.onchange = event => {
    const files = [...event.target.files];
    event.target.value = '';
    if (files.length) reconnectMedia({ files });
  };
}
