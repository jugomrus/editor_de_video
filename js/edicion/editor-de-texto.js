'use strict';

const textDialog = $('textDialog');
const textForm = $('textForm');
const textFields = textForm.elements;
const fontField = textFields.namedItem('family');
let editingTextClip, loadingTextFont = false;

function formTextStyle() {
  const text = {};
  for (const [key, fallback] of Object.entries(defaultText)) {
    const input = textFields.namedItem(key);
    text[key] = typeof fallback === 'boolean' ? input.checked :
      typeof fallback === 'number' ? Number(input.value) : input.value;
  }
  text.family = text.family.trim();
  const imported = [...projectTextFonts.values()].find(font => importedFontLabel(font) === text.family);
  if (imported) text.family = imported.id;
  return text;
}

function drawTextSample() {
  const text = formTextStyle();
  const family = text.family;
  fontField.style.fontFamily = textFontCss(family);
  const bundled = bundledTextFamily(family);
  const pending = bundledTextFonts.has(bundled) && !loadedBundledTextFonts.has(bundled);
  $('applyText').disabled = loadingTextFont || pending;
  if (pending) {
    loadBundledTextFont(family).then(() => {
      if (textDialog.open && formTextStyle().family === family) drawTextSample();
    }).catch(() => {
      if (textDialog.open && formTextStyle().family === family) {
        $('textError').textContent = 'No se pudo cargar esta fuente incluida. Elige otra fuente.';
      }
    });
    return;
  }
  const sample = $('textSample');
  const { width, height } = compositionSize;
  sample.width = Math.max(1, Math.round(720 * Math.min(1, width / height)));
  sample.height = Math.max(1, Math.round(720 * Math.min(1, height / width)));
  if (!validClipText(text, projectTextFonts)) return;
  const surface = textSurface(text, width, height);
  const transform = editingTextClip && compositionTransformAt(editingTextClip, state.time);
  const rect = textCompositionRect(sample.width, sample.height, surface, transform || defaultTransform);
  const context = sample.getContext('2d');
  context.globalAlpha = text.opacity / 100;
  context.translate(rect.cx, rect.cy);
  context.scale(rect.flipX, rect.flipY);
  context.rotate(rect.radians);
  context.drawImage(surface.canvas, -rect.drawWidth / 2, -rect.drawHeight / 2, rect.drawWidth, rect.drawHeight);
}

function openTextEditor(clip = null) {
  if (busy || textDialog.open) return;
  cancelClipDrag();
  endCompositionGesture(true);
  pause();
  syncPreview();
  editingTextClip = clip;
  const style = clip?.text ?? defaultText;
  for (const key of Object.keys(defaultText)) {
    const field = textFields.namedItem(key);
    const value = style[key];
    if (field.type === 'checkbox') field.checked = value;
    else field.value = value;
  }
  const font = projectTextFonts.get(style.family);
  if (font) fontField.value = importedFontLabel(font);
  $('textError').textContent = '';
  $('textDialogTitle').textContent = clip ? 'Editar texto' : 'Añadir texto';
  $('applyText').textContent = clip ? 'Aplicar cambios' : 'Añadir texto';
  textDialog.showModal();
  drawTextSample();
  textFields.namedItem('value').select();
}

function addTextClip(text) {
  const start = state.time;
  const track = state.tracks.findIndex(item => item.kind === 'video');
  const length = Math.min(defaultImageLength, maxTimeline - start);
  if (length <= epsilon) return false;
  const clip = { id: id(), asset: textAsset.id, start, offset: 0, length, track, text };
  recordEdit();
  if (!canPlace([clip])) clip.track = prependVisualTrack();
  state.clips.push(clip);
  selectInsertedClip(clip);
  $('scroller').scrollTop = 0;
  return true;
}

textForm.addEventListener('submit', event => {
  event.preventDefault();
  if (busy || $('applyText').disabled) return;
  const text = formTextStyle();
  if (!validClipText(text, projectTextFonts)) {
    $('textError').textContent = 'Escribe el texto y revisa el nombre de la fuente y los valores de formato.';
    return;
  }
  if (editingTextClip) {
    if (Object.keys(defaultText).some(key => editingTextClip.text[key] !== text[key])) {
      recordEdit();
      editingTextClip.text = text;
      render();
    }
  } else if (!addTextClip(text)) {
    $('textError').textContent = 'Mueve el cursor a un punto anterior para añadir el texto.';
    return;
  }
  textDialog.close();
  notice(editingTextClip ? 'Texto actualizado.' : 'Texto añadido. Puedes moverlo directamente sobre la vista previa.');
});

textForm.addEventListener('input', event => {
  if (event.target.id !== 'textFontFilter') drawTextSample();
});
$('addText').onclick = $('addTextFromTools').onclick = () => openTextEditor();
$('editText').onclick = () => {
  const clips = selectedClips();
  if (clips.length === 1 && clips[0].text) openTextEditor(clips[0]);
};
$('cancelText').onclick = () => textDialog.close();
textDialog.addEventListener('cancel', event => { if (loadingTextFont) event.preventDefault(); });
$('importTextFont').onclick = () => $('textFontInput').click();
$('textFontInput').onchange = async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file || loadingTextFont) return;
  loadingTextFont = true;
  for (const key of ['cancelText', 'applyText', 'importTextFont', 'browseTextFonts']) $(key).disabled = true;
  try {
    const family = await importTextFont(file);
    fontField.value = importedFontLabel(projectTextFonts.get(family));
    $('textError').textContent = 'Fuente añadida al proyecto.';
    drawTextSample();
  } catch (error) { $('textError').textContent = error.message || 'No se ha podido leer la fuente.'; }
  finally {
    loadingTextFont = false;
    for (const key of ['cancelText', 'importTextFont', 'browseTextFonts']) $(key).disabled = false;
    drawTextSample();
  }
};
$('browseTextFonts').hidden = typeof window.queryLocalFonts !== 'function';
$('browseTextFonts').onclick = async () => {
  try {
    const available = await window.queryLocalFonts();
    for (const font of available) if (font.family.length <= 120) listedSystemFonts.add(font.family);
    textFontPicker.open = true;
    refreshTextFontList();
    textFontFilter.focus();
    $('textError').textContent = listedSystemFonts.size + ' familias instaladas. Puedes buscarlas en la lista.';
  } catch {
    $('textError').textContent = 'No se pudo listar las fuentes. Puedes escribir su nombre o importar el archivo.';
  }
};
