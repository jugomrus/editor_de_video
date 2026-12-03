'use strict';

const clipRateDialog = $('clipRateDialog');
const durationInput = $('clipNewDuration');
const rateInput = $('clipNewRate');
const fixedSpeedClip = clip => isStillKind(assetOf(clip.asset)?.kind);
const clipRateValue = value => String(Number(value.toPrecision(10)));
let rateClip, rateField;

function clipRateTarget(selected = selectedClips()) {
  const first = selected[0];
  if (!first) return null;
  if (selected.length > 1 && (!first.linkId || selected.some(clip => clip.linkId !== first.linkId))) return null;
  return first;
}

function planClipRate(clip, rate) {
  const originals = withLinkedClips([clip]);
  const changes = originals.map(original => fitClipAnimations({
    ...original, length: clipSourceLength(original) / rate, ramp: undefined, rate: rate === 1 ? undefined : rate,
  }));
  const byId = new Map(changes.map(change => [change.id, change]));
  if (!canPlace(changes, new Set(byId.keys()))) return null;
  return state.clips.map(original => byId.get(original.id) ?? original);
}

function openClipRate() {
  if (busy || !(rateClip = clipRateTarget())) return;
  pause();
  syncPreview();
  rateField = null;
  durationInput.value = clipRateValue(rateClip.length);
  const fixed = fixedSpeedClip(rateClip);
  rateInput.disabled = fixed;
  rateInput.closest('label').hidden = fixed;
  $('clipRateTitle').textContent = fixed ? 'Duración del clip' : 'Duración y velocidad';
  $('clipRateHint').textContent = fixed ? 'Indica cuánto debe durar el clip en el montaje.' :
    'Cambia la duración o la velocidad y el editor calculará el otro valor.' +
    (rateClip.linkId ? ' El ajuste se aplica al vídeo y a su audio vinculado.' : '');
  rateInput.value = clipRateValue(clipRate(rateClip) * 100);
  $('clipRateName').textContent = assetOf(rateClip.asset).name +
    (rateClip.linkId ? ' · Vídeo y audio vinculados' : '');
  $('clipRateError').textContent = '';
  clipRateDialog.showModal();
}

function updateClipRateInputs(field) {
  rateField = field;
  $('clipRateError').textContent = '';
  if (fixedSpeedClip(rateClip)) return;
  const length = clipSourceLength(rateClip);
  const other = field === durationInput ? rateInput : durationInput;
  const value = field === durationInput ? length / field.valueAsNumber * 100 : length / (field.valueAsNumber / 100);
  other.value = Number.isFinite(value) && value > 0 ? clipRateValue(value) : '';
}

async function applyClipRate(event) {
  event.preventDefault();
  if (busy || !rateClip || !state.clips.includes(rateClip)) return;
  if (!rateField) { clipRateDialog.close(); return; }
  if (fixedSpeedClip(rateClip)) {
    const length = durationInput.valueAsNumber;
    const change = fitClipAnimations({ ...rateClip, length });
    if (!(length > epsilon) || rateClip.offset + length > assetOf(rateClip.asset).duration ||
        !canPlace([change], new Set([rateClip.id]))) {
      $('clipRateError').textContent = 'Introduce una duración positiva que quepa en el espacio disponible de la pista.';
      return;
    }
    if (Math.abs(length - rateClip.length) <= epsilon) { clipRateDialog.close(); return; }
    if (endOf(change) > duration() + epsilon &&
        !(await confirmMontageExtension(endOf(change)))) return;
    recordEdit();
    clipRateDialog.close();
    editClips(state.clips.map(clip => clip.id === change.id ? change : clip), 'Duración actualizada.');
    return;
  }
  const value = rateField === durationInput ? clipSourceLength(rateClip) / durationInput.valueAsNumber : rateInput.valueAsNumber / 100;
  const error = $('clipRateError');
  if (!Number.isFinite(value) || value < minimumClipRate - epsilon || value > maximumClipRate + epsilon) {
    error.textContent = 'Elige una duración que corresponda a una velocidad entre 25 % y 400 %.';
    return;
  }
  const rate = Math.max(minimumClipRate, Math.min(maximumClipRate, value));
  if (!rateClip.ramp && Math.abs(clipRate(rateClip) - rate) <= epsilon) { clipRateDialog.close(); return; }
  const clips = planClipRate(rateClip, rate);
  if (!clips) {
    error.textContent = 'Falta espacio para alargar el clip en su pista o en la del audio vinculado.';
    return;
  }

  recordEdit();
  clipRateDialog.close();
  editClips(clips, 'Duración y velocidad actualizadas' + (rateClip.linkId ? ' en el vídeo y su audio vinculado.' : '.'));
}

$('editClipRate').onclick = openClipRate;
$('cancelClipRate').onclick = () => clipRateDialog.close();
$('clipRateForm').addEventListener('submit', applyClipRate);
durationInput.oninput = () => updateClipRateInputs(durationInput);
rateInput.oninput = () => updateClipRateInputs(rateInput);
