'use strict';

const gainInput = $('clipGainDb');
const normalizeInput = $('normalizeClipPeak');
const automaticNoiseButton = $('useAutomaticNoise');
const noiseStrengthInput = $('noiseStrength');
const noiseSampleButton = $('captureNoiseSample');
const compareAudioButton = $('compareClipAudio');
let bypassAudioEnhancement = false;
let enhancementSelectionId = null;
let normalizationPreview;

function updateNormalizationAmount(clip) {
  const output = $('normalizationAmount');
  const asset = assetOf(clip?.asset);
  if (!clip?.normalizePeak || !asset?.file) {
    normalizationPreview?.controller.abort();
    normalizationPreview = undefined;
    output.textContent = clip?.normalizePeak ? 'Vincula el archivo para medir el ajuste.' : '';
    return;
  }
  const range = effectClipRange(clip);
  const key = JSON.stringify([clip.id, range.start, range.end, range.offset, clipRate(clip), clip.ramp, clip.noiseReduction]);
  if (normalizationPreview?.key === key && normalizationPreview.file === asset.file) return;
  normalizationPreview?.controller.abort();
  const controller = new AbortController();
  const { signal } = controller;
  normalizationPreview = { key, file: asset.file, controller };
  output.textContent = 'Midiendo el ajuste…';
  analyzeClipAudio(clip, asset, range, signal).then(result => {
    if (signal.aborted) return;
    const db = 20 * Math.log10(result.normalization);
    const amount = new Intl.NumberFormat('es-ES', { signDisplay: 'exceptZero', maximumFractionDigits: 1 }).format(db);
    output.textContent = 'Ajuste de normalización · ' + amount + ' dB';
  }).catch(error => {
    if (!signal.aborted) output.textContent = error.message;
  });
}

function enhancementClip() {
  const clips = selectedClips().filter(clip => kindOf(clip) === 'audio');
  return clips.length === 1 ? clips[0] : null;
}

function updateAudioEnhancementControls() {
  const clip = enhancementClip();
  if (enhancementSelectionId !== (clip?.id ?? null)) {
    enhancementSelectionId = clip?.id ?? null;
    bypassAudioEnhancement = false;
  }
  const disabled = !clip || busy;
  const noise = clip?.noiseReduction;
  const sample = noise?.mode === 'sample';
  for (const control of [gainInput, normalizeInput, noiseStrengthInput, compareAudioButton]) {
    control.disabled = disabled;
  }
  noiseSampleButton.disabled = disabled || !assetOf(clip?.asset)?.url;
  gainInput.value = clip?.gainDb ?? 0;
  normalizeInput.checked = Boolean(clip?.normalizePeak);
  updateNormalizationAmount(clip);
  automaticNoiseButton.disabled = disabled || !sample;
  $('noiseModeLabel').textContent = sample ? 'Reducción de ruido con muestra' : 'Reducción de ruido automática';
  noiseStrengthInput.value = noise?.strength ?? 0;
  $('noiseStrengthValue').textContent = noiseStrengthInput.value + ' %';
  $('audioEnhancementHint').textContent = !clip ? 'Selecciona un clip de audio.' : sample
    ? 'Muestra del archivo original: ' + noise.from.toFixed(2) + ' a ' + noise.to.toFixed(2) + ' s.'
    : 'Para usar una muestra, coloca el cursor sobre un tramo que solo contenga ruido.';
  compareAudioButton.setAttribute('aria-pressed', String(bypassAudioEnhancement));
  compareAudioButton.textContent = bypassAudioEnhancement ? 'Escuchando sin mejoras · Restaurar' : 'Comparar sin mejoras';
}

function editAudioEnhancement(change) {
  const clip = enhancementClip();
  if (!clip || busy) return;
  pause();
  recordEdit();
  Object.assign(clip, change);
  bypassAudioEnhancement = false;
  if (Object.hasOwn(change, 'gainDb')) renderTimeline();
  else updateAudioEnhancementControls();
  syncPreview(true);
}

gainInput.onchange = () => {
  if (!Number.isFinite(gainInput.valueAsNumber)) return updateAudioEnhancementControls();
  const gainDb = Math.max(minClipGainDb, Math.min(maxClipGainDb, gainInput.valueAsNumber));
  if (gainDb !== (enhancementClip()?.gainDb ?? 0)) editAudioEnhancement({ gainDb });
  else updateAudioEnhancementControls();
};
gainInput.onkeydown = event => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  gainInput.blur();
};
normalizeInput.onchange = () => editAudioEnhancement({ normalizePeak: normalizeInput.checked });
noiseStrengthInput.oninput = () => { $('noiseStrengthValue').textContent = noiseStrengthInput.value + ' %'; };
noiseStrengthInput.onchange = () => {
  const noise = enhancementClip()?.noiseReduction ?? { mode: 'auto' };
  editAudioEnhancement({ noiseReduction: { ...noise, strength: noiseStrengthInput.valueAsNumber } });
};
automaticNoiseButton.onclick = () => {
  editAudioEnhancement({ noiseReduction: { mode: 'auto', strength: enhancementClip()?.noiseReduction?.strength ?? 0 } });
};
noiseSampleButton.onclick = () => {
  const clip = enhancementClip();
  if (!clip || busy) return;
  const from = clipSourceTime(clip, state.time);
  const to = Math.min(clip.offset + clipSourceLength(clip), from + 0.75);
  if (state.source || state.time < clip.start || to - from < 0.1 - epsilon) {
    notice('Sitúa el cursor dentro del clip, al menos 0,1 s de audio original antes del final.');
    return;
  }
  editAudioEnhancement({ noiseReduction: { mode: 'sample', from, to, strength: clip.noiseReduction?.strength || 50 } });
};
compareAudioButton.onclick = () => {
  if (!enhancementClip()) return;
  const wasPlaying = playing || Boolean(previewAudioPreparation);
  pause();
  bypassAudioEnhancement = !bypassAudioEnhancement;
  updateAudioEnhancementControls();
  if (wasPlaying) togglePlayback();
  else syncPreview();
};

function showMixPeak(peak, clipped) {
  const meter = $('mixPeak');
  const db = peak > 0 ? 20 * Math.log10(peak) : -Infinity;
  meter.value = Math.max(-60, Math.min(0, db));
  const label = $('mixPeakLabel');
  const text = clipped ? 'Saturación detectada' : peak > 0 ? db.toFixed(1) + ' dBFS' : 'Silencio';
  if (label.textContent !== text) label.textContent = text;
  label.classList.toggle('clipping', clipped);
}
