'use strict';

const trimDurationDialog = $('trimDurationDialog');
const trimDurationInput = $('trimTargetDuration');
const trimDurationSummary = $('trimDurationSummary');
const applyTrimDuration = $('applyTrimDuration');

function durationTrimTargets() {
  return withLinkedClips(selectedClips());
}

function clipsLongerThan(clips, length) {
  return clips.filter(clip => clip.length - length > epsilon);
}

function updateTrimDurationSummary() {
  const clips = durationTrimTargets();
  const length = trimDurationInput.valueAsNumber;
  const valid = Number.isFinite(length) && length >= minimumTrimLength;
  const count = valid ? clipsLongerThan(clips, length).length : 0;
  applyTrimDuration.disabled = !count;
  if (!valid) {
    trimDurationSummary.textContent = 'Indica una duración de al menos 0,01 s.';
    return;
  }
  trimDurationSummary.textContent = count + ' de ' + clips.length +
    ' se recortarán. Los clips de duración igual o inferior se conservarán.';
}

$('trimByDuration').onclick = () => {
  if (busy || !durationTrimTargets().length) return;
  pause();
  syncPreview();
  $('trimDurationForm').reset();
  updateTrimDurationSummary();
  trimDurationDialog.showModal();
};

$('cancelTrimDuration').onclick = () => trimDurationDialog.close();
trimDurationInput.oninput = updateTrimDurationSummary;

$('trimDurationForm').addEventListener('submit', event => {
  event.preventDefault();
  const length = trimDurationInput.valueAsNumber;
  if (busy || !Number.isFinite(length) || length < minimumTrimLength) return;
  const targets = clipsLongerThan(durationTrimTargets(), length);
  if (!targets.length) return;

  const edge = $('trimDurationEdge').value;
  const changes = new Map(targets.map(clip => {
    const removed = clip.length - length;
    const delta = edge === 'start' ? removed : -removed;
    return [clip.id, { ...trimmedClip(clip, edge, delta), length }];
  }));
  const seconds = length.toLocaleString('es-ES', { maximumFractionDigits: 8 });
  const message = targets.length === 1 ? '1 clip recortado' : targets.length + ' clips recortados';
  recordEdit();
  trimDurationDialog.close();
  editClips(state.clips.map(clip => changes.get(clip.id) ?? clip), message + ' a ' + seconds + ' s.');
});
