'use strict';

const recoveryKey = 'editor-video-local:recuperacion:' + location.pathname;
let recoveryTimer, pendingRecovery, recoveryScheduled = false;

function readRecovery() {
  try {
    const entry = JSON.parse(localStorage.getItem(recoveryKey));
    return entry && typeof entry.project?.name === 'string' ? entry : null;
  } catch { return null; }
}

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
  try {
    localStorage.setItem(recoveryKey, snapshot);
    $('recoveryStatus').textContent = 'Autoguardado local';
  } catch {
    $('recoveryStatus').textContent = 'Autoguardado no disponible · usa Guardar proyecto';
  }
}

function initRecovery() {
  const entry = readRecovery();
  const button = $('restoreRecovery');
  button.hidden = !entry;
  if (entry) {
    button.title = 'Recuperar el montaje de la sesión anterior';
    button.textContent = 'Recuperar «' + entry.project.name + '»';
    button.onclick = async () => {
      if (busy) return;
      if (await openProject({ text: async () => JSON.stringify(entry.project) }, true)) button.hidden = true;
    };
  }
  window.addEventListener('pagehide', () => {
    if (pendingRecovery !== undefined) writeRecovery(pendingRecovery);
  });
}
