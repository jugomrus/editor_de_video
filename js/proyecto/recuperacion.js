'use strict';

const recoveryKey = 'editor-video-local:recuperacion:' + location.pathname;
let recoveryTimer, pendingRecovery, recoveryScheduled = false;
let recoveryWrites = 0;
let recoveryQueue = Promise.resolve();

async function localProjectStore(databaseName, storeName, mode, operation) {
  const database = await new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, mode);
      const request = operation(transaction.objectStore(storeName));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally { database.close(); }
}

const recoveryStore = (mode, operation) => localProjectStore('editor-video-local-recuperacion', 'proyectos', mode, operation);

function scheduleRecovery() {
  if (recoveryScheduled) return;
  recoveryScheduled = true;
  queueMicrotask(() => {
    recoveryScheduled = false;
    pendingRecovery = JSON.stringify({ project: projectContents() });
    clearTimeout(recoveryTimer);
    recoveryTimer = setTimeout(() => writeRecovery(pendingRecovery), 350);
  });
}

function writeRecovery(snapshot = JSON.stringify({ project: projectContents() })) {
  clearTimeout(recoveryTimer);
  recoveryTimer = pendingRecovery = undefined;
  const write = ++recoveryWrites;
  const report = text => {
    if (write === recoveryWrites) $('recoveryStatus').textContent = text;
  };
  recoveryQueue = recoveryQueue.then(() => recoveryStore('readwrite', store => store.put(snapshot, recoveryKey)))
    .then(() => { report('Autoguardado local'); return true; })
    .catch(() => { report('Autoguardado no disponible · usa Guardar proyecto'); return false; });
  return recoveryQueue;
}

async function initRecovery() {
  const flush = () => {
    if (pendingRecovery !== undefined) writeRecovery(pendingRecovery);
  };
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
  const button = $('restoreRecovery');
  button.hidden = true;
  const previousWrites = recoveryWrites;
  try {
    const stored = await recoveryStore('readonly', store => store.get(recoveryKey));
    const previous = stored ?? localStorage.getItem(recoveryKey);
    if (previous == null) return;
    const entry = JSON.parse(previous);
    if (previousWrites !== recoveryWrites || dirty || typeof entry?.project?.name !== 'string') return;
    const durable = stored ? true : await writeRecovery(previous);
    if (durable) {
      try { localStorage.removeItem(recoveryKey); } catch { /* El proyecto ya está guardado. */ }
    }
    if (dirty || previousWrites + (stored ? 0 : 1) !== recoveryWrites) return;

    button.hidden = false;
    button.title = 'Recuperar el montaje de la sesión anterior';
    button.textContent = 'Recuperar «' + entry.project.name + '»';
    button.onclick = async () => {
      if (busy) return;
      if (await openProject({ text: async () => JSON.stringify(entry.project) }, true)) button.hidden = true;
    };
  } catch {
    $('recoveryStatus').textContent = 'Autoguardado no disponible · usa Guardar proyecto';
  }
}
