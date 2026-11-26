'use strict';

const undoButton = $('undo');
const redoButton = $('redo');
const undoHistory = [];
const redoHistory = [];
const historyLimit = 50;

function releaseDiscardedAssets(entries) {
  for (const { libraryChange } of entries) {
    const url = libraryChange?.asset.url;
    if (!url || state.assets.some(asset => asset.url === url)) continue;
    if (!undoHistory.some(entry => entry.libraryChange?.asset.url === url) &&
        !redoHistory.some(entry => entry.libraryChange?.asset.url === url)) URL.revokeObjectURL(url);
  }
}

// Las propiedades anidadas de cada clip se sustituyen completas para conservar el historial y las cachés.
function editSnapshot(includeOutput = false) {
  return {
    tracks: state.tracks.map(track => ({ ...track })),
    clips: state.clips.map(clip => clip.transform ? { ...clip, transform: { ...clip.transform } } : { ...clip }),
    transitions: state.transitions.map(transition => ({ ...transition })),
    selection: new Set(state.selection),
    active: state.active,
    time: state.time,
    endingFade,
    markers: state.markers.slice(),
    ...(includeOutput ? { output: Object.fromEntries(previewOptionIds.map(id => [id, $(id).value])) } : {}),
  };
}

function updateHistoryButtons() {
  undoButton.disabled = busy || !undoHistory.length;
  redoButton.disabled = busy || !redoHistory.length;
}

function resetHistory() {
  releaseDiscardedAssets(undoHistory.splice(0).concat(redoHistory.splice(0)));
  updateHistoryButtons();
}

function recordEdit(libraryChange, includeOutput = false) {
  cancelClipDrag();
  endCompositionGesture(true);
  undoHistory.push({ ...editSnapshot(includeOutput), libraryChange });
  const discarded = redoHistory.splice(0);
  if (undoHistory.length > historyLimit) discarded.push(undoHistory.shift());
  releaseDiscardedAssets(discarded);
  dirty = true;
  scheduleRecovery();
  updateHistoryButtons();
}

function restoreEdit(from, to, message) {
  if (busy || !from.length) return;
  cancelClipDrag();
  endCompositionGesture(true);
  pause();
  const { libraryChange, endingFade: savedFade, output, ...snapshot } = from.pop();
  const inverse = editSnapshot(Boolean(output));
  if (libraryChange) {
    const { asset, index, restore } = libraryChange;
    if (restore) state.assets.splice(index, 0, asset);
    else state.assets = state.assets.filter(item => item.id !== asset.id);
    inverse.libraryChange = { ...libraryChange, restore: !restore };
  }
  to.push(inverse);
  endingFade = savedFade;
  if (output) restoreProjectOutput(output);
  Object.assign(state, snapshot, { source: null });
  refreshProjectDirty();
  render();
  updateHistoryButtons();
  notice(message);
}

undoButton.onclick = () => restoreEdit(undoHistory, redoHistory, 'Cambio deshecho.');
redoButton.onclick = () => restoreEdit(redoHistory, undoHistory, 'Cambio rehecho.');
