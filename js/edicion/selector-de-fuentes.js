'use strict';

const textFontPicker = $('textFontPicker');
const textFontFilter = $('textFontFilter');
const textFontList = $('textFontList');
const fontSearchKey = name => name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

function textFontCatalog() {
  const corporate = [], included = [];
  for (const [value, { name, corporate: isCorporate }] of bundledTextFonts) {
    (isCorporate ? corporate : included).push({ value, name });
  }
  const imported = [...projectTextFonts.values()].map(font => ({
    name: font.name, value: importedFontLabel(font), family: font.id,
  }));
  const system = [...new Set([...genericTextFonts, ...suggestedTextFonts, ...listedSystemFonts])]
    .sort((a, b) => a.localeCompare(b, 'es')).map(name => ({ name, value: name }));
  return [
    ['Junta de Andalucía', corporate],
    ['Fuentes incluidas', included],
    ['Fuentes importadas', imported],
    ['Fuentes del sistema (según el equipo)', system],
  ];
}

function refreshTextFontList() {
  if (!textFontPicker.open) return;
  const groups = textFontCatalog();
  const query = fontSearchKey(textFontFilter.value.trim());
  const current = formTextStyle().family;
  const sections = [];
  for (const [title, fonts] of groups) {
    const matches = fonts.filter(font => fontSearchKey(font.name).includes(query));
    if (!matches.length) continue;
    const group = element('section', 'textFontGroup');
    group.append(element('h3', '', title));
    for (const { name, value, family = value } of matches) {
      const button = makeButton(name, () => {
        fontField.value = value;
        $('textError').textContent = '';
        textFontPicker.open = false;
        $('textFontPickerLabel').focus();
        drawTextSample();
      }, 'textFontChoice');
      button.type = 'button';
      button.style.fontFamily = textFontCss(family);
      if (family === current) button.setAttribute('aria-current', 'true');
      group.append(button);
    }
    sections.push(group);
  }
  textFontList.replaceChildren(...(sections.length ? sections : [element('p', 'hint', 'No se encontraron fuentes.')]));
  textFontList.scrollTop = 0;
}

textFontPicker.addEventListener('toggle', () => {
  if (!textFontPicker.open || !textDialog.open) return;
  textFontFilter.value = '';
  refreshTextFontList();
  textFontFilter.focus();
  for (const family of bundledTextFonts.keys()) loadBundledTextFont(family).catch(() => {});
});
textFontFilter.addEventListener('input', refreshTextFontList);
textFontFilter.addEventListener('keydown', event => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  textFontList.querySelector('button')?.focus();
});
textFontPicker.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !textFontPicker.open) return;
  event.preventDefault();
  textFontPicker.open = false;
  $('textFontPickerLabel').focus();
});
textDialog.addEventListener('close', () => { textFontPicker.open = false; });
