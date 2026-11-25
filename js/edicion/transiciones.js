'use strict';

const transitionTypes = {
  black: 'Fundido a negro',
  white: 'Fundido a blanco',
  wipe: 'Cortinilla horizontal a negro',
  dissolve: 'Fundido encadenado',
  audioCross: 'Fundido cruzado de audio',
};
const transitionDialog = $('transitionDialog');
const transitionDurationInput = $('transitionDuration');
const transitionTypeInput = $('transitionType');
const transitionHint = $('transitionHint');
const minTransitionDuration = 0.1;
const effectDragType = 'application/x-editor-effect';
let transitionCuts = new Map();
let crossfades = new Map();
const transitionLayers = new Map();
let editingEffect, draggedEffect, selectedEffect;

const isCrossfade = type => type === 'dissolve' || type === 'audioCross';

function crossfadeHandles(left, right, getAsset) {
  const outgoing = getAsset(left.asset), incoming = getAsset(right.asset);
  return {
    before: Math.min(left.length / 2, isStillKind(incoming.kind) ? Infinity : right.offset / clipRate(right)),
    after: Math.min(right.length / 2, isStillKind(outgoing.kind) ? Infinity :
      Math.max(0, outgoing.duration - left.offset - clipSourceLength(left)) / clipRate(left)),
  };
}

function transitionLimit(left, right, type, getAsset = assetOf) {
  let available = Math.min(left.length, right.length);
  if (isCrossfade(type)) {
    const { before, after } = crossfadeHandles(left, right, getAsset);
    available = before + after;
  }
  return Math.floor(Math.min(3, available) * 100 + epsilon) / 100;
}

function readTransitions(value, clips, tracks, getAsset) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const byId = new Map(clips.map(clip => [clip.id, clip]));
  const seen = new Set();
  const result = [];
  for (const transition of value) {
    if (!transition || typeof transition.type !== 'string' || !Object.hasOwn(transitionTypes, transition.type) ||
        !Number.isFinite(transition.duration) || transition.duration < minTransitionDuration ||
        transition.duration > 3 || seen.has(transition.to)) return null;
    const left = byId.get(transition.from), right = byId.get(transition.to);
    const kind = transition.type === 'audioCross' ? 'audio' : 'video';
    if (!left || !right || left === right || left.track !== right.track || tracks[left.track].kind !== kind ||
        Math.abs(endOf(left) - right.start) > epsilon ||
        transitionLimit(left, right, transition.type, getAsset) < minTransitionDuration) continue;
    seen.add(transition.to);
    result.push({ from: left.id, to: right.id, type: transition.type, duration: transition.duration });
  }
  return result;
}

function rebuildTransitionCuts() {
  state.transitions = readTransitions(state.transitions, state.clips, state.tracks, assetOf);
  const byEnd = new Map(state.transitions.map(effect => [effect.to, effect]));
  const byTrack = new Map();
  transitionCuts = new Map();
  crossfades = new Map();
  for (const [index, track] of state.tracks.entries()) {
    const clips = clipsOn(index).sort((a, b) => a.start - b.start);
    const cuts = [];
    for (let i = 1; i < clips.length; i++) {
      const left = clips[i - 1], right = clips[i];
      if (Math.abs(endOf(left) - right.start) > epsilon) continue;
      const crossType = track.kind === 'audio' ? 'audioCross' : 'dissolve';
      if (transitionLimit(left, right) < minTransitionDuration &&
          transitionLimit(left, right, crossType) < minTransitionDuration) continue;
      const effect = byEnd.get(right.id);
      const cut = { left, right, kind: track.kind, effect };
      cuts.push(cut);
      if (!effect) continue;
      const length = Math.min(effect.duration, transitionLimit(left, right, effect.type));
      if (isCrossfade(effect.type)) {
        const { before, after } = crossfadeHandles(left, right, assetOf);
        const lead = Math.min(before, Math.max(length / 2, length - after));
        cut.start = right.start - lead;
        cut.end = right.start + length - lead;
        for (const [clip, edge] of [[left, 'out'], [right, 'in']]) {
          if (!crossfades.has(clip.id)) crossfades.set(clip.id, {});
          crossfades.get(clip.id)[edge] = cut;
        }
      } else {
        cut.start = right.start - length / 2;
        cut.end = right.start + length / 2;
        if (!transitionCuts.has(index)) transitionCuts.set(index, []);
        transitionCuts.get(index).push(cut);
      }
    }
    byTrack.set(index, cuts);
  }
  return byTrack;
}

function hasClipCrossfade(clip) { return crossfades.has(clip.id); }

function effectClipRange(clip) {
  const edges = crossfades.get(clip.id);
  const start = edges?.in?.start ?? clip.start;
  return { start, end: edges?.out?.end ?? endOf(clip), offset: Math.max(0, clipSourceTime(clip, start)) };
}

function clipCrossfade(clip, time) {
  const edges = crossfades.get(clip.id);
  if (!edges) return null;
  for (const cut of [edges.in, edges.out]) {
    if (cut && cut.start <= time && time < cut.end) {
      return { progress: (time - cut.start) / (cut.end - cut.start), incoming: cut.right.id === clip.id };
    }
  }
  return null;
}

function transitionFrame(track, time) {
  const cuts = transitionCuts.get(track);
  if (!cuts) return null;
  let low = 0, high = cuts.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (cuts[middle].end <= time) low = middle + 1;
    else high = middle;
  }
  const cut = cuts[low];
  if (!cut || time < cut.start) return null;
  const position = (time - cut.right.start) / ((cut.end - cut.start) / 2);
  const amount = 1 - Math.abs(position);
  if (cut.effect.type === 'wipe') return { color: '#000', opacity: 1, left: Math.max(0, position), width: amount };
  return { color: cut.effect.type === 'white' ? '#fff' : '#000', opacity: amount, left: 0, width: 1 };
}

function syncTransitionLayers(clips, time) {
  const active = new Set();
  for (const clip of clips) {
    const effect = transitionFrame(clip.track, time);
    if (!effect) continue;
    active.add(clip.track);
    let layer = transitionLayers.get(clip.track);
    if (!layer) {
      layer = element('div', 'transitionShade');
      $('previewFrame').append(layer);
      transitionLayers.set(clip.track, layer);
    }
    layer.style.zIndex = (state.tracks.length - clip.track) * 2 + 1;
    layer.style.left = effect.left * 100 + '%';
    layer.style.width = effect.width * 100 + '%';
    layer.style.backgroundColor = effect.color;
    layer.style.opacity = effect.opacity;
  }
  for (const [track, layer] of transitionLayers) {
    if (active.has(track)) continue;
    layer.remove();
    transitionLayers.delete(track);
  }
}

function bindEffectDrop(marker, accepts, open) {
  marker.addEventListener('dragover', event => {
    if (!accepts(draggedEffect)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'copy';
    marker.classList.add('effectOver');
  });
  marker.addEventListener('dragleave', () => marker.classList.remove('effectOver'));
  marker.addEventListener('drop', event => {
    marker.classList.remove('effectOver');
    const effect = event.dataTransfer.getData(effectDragType);
    if (!accepts(effect)) return;
    event.preventDefault();
    event.stopPropagation();
    open(effect);
  });
}

function drawTransitionMarker(lane, cut, scale) {
  const accepts = type => Object.hasOwn(transitionTypes, type) &&
    (cut.kind === 'audio' ? type === 'audioCross' : type !== 'audioCross');
  const marker = makeButton(cut.effect ? '◆' : '+', () => {
    if (!canUseSelectedEffect(accepts)) return;
    openTransition(cut, selectedEffect ?? undefined);
    selectPaletteEffect(null);
  }, 'transitionMarker');
  marker.type = 'button';
  marker.dataset.cut = cut.right.id;
  marker.dataset.effectTargetKind = cut.kind === 'audio' ? 'audioCross' : 'videoCut';
  marker.style.left = cut.right.start * scale + 'px';
  const title = cut.effect ? 'Editar transición · ' + transitionTypes[cut.effect.type] :
    cut.kind === 'audio' ? 'Añadir fundido cruzado de audio' : 'Añadir transición';
  marker.title = title;
  marker.setAttribute('aria-label', title + ' en ' + previewClockText(cut.right.start));
  marker.classList.toggle('applied', Boolean(cut.effect));
  bindEffectDrop(marker, accepts, type => { selectPaletteEffect(null); openTransition(cut, type); });
  lane.append(marker);
}

function configureTransitionDuration() {
  const { cut } = editingEffect;
  const type = transitionTypeInput.value;
  const limit = transitionLimit(cut.left, cut.right, type);
  const preferred = Number(transitionDurationInput.value) || (isCrossfade(type) ? 0.5 : 1);
  transitionDurationInput.max = limit;
  transitionDurationInput.value = limit >= minTransitionDuration ? Math.min(preferred, limit) : '';
  transitionDurationInput.disabled = limit < minTransitionDuration;
  $('applyTransition').disabled = transitionDurationInput.disabled;
  const autoPlan = type === 'dissolve' && transitionDurationInput.disabled ? planAutomaticDissolve(cut) : null;
  $('applyTransition').hidden = Boolean(autoPlan);
  $('autoDissolve').hidden = !autoPlan;
  if (autoPlan) {
    transitionHint.textContent = 'Recortar y aplicar crea un fundido de ' + dissolveSeconds(autoPlan.length) +
      ' s y acorta el montaje en ese mismo tiempo. El audio vinculado se mantiene sincronizado.';
    return;
  }
  transitionHint.textContent = limit < minTransitionDuration ?
    'Falta material para superponer los clips. Recorta el final del primer clip o el inicio del segundo y vuelve a juntarlos.' :
    isCrossfade(type) ? 'Duración máxima con el material disponible: ' + limit + ' s.' : '';
}

function openTransition(cut, selectedType) {
  editingEffect = { cut };
  seek(cut.right.start);
  $('transitionCutLabel').textContent = clipDisplayName(cut.left) + ' → ' + clipDisplayName(cut.right);
  transitionTypeInput.hidden = false;
  $('transitionTypeLabel').hidden = false;
  transitionTypeInput.replaceChildren(...Object.entries(transitionTypes)
    .filter(([type]) => cut.kind === 'audio' ? type === 'audioCross' : type !== 'audioCross')
    .map(([type, label]) => new Option(label, type)));
  const type = selectedType ?? cut.effect?.type ?? (cut.kind === 'audio' ? 'audioCross' : 'black');
  transitionTypeInput.value = type;
  transitionDurationInput.value = cut.effect?.duration ?? (isCrossfade(type) ? 0.5 : 1);
  configureTransitionDuration();
  $('removeTransition').hidden = !cut.effect;
  transitionDialog.showModal();
}

function finishEffect(remove = false, automatic = false) {
  if (busy) return;
  const { cut, clip, type, previous } = editingEffect;
  const plan = automatic && cut && transitionTypeInput.value === 'dissolve' ? planAutomaticDissolve(cut) : null;
  if (automatic && !plan) return;
  const length = plan?.length ?? transitionDurationInput.valueAsNumber;
  const effectType = type ?? transitionTypeInput.value;
  if (!remove && (!Number.isFinite(length) || length < minTransitionDuration || length > Number(transitionDurationInput.max) && !plan)) return;
  const unchanged = clip ? length === previous : cut.effect?.type === effectType && cut.effect.duration === length;
  if (!remove && !plan && unchanged) { transitionDialog.close(); return; }
  recordEdit();
  if (plan) {
    state.clips = plan.clips;
    state.time = plan.cutTime - plan.length / 2;
  }
  if (clip) {
    if (remove) delete clip[type];
    else clip[type] = length;
  } else {
    state.transitions = state.transitions.filter(effect => effect.to !== cut.right.id);
    if (!remove) state.transitions.push({ from: cut.left.id, to: cut.right.id, type: effectType, duration: length });
  }
  transitionDialog.close();
  render();
  const selector = clip ? '.audioFadeMarker' : '.transitionMarker';
  [...$('board').querySelectorAll(selector)]
    .find(marker => clip ? marker.dataset.clip === clip.id && marker.dataset.fade === type : marker.dataset.cut === cut.right.id)
    ?.focus({ preventScroll: true });
  if (plan) { notice('Fundido aplicado. El montaje se ha acortado ' + dissolveSeconds(plan.length) + ' s.'); return; }
  notice(remove ? 'Efecto eliminado.' : 'Efecto aplicado · ' + (transitionTypes[effectType] ?? audioFades[effectType]) + '.');
}

transitionTypeInput.onchange = configureTransitionDuration;
$('transitionForm').addEventListener('submit', event => { event.preventDefault(); finishEffect(); });
$('removeTransition').onclick = () => finishEffect(true);
$('autoDissolve').onclick = () => finishEffect(false, true);
$('closeTransition').onclick = () => transitionDialog.close();
const effectsPalette = $('editorTools');
const paletteButtons = [...effectsPalette.querySelectorAll('[data-effect]')];
const effectDestinations = {
  audioCross: 'Pulsa el corte (+) entre dos clips de una pista de audio.',
  fadeIn: 'Pulsa el marcador de entrada (↗) al inicio de un clip de audio.',
  fadeOut: 'Pulsa el marcador de salida (↘) al final de un clip de audio.',
};

function effectDestination(type) {
  return effectDestinations[type] ?? 'Pulsa el corte (+) entre dos clips de una pista de vídeo.';
}

function canUseSelectedEffect(accepts) {
  if (!selectedEffect || accepts(selectedEffect)) return true;
  notice(effectDestination(selectedEffect));
  return false;
}
function selectPaletteEffect(type) {
  selectedEffect = type;
  const guide = $('effectTarget');
  guide.hidden = !type;
  $('effectTargetMessage').textContent = type ? effectDestination(type) : '';
  const scroller = $('scroller');
  if (type) scroller.dataset.effectGuide = Object.hasOwn(transitionTypes, type) && type !== 'audioCross' ? 'videoCut' : type;
  else delete scroller.dataset.effectGuide;
  for (const button of paletteButtons) button.setAttribute('aria-pressed', button.dataset.effect === type);
}
selectPaletteEffect(null);
function cancelPaletteEffect() {
  if (!selectedEffect) return;
  selectPaletteEffect(null);
  notice('Selección de efecto cancelada.');
}
for (const button of paletteButtons) {
  button.onclick = () => {
    selectPaletteEffect(selectedEffect === button.dataset.effect ? null : button.dataset.effect);
    notice(selectedEffect ? effectDestination(selectedEffect) : 'Selección de efecto cancelada.');
  };
  button.addEventListener('dragstart', event => {
    draggedEffect = button.dataset.effect;
    event.dataTransfer.setData(effectDragType, draggedEffect);
    event.dataTransfer.effectAllowed = 'copy';
  });
  button.addEventListener('dragend', () => { draggedEffect = null; });
}
