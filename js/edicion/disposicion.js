'use strict';

const layoutPresets = {
  'pip-top-left': 'Imagen en imagen · arriba a la izquierda',
  'pip-top-right': 'Imagen en imagen · arriba a la derecha',
  'pip-bottom-left': 'Imagen en imagen · abajo a la izquierda',
  'pip-bottom-right': 'Imagen en imagen · abajo a la derecha',
  'split-horizontal': 'Pantalla dividida · izquierda y derecha',
  'split-vertical': 'Pantalla dividida · arriba y abajo',
};

function validClipLayout(layout) {
  return Boolean(layout && Object.hasOwn(layoutPresets, layout.preset) && (layout.slot === 0 || layout.slot === 1) &&
    (layout.group === undefined || (layout.preset.startsWith('split-') && typeof layout.group === 'string' &&
      layout.group.length > 0 && layout.group.length <= 80)));
}

function layoutsOverlap(a, b) {
  return a.id !== b.id && a.start < endOf(b) - epsilon && b.start < endOf(a) - epsilon;
}

function oppositeSplitLayout(layout, other) {
  return other?.preset === layout.preset && other.group === layout.group && other.slot !== layout.slot;
}

function relatedSplitClips(clip, clips = state.clips) {
  const layout = clip.layout;
  if (!layout?.preset.startsWith('split-')) return [];
  const matches = clips.filter(item => oppositeSplitLayout(layout, item.layout) &&
    (layout.group || layoutsOverlap(clip, item)));
  if (layout.group) return matches;
  if (matches.length !== 1) return [];
  const [candidate] = matches;
  const peers = clips.filter(item => oppositeSplitLayout(candidate.layout, item.layout) && layoutsOverlap(candidate, item));
  return peers.length === 1 ? matches : [];
}

function clearClipLayout(clip) {
  const companions = relatedSplitClips(clip);
  delete clip.layout;
  for (const companion of companions) {
    if (!relatedSplitClips(companion).length) delete companion.layout;
  }
}

function restoreClipLayouts(clips) {
  for (const clip of clips) {
    if (!clip.layout) continue;
    // Las versiones anteriores guardaban zonas inactivas que ya se deducen del solapamiento.
    if (Object.hasOwn(clip.layout, 'inactive')) {
      clip.layout = { ...clip.layout };
      delete clip.layout.inactive;
    }
    if (clip.layout.group) continue;
    const [companion] = relatedSplitClips(clip, clips);
    if (!companion) continue;
    const group = id();
    clip.layout = { ...clip.layout, group };
    companion.layout = { ...companion.layout, group };
  }
}

function someVisibleSplitCompanion(clip, matchesRange) {
  const layout = clip.layout;
  const candidates = layout.group ? state.clips : relatedSplitClips(clip);
  return candidates.some(item => oppositeSplitLayout(layout, item.layout) &&
    matchesRange(effectClipRange(item)) && assetOf(item.asset)?.url);
}

function clipLayoutAt(clip, time) {
  const layout = clip.layout;
  if (!layout?.preset.startsWith('split-')) return layout;
  const containsTime = ({ start, end }) => start <= time && time < end;
  return containsTime(effectClipRange(clip)) && someVisibleSplitCompanion(clip, containsTime) ? layout : null;
}

function clipLayoutEffectLabel(clip) {
  if (!clip.layout) return '';
  const label = layoutPresets[clip.layout.preset];
  if (!clip.layout.preset.startsWith('split-')) return label;
  const range = effectClipRange(clip);
  const hasCompanion = someVisibleSplitCompanion(clip,
    ({ start, end }) => start < range.end && range.start < end);
  return hasCompanion ? label : label + ' · Inactiva (sin otra mitad visible)';
}

function layoutForPaste(clip, clips, groups) {
  const layout = clip.layout;
  if (!layout?.preset.startsWith('split-')) return layout;
  const opposing = relatedSplitClips(clip, clips);
  if (!opposing.length) return undefined;
  const key = layout.group ?? JSON.stringify([clip.id, opposing[0].id].sort());
  return { ...layout, group: remapLink(key, groups) };
}

function clipLayoutBox(layout, width, height) {
  if (!layout) return null;
  if (layout.preset === 'split-horizontal') return { x: layout.slot * width / 2, y: 0, width: width / 2, height };
  if (layout.preset === 'split-vertical') return { x: 0, y: layout.slot * height / 2, width, height: height / 2 };
  if (layout.slot === 1) return null;
  return { x: width * (layout.preset.endsWith('right') ? 0.62 : 0.04),
    y: height * (layout.preset.includes('bottom') ? 0.62 : 0.04), width: width * 0.34, height: height * 0.34 };
}

function syncClipLayoutFrame(layer, box, width, height) {
  if (!box && layer.frame) {
    compositionFrame.append(layer.media);
    layer.frame.remove();
    layer.frame = null;
  }
  if (box) {
    if (!layer.frame) {
      layer.frame = element('div', 'compositionLayoutFrame');
      compositionFrame.append(layer.frame);
      layer.frame.append(layer.media);
    }
    const edges = [box.y / height, 1 - (box.x + box.width) / width, 1 - (box.y + box.height) / height, box.x / width];
    layer.frame.style.clipPath = 'inset(' + edges.map(value => value * 100 + '%').join(' ') + ')';
  }
  (layer.frame ?? layer.media).style.zIndex = layer.depth;
}

function layoutTargets() {
  return state.clips.filter(clip => kindOf(clip) === 'video' &&
    ['video', 'image'].includes(assetOf(clip.asset)?.kind) && assetOf(clip.asset).url);
}

function openClipLayout(clip) {
  if (busy) return;
  const candidates = layoutTargets();
  if (!candidates.length) { notice('Añade un vídeo o una imagen a la línea de tiempo.'); return; }
  pause();
  syncPreview();
  closeTool();
  const dialog = makeEditorDialog('Imagen en imagen y pantalla dividida');
  const form = dialog.querySelector('form');
  const grid = element('div', 'dialogGrid');
  function choice(label, options) {
    const wrapper = element('label', 'exportFormat', label);
    const select = element('select');
    select.setAttribute('aria-label', label);
    options.forEach(([value, text]) => select.add(new Option(text, value)));
    wrapper.append(select);
    grid.append(wrapper);
    return select;
  }
  const firstClip = clip ?? selectedClips().find(item => candidates.includes(item)) ??
    candidates.find(item => item.start <= state.time && state.time < endOf(item)) ?? candidates[0];
  const preset = choice('Disposición', Object.entries(layoutPresets));
  preset.value = firstClip.layout?.preset ?? 'pip-bottom-right';
  const options = candidates.map(item => [item.id, clipDisplayName(item) + ' · ' + state.tracks[item.track].name +
    ' · ' + previewClockText(item.start)]);
  const first = choice('Clip principal de la disposición', options);
  first.value = firstClip.id;
  const second = choice('Segundo clip', [['', 'Usar el fondo de las pistas inferiores'], ...options]);
  const pair = relatedSplitClips(firstClip).find(item => candidates.includes(item) && layoutsOverlap(firstClip, item)) ??
    candidates.find(item => layoutsOverlap(firstClip, item));
  if (firstClip.layout?.slot === 1 && pair?.layout?.slot === 0 && pair.layout.preset === firstClip.layout.preset) {
    first.value = pair.id;
    second.value = firstClip.id;
  } else second.value = pair?.id ?? '';
  const status = element('p', 'hint');
  status.setAttribute('role', 'status');
  const preview = () => {
    status.textContent = preset.value.startsWith('split') ?
      'El primer clip ocupará la izquierda o la parte superior mientras los dos coincidan en el tiempo.' :
      'El primer clip será el recuadro pequeño. Si eliges un segundo clip, servirá de fondo.';
  };
  form.onchange = preview;
  const actions = element('div', 'actions');
  actions.append(effectAction('Cancelar', () => dialog.close()), element('button', 'primary', 'Aplicar'));
  form.append(grid, status, actions);
  form.onsubmit = event => {
    event.preventDefault();
    const a = candidates.find(item => item.id === first.value);
    const b = candidates.find(item => item.id === second.value);
    const divided = preset.value.startsWith('split');
    if (!a || (b && !layoutsOverlap(a, b)) || (divided && !b)) {
      status.textContent = 'Selecciona dos clips distintos en pistas que coincidan en el tiempo.';
      return;
    }
    recordEdit();
    if (!divided && candidates.some(item => layoutsOverlap(a, item) && item.track < a.track)) a.track = prependVisualTrack();
    clearClipLayout(a);
    if (b) clearClipLayout(b);
    if (divided) {
      const group = id();
      a.layout = { preset: preset.value, slot: 0, group };
      b.layout = { preset: preset.value, slot: 1, group };
    } else a.layout = { preset: preset.value, slot: 0 };
    state.selection = clipSelection(b ? [a, b] : [a]);
    state.active = a.track;
    state.time = b ? Math.max(a.start, b.start) : Math.max(a.start, Math.min(state.time, endOf(a) - epsilon));
    dialog.close();
    editClips(state.clips, 'Disposición aplicada · ' + layoutPresets[preset.value] + '.');
  };
  preview();
  dialog.showModal();
}

$('openClipLayout').onclick = () => openClipLayout();
