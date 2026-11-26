'use strict';

const textDialog = $('textDialog');
const textForm = $('textForm');
const textFields = textForm.elements;
const fontField = textFields.namedItem('family');
const textSizeFormat = new Intl.NumberFormat('es-ES');
let editingTextClip, lowerThird, loadingTextFont = false, textSampleFrame;

function formTextStyle() {
  const text = {};
  for (const [key, fallback] of Object.entries(defaultText)) {
    const input = textFields.namedItem(key);
    text[key] = typeof fallback === 'boolean' ? input.checked :
      typeof fallback === 'number' ? Number(input.value) : input.value;
  }
  if (textFields.namedItem('fitVertical').checked) text.fitVertical = true;
  text.family = text.family.trim();
  const imported = [...projectTextFonts.values()].find(font => importedFontLabel(font) === text.family);
  if (imported) text.family = imported.id;
  return text;
}

function drawTextSample(elapsed = Infinity) {
  if (elapsed === Infinity) cancelAnimationFrame(textSampleFrame);
  const text = formTextStyle();
  const sample = $('textSample');
  const { width, height } = compositionSize;
  const aspect = width / height;
  if (sample.style.getPropertyValue('--text-preview-ratio') !== String(aspect)) {
    sample.style.setProperty('--text-preview-ratio', aspect);
  }
  sample.width = Math.max(1, Math.round(720 * Math.min(1, aspect)));
  sample.height = Math.max(1, Math.round(720 * Math.min(1, 1 / aspect)));
  const appliedSize = $('appliedTextSize');
  const family = text.family;
  fontField.style.fontFamily = textFontCss(family);
  const bundled = bundledTextFamily(family);
  const pending = bundledTextFonts.has(bundled) && !loadedBundledTextFonts.has(bundled);
  $('applyText').disabled = loadingTextFont || pending;
  if (pending) {
    $('playTextSample').disabled = true;
    appliedSize.hidden = true;
    loadBundledTextFont(family).then(() => {
      if (textDialog.open && formTextStyle().family === family) drawTextSample();
    }).catch(() => {
      if (textDialog.open && formTextStyle().family === family) {
        $('textError').textContent = 'No se pudo cargar esta fuente incluida. Elige otra fuente.';
      }
    });
    return;
  }
  const animation = formTextAnimation();
  const preview = validTextAnim(animation) ? animation : undefined;
  const valid = validClipText(text, projectTextFonts);
  $('playTextSample').disabled = !valid || !preview || pending || loadingTextFont;
  if (!valid) {
    appliedSize.hidden = true;
    return;
  }
  const surface = textSurface(text, width, height, preview, elapsed);
  if (surface.fontSize < text.size) {
    const label = 'Ajustado a ' + textSizeFormat.format(surface.fontSize) + ' px';
    if (appliedSize.textContent !== label) appliedSize.textContent = label;
    appliedSize.hidden = false;
  } else {
    appliedSize.hidden = true;
  }
  const transform = editingTextClip ? compositionTransformAt(editingTextClip, state.time) : lowerThird ? lowerThirdPosition() : defaultTransform;
  const rect = textCompositionRect(sample.width, sample.height, surface, transform || defaultTransform);
  const context = sample.getContext('2d');
  context.globalAlpha = text.opacity / 100;
  context.translate(rect.cx, rect.cy);
  context.scale(rect.flipX, rect.flipY);
  context.rotate(rect.radians);
  context.drawImage(surface.canvas, -rect.drawWidth / 2, -rect.drawHeight / 2, rect.drawWidth, rect.drawHeight);
}

const lowerThirdPosition = () => ({ ...defaultTransform, y: presetPositions.lower / 100 });
function openTextEditor(clip = null, preset = false) {
  if (busy || textDialog.open) return;
  cancelClipDrag();
  endCompositionGesture(true);
  pause();
  syncPreview();
  editingTextClip = clip;
  lowerThird = preset;
  $('removeTextAnimation').hidden = true;
  const style = clip?.text ?? brandTextStyle(preset ? { ...defaultText, value: 'Tu rótulo', size: 58, padding: 35,
    background: true, backgroundColor: '#162d24' } : defaultText);
  $('applyBrandStyle').hidden = !brandKit;
  for (const key of Object.keys(defaultText)) {
    const field = textFields.namedItem(key);
    const value = style[key];
    if (field.type === 'checkbox') field.checked = value;
    else field.value = value;
  }
  textFields.namedItem('fitVertical').checked = clip ? Boolean(style.fitVertical) : preset;
  loadTextAnimationForm(clip?.textAnim);
  $('textTemplateField').value = '';
  $('textTemplateTarget').value = 'value';
  $('textTemplateField').closest('details').open = false;
  refreshTemplateColumns();
  const font = projectTextFonts.get(style.family);
  if (font) fontField.value = importedFontLabel(font);
  $('textError').textContent = '';
  $('textDialogTitle').textContent = clip ? 'Editar texto' : preset ? 'Añadir rótulo' : 'Añadir texto';
  $('applyText').textContent = clip ? 'Aplicar cambios' : 'Añadir texto';
  textDialog.showModal();
  drawTextSample();
  textFields.namedItem('value').select();
}

function addTextClip(text, textAnim, title = false) {
  return addGeneratedClip(textAsset, 'text', text, {
    ...(textAnim ? { textAnim } : {}),
    ...(title ? { transform: lowerThirdPosition() } : {}),
  });
}
$('addLowerThird').onclick = () => openTextEditor(null, true);

textForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || $('applyText').disabled) return;
  const text = formTextStyle();
  if (!validClipText(text, projectTextFonts)) {
    $('textError').textContent = 'Escribe el texto y revisa el nombre de la fuente y los valores de formato.';
    return;
  }
  const textAnim = formTextAnimation();
  if (textAnim && (!validTextAnim(textAnim) || textAnim.type === 'counter' && !text.value.includes('{n}'))) {
    $('textError').textContent = 'Revisa los valores de la animación. Para un contador, escribe {n} en el texto.';
    return;
  }
  if (editingTextClip) {
    if (Object.keys(defaultText).some(key => editingTextClip.text[key] !== text[key]) ||
        Boolean(editingTextClip.text.fitVertical) !== Boolean(text.fitVertical) ||
        JSON.stringify(textAnim) !== JSON.stringify(editingTextClip.textAnim)) {
      recordEdit();
      editingTextClip.text = text;
      if (textAnim) editingTextClip.textAnim = textAnim;
      else delete editingTextClip.textAnim;
      render();
    }
  } else if (!(await addTextClip(text, textAnim, lowerThird))) return;
  textDialog.close();
  notice(editingTextClip ? 'Texto actualizado.' : 'Texto añadido. Puedes moverlo directamente sobre la vista previa.');
});

$('applyBrandStyle').onclick = () => {
  const style = brandTextStyle(formTextStyle());
  for (const key of ['family', 'color', 'backgroundColor', 'strokeColor']) textFields.namedItem(key).value = style[key];
  textFields.namedItem('background').checked = style.background;
  drawTextSample();
};

textForm.addEventListener('input', event => {
  updateTextAnimationForm();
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

const textAnimationTypes = ['typewriter', 'words', 'lines', 'counter'];
const textAnimationField = name => textFields.namedItem(name);

function validTextAnim(anim) {
  const numberOrField = value => Number.isFinite(value) || isTemplateMarker(value);
  return Boolean(anim && textAnimationTypes.includes(anim.type) && validEase(anim.ease) &&
    Number.isFinite(anim.duration) && anim.duration >= 0.1 && anim.duration <= 10 &&
    (anim.stagger === undefined || Number.isFinite(anim.stagger) && anim.stagger >= 0 && anim.stagger <= 10) &&
    (anim.type !== 'counter' || (numberOrField(anim.from) && numberOrField(anim.to) &&
      Number.isInteger(anim.decimals) && anim.decimals >= 0 && anim.decimals <= 6)));
}

function updateTextAnimationForm() {
  const type = textAnimationField('textAnimation').value;
  $('counterTextFields').hidden = type !== 'counter';
  const target = $('textTemplateTarget');
  for (const option of [...target.options].slice(1)) option.disabled = type !== 'counter';
  if (type !== 'counter') target.value = 'value';
  $('textDelayLabel').firstChild.textContent = type === 'lines' ? 'Retraso entre líneas (s) ' : 'Retraso entre palabras (s) ';
  textAnimationField('animDuration').disabled = textAnimationField('animEase').disabled = !type;
  textAnimationField('animStagger').disabled = !['words', 'lines'].includes(type);
  for (const key of ['animFrom', 'animTo', 'animDecimals']) textAnimationField(key).disabled = type !== 'counter';
}

function loadTextAnimationForm(anim) {
  textAnimationField('animEase').replaceChildren(...easeOptions());
  for (const [name, value] of Object.entries({
    textAnimation: anim?.type ?? '', animDuration: anim?.duration ?? 0.5, animEase: anim?.ease ?? 'easeOut',
    animStagger: anim?.stagger ?? 0.08, animFrom: anim?.from ?? 0, animTo: anim?.to ?? 100, animDecimals: anim?.decimals ?? 0,
  })) textAnimationField(name).value = value;
  updateTextAnimationForm();
}

function formTextAnimation() {
  const type = textAnimationField('textAnimation').value;
  if (!type) return undefined;
  const animation = { type, duration: textAnimationField('animDuration').valueAsNumber,
    ease: textAnimationField('animEase').value };
  if (['words', 'lines'].includes(type)) animation.stagger = textAnimationField('animStagger').valueAsNumber;
  if (type === 'counter') {
    for (const [key, input] of [['from', 'animFrom'], ['to', 'animTo']]) {
      const value = textAnimationField(input).value.trim();
      animation[key] = isTemplateMarker(value) ? value : value ? Number(value.replace(',', '.')) : NaN;
    }
    animation.decimals = textAnimationField('animDecimals').valueAsNumber;
  }
  return animation;
}

$('playTextSample').onclick = () => {
  cancelAnimationFrame(textSampleFrame);
  const animation = formTextAnimation();
  if (!validTextAnim(animation)) return;
  const length = editingTextClip?.length ?? defaultImageLength;
  const start = performance.now();
  function draw(now) {
    const elapsed = Math.min(length, (now - start) / 1000);
    drawTextSample(elapsed);
    if (elapsed < length) textSampleFrame = requestAnimationFrame(draw);
  }
  textSampleFrame = requestAnimationFrame(draw);
};
textDialog.addEventListener('close', () => cancelAnimationFrame(textSampleFrame));

$('insertTextField').onclick = () => {
  const field = $('textTemplateField').value.trim();
  if (!validTemplateField(field)) {
    $('textError').textContent = 'Escribe de 1 a 40 letras, cifras, espacios o guiones bajos.';
    $('textTemplateField').focus();
    return;
  }
  const target = textFields.namedItem($('textTemplateTarget').value);
  const token = '{{' + field + '}}';
  if (target.name === 'value') {
    if (target.value.length - (target.selectionEnd - target.selectionStart) + token.length > target.maxLength) {
      $('textError').textContent = 'El texto admite hasta 1500 caracteres.';
      return;
    }
    target.setRangeText(token, target.selectionStart, target.selectionEnd, 'end');
  } else target.value = token;
  $('textError').textContent = '';
  target.focus();
  drawTextSample();
};

$('textTemplateField').onkeydown = event => {
  if (event.key === 'Enter') {
    event.preventDefault();
    $('insertTextField').click();
  }
};
