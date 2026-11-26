'use strict';

function validTimelineMarkers(markers) {
  return Array.isArray(markers) && markers.length <= 1000 &&
    new Set(markers.map(marker => marker?.id)).size === markers.length &&
    markers.every(marker => marker && typeof marker.id === 'string' &&
      Number.isFinite(marker.time) && marker.time >= 0 && marker.time <= maxTimeline &&
      typeof marker.name === 'string' && marker.name.trim() && marker.name.length <= 80);
}

function editTimelineMarker(marker) {
  if (busy || !duration()) return;
  const time = marker?.time ?? Math.min(duration(), Math.round(state.time * outputFrameRate) / outputFrameRate);
  if (!marker) marker = state.markers.find(item => Math.abs(item.time - time) < 0.5 / outputFrameRate);
  if (!marker && state.markers.length >= 1000) { notice('El proyecto admite hasta 1000 marcadores.'); return; }
  pause();
  syncPreview();
  const dialog = makeEditorDialog(marker ? 'Editar marcador' : 'Añadir marcador');
  const form = dialog.querySelector('form');
  const label = element('label', 'exportFormat', 'Nombre · ' + previewClockText(time));
  const field = element('input');
  Object.assign(field, { value: marker?.name ?? 'Marcador ' + (state.markers.length + 1), maxLength: 80, required: true });
  label.append(field);
  const actions = element('div', 'actions');
  actions.append(effectAction('Cancelar', () => dialog.close()));
  const update = name => {
    recordEdit();
    state.markers = state.markers.filter(item => item !== marker);
    if (name) state.markers.push({ id: marker?.id ?? id(), name, time });
    dialog.close();
    renderTimeline();
    syncPreview();
    notice(name ? 'Marcador guardado.' : 'Marcador eliminado.');
  };
  if (marker) actions.append(effectAction('Eliminar', () => update('')));
  actions.append(element('button', 'primary', 'Guardar'));
  form.append(label, actions);
  form.onsubmit = event => {
    event.preventDefault();
    if (field.value.trim()) update(field.value.trim());
  };
  dialog.showModal();
  field.select();
}

function drawTimelineMarkers(ruler, scale) {
  for (const marker of [...state.markers].sort((a, b) => a.time - b.time)) {
    const button = makeButton('◆', event => {
      event.stopPropagation();
      seek(marker.time);
      if (event.detail > 1) editTimelineMarker(marker);
    }, 'timelineMarker');
    button.addEventListener('pointerdown', event => event.stopPropagation());
    button.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        event.stopPropagation();
        seek(marker.time);
        editTimelineMarker(marker);
      }
    });
    button.style.left = marker.time * scale + 'px';
    button.title = marker.name + ' · ' + previewClockText(marker.time) + ' · Doble clic para editar';
    button.setAttribute('aria-label', 'Marcador ' + marker.name + ' · ' + previewClockText(marker.time));
    ruler.append(button);
  }
}

$('addMarker').onclick = () => editTimelineMarker();
