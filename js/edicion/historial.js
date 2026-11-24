'use strict';

const undoButton = $('undo');
const redoButton = $('redo');
const undoHistory = [];
const redoHistory = [];
const historyLimit = 50;

// Las propiedades anidadas de cada clip se sustituyen completas para conservar el historial y las cachés.
function editSnapshot() {
  return {
    tracks: state.tracks.map(track => ({ ...track })),
    clips: state.clips.map(clip => clip.transform ? { ...clip, transform: { ...clip.transform } } : { ...clip }),
    transitions: state.transitions.map(transition => ({ ...transition })),
    selection: new Set(state.selection),
    active: state.active,
    time: state.time,
  };
}

function updateHistoryButtons() {
  undoButton.disabled = busy || !undoHistory.length;
  redoButton.disabled = busy || !redoHistory.length;
}

function resetHistory() {
  undoHistory.length = redoHistory.length = 0;
  updateHistoryButtons();
}

function recordEdit() {
  cancelClipDrag();
  endCompositionGesture(true);
  undoHistory.push(editSnapshot());
  if (undoHistory.length > historyLimit) undoHistory.shift();
  redoHistory.length = 0;
  dirty = true;
  scheduleRecovery();
  updateHistoryButtons();
}

function restoreEdit(from, to, message) {
  if (busy || !from.length) return;
  cancelClipDrag();
  endCompositionGesture(true);
  pause();
  to.push(editSnapshot());
  Object.assign(state, from.pop(), { source: null });
  refreshProjectDirty();
  render();
  updateHistoryButtons();
  notice(message);
}

undoButton.onclick = () => restoreEdit(undoHistory, redoHistory, 'Cambio deshecho.');
redoButton.onclick = () => restoreEdit(redoHistory, undoHistory, 'Cambio rehecho.');
