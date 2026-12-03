'use strict';

function selectionForTimeEffect() {
  const clip = clipRateTarget();
  if (!clip) return null;
  const visual = withLinkedClips([clip]).find(item => kindOf(item) === 'video' && assetOf(item.asset)?.kind === 'video');
  return visual ?? (kindOf(clip) === 'audio' ? clip : null);
}

function openTimeEffects(clip = selectionForTimeEffect()) {
  if (!clip || busy) return;
  pause();
  syncPreview();
  closeTool();
  const dialog = makeEditorDialog('Dirección y velocidad progresiva');
  const form = dialog.querySelector('form');
  const direction = element('select');
  direction.setAttribute('aria-label', 'Dirección');
  direction.add(new Option('Hacia delante', 'normal'));
  direction.add(new Option('Invertir vídeo', 'reverse'));
  direction.disabled = kindOf(clip) !== 'video';
  direction.value = clip.reverse ? 'reverse' : 'normal';
  const label = element('label', 'exportFormat', 'Dirección');
  label.append(direction);
  const controls = element('div', 'dialogGrid');
  function field(name, rate) {
    const wrapper = element('label', 'exportFormat', name);
    const input = element('input');
    Object.assign(input, { type: 'number', min: 25, max: 400, step: 'any', required: true, value: clipRateValue(rate * 100) });
    wrapper.append(input);
    controls.append(wrapper);
    return input;
  }
  const start = field('Velocidad inicial (%)', clip.ramp?.from ?? clipRate(clip));
  const end = field('Velocidad final (%)', clip.ramp?.to ?? clipRate(clip));
  const wasReversed = clip.reverse === true;
  const help = element('p', 'hint');
  const status = element('p', 'hint');
  status.setAttribute('role', 'status');
  const preview = () => {
    const rate = (start.valueAsNumber + end.valueAsNumber) / 200;
    const length = clipSourceLength(clip) / rate;
    status.textContent = length > 0 ? 'Duración resultante · ' + previewClockText(length) : '';
    help.textContent = direction.value === 'reverse' ?
      'La imagen irá al revés. Si hay audio vinculado, quedará en su pista con su dirección y duración actuales.' :
      'La velocidad cambia gradualmente del inicio al final. El audio vinculado sigue la misma progresión.';
  };
  const actions = element('div', 'actions');
  actions.append(effectAction('Cancelar', () => dialog.close()), element('button', 'primary', 'Aplicar'));
  form.append(label, controls, help, status, actions);
  form.oninput = preview;
  form.onsubmit = event => {
    event.preventDefault();
    if (busy || !state.clips.includes(clip) || !form.checkValidity()) return;
    const from = start.valueAsNumber / 100, to = end.valueAsNumber / 100;
    const rate = (from + to) / 2;
    const reverse = direction.value === 'reverse';
    const partners = withLinkedClips([clip]);
    const length = clipSourceLength(clip) / rate;
    const changes = partners.map(original => {
      if (reverse && original !== clip) return { ...original, linkId: undefined };
      return fitClipAnimations({ ...original, length, rate: rate === 1 ? undefined : rate,
        ramp: from !== to ? { from, to } : undefined, reverse: reverse || undefined,
        linkId: reverse ? undefined : original.linkId });
    });
    const byId = new Map(changes.map(item => [item.id, item]));
    if (!canPlace(changes, new Set(byId.keys()))) {
      status.textContent = 'Falta espacio en la pista para la duración resultante.';
      return;
    }
    recordEdit();
    state.selection = new Set([clip.id]);
    if (!reverse && clip.linkId) state.selection = new Set(partners.map(part => part.id));
    dialog.close();
    editClips(state.clips.map(item => byId.get(item.id) ?? item),
      reverse ? 'Vídeo invertido' + (partners.length > 1 ? ' · audio desvinculado.' : '.') :
        wasReversed ? 'Reproducción hacia delante.' : 'Velocidad actualizada.');
  };
  preview();
  dialog.showModal();
}

$('editTimeEffects').onclick = () => openTimeEffects();
