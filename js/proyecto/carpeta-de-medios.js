'use strict';

const folderKey = location.pathname;

async function folderStore(mode, operation) {
  const database = await new Promise((resolve, reject) => {
    const request = indexedDB.open('editor-video-local-carpetas', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('carpetas');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction('carpetas', mode);
      const request = operation(transaction.objectStore('carpetas'));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally { database.close(); }
}

const mediaIdentity = ({ name, size, modified, lastModified }) => JSON.stringify([name, size, modified ?? lastModified]);

function linkFolderFile(file, pending) {
  const key = mediaIdentity(file);
  const assets = pending.get(key);
  if (!assets) return 0;
  for (const asset of assets) Object.assign(asset, { file, url: URL.createObjectURL(file) });
  pending.delete(key);
  return assets.length;
}

async function scanMediaFolder(folder, pending, names) {
  let count = 0;
  const folders = [folder];
  while (folders.length && pending.size) {
    const current = folders.pop();
    try {
      for await (const entry of current.values()) {
        if (entry.kind === 'directory') folders.push(entry);
        else if (names.has(entry.name)) {
          try { count += linkFolderFile(await entry.getFile(), pending); }
          catch { /* Otro archivo de la carpeta puede seguir disponible. */ }
          if (!pending.size) break;
        }
      }
    } catch { /* La subcarpeta puede haber cambiado durante la lectura. */ }
  }
  return count;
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
  $('open').disabled = $('import').disabled = $('linkMediaFolder').disabled = true;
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

    const pending = new Map();
    for (const asset of missing) {
      const key = mediaIdentity(asset);
      if (!pending.has(key)) pending.set(key, []);
      pending.get(key).push(asset);
    }
    let count = 0;
    if (pending.size) {
      if (folder) count = await scanMediaFolder(folder, pending, new Set(missing.map(asset => asset.name)));
      else for (const file of files) count += linkFolderFile(file, pending);
    }

    if (count) render();
    if (!auto || count) {
      const left = missing.length - count;
      const summary = missing.length ? 'Archivos vinculados: ' + count + ' de ' + missing.length + '.' : 'El proyecto no tiene medios pendientes.';
      const next = left ? ' Para los pendientes, selecciona la carpeta que contiene los originales o vuelve a importarlos.' : '';
      const persistence = remembered ? ' Carpeta recordada para próximas aperturas mientras conserve el permiso.' :
        !auto ? ' Esta selección solo se usa en la sesión actual.' : '';
      notice(summary + next + persistence);
    }
  } catch (error) {
    if (auto || error.name === 'AbortError') return;
    if (error.name === 'SecurityError' || error.name === 'NotSupportedError' || error.name === 'NotAllowedError') {
      // La selección de carpeta alternativa se ofrece en el siguiente clic.
      $('linkMediaFolder').onclick = () => $('mediaFolderInput').click();
      notice('El navegador no permitió guardar el acceso. Pulsa de nuevo Vincular carpeta para usarla en esta sesión.');
    } else notice('No se ha podido leer la carpeta de medios.');
  } finally {
    busy = false;
    $('open').disabled = $('import').disabled = $('linkMediaFolder').disabled = false;
    updateHistoryButtons();
  }
}

$('linkMediaFolder').onclick = () => reconnectMedia();
$('mediaFolderInput').onchange = event => {
  const files = [...event.target.files];
  event.target.value = '';
  if (files.length) reconnectMedia({ files });
};
