'use strict';

const templatePattern = /\{\{\s*([\p{L}\p{N}_ ]{1,40}?)\s*\}\}/gu;
const validTemplateField = value => typeof value === 'string' && value.trim() === value &&
  value.length >= 1 && value.length <= 40 && /^[\p{L}\p{N}_ ]+$/u.test(value);
const templateNames = value => typeof value === 'string' ?
  [...value.matchAll(templatePattern)].map(match => match[1].trim()).filter(Boolean) : [];
const isTemplateMarker = value => typeof value === 'string' &&
  /^\{\{\s*[\p{L}\p{N}_ ]{1,40}\s*\}\}$/u.test(value) && templateNames(value).length === 1;

function clipTemplateFields(clip) {
  return new Set([
    ...(clip.field ? [clip.field] : []), ...templateNames(clip.text?.value),
    ...templateNames(clip.textAnim?.from), ...templateNames(clip.textAnim?.to),
    ...(clip.shape?.fill.colors ?? []).flatMap(templateNames),
    ...(clip.chart?.data ?? []).flatMap(item => templateNames(item.value)),
  ]);
}

function templateFields(project) {
  const fields = new Map();
  for (const clip of project.clips) {
    for (const name of clipTemplateFields(clip)) {
      if (!fields.has(name)) fields.set(name, []);
      fields.get(name).push(clip.id);
    }
  }
  return fields;
}

function parseCsv(value) {
  const content = value.replace(/^\uFEFF/, '');
  let quoted = false, semicolons = 0, commas = 0, tabs = 0;
  for (const char of content) {
    if (char === '"') quoted = !quoted;
    if (quoted) continue;
    if (char === '\r' || char === '\n') break;
    if (char === ';') semicolons++;
    if (char === ',') commas++;
    if (char === '\t') tabs++;
  }
  const separator = tabs > Math.max(semicolons, commas) ? '\t' : semicolons >= commas && semicolons ? ';' : ',';
  const rows = [];
  let row = [], cell = '', closed = false;
  quoted = false;
  function addCell() { row.push(cell); cell = ''; closed = false; }
  function addRow() {
    addCell();
    if (row.some(value => String(value).trim())) rows.push(row);
    row = [];
  }
  for (let index = 0; index < content.length; index++) {
    const char = content[index];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (content[index + 1] === '"') { cell += '"'; index++; }
      else { quoted = false; closed = true; }
    } else if (char === separator) addCell();
    else if (char === '\r' || char === '\n') {
      if (char === '\r' && content[index + 1] === '\n') index++;
      addRow();
    } else if (char === '"' && !cell && !closed) quoted = true;
    else if (!closed) cell += char;
    else if (char !== ' ' && char !== '\t') throw new Error('Hay caracteres después de una celda entrecomillada.');
  }
  if (quoted) throw new Error('Hay una celda entrecomillada sin cerrar.');
  addRow();
  return rows;
}

async function readRows(file) {
  let rows;
  if (/\.xlsx$/i.test(file.name)) {
    const book = XLSX.read(await file.arrayBuffer(), { type: 'array', sheets: 0, dense: true });
    rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1, defval: '', blankrows: false, raw: true });
  } else rows = parseCsv(await file.text());
  const header = rows.shift()?.map(value => String(value).trim()) ?? [];
  if (!header.length || !rows.length) throw new Error('La hoja debe tener encabezados y al menos una fila.');
  const identifiers = header.filter(Boolean).map(value => value.toLocaleLowerCase('es'));
  if (new Set(identifiers).size !== identifiers.length) throw new Error('Los nombres de columna deben ser únicos.');
  return { header, rows };
}

function parseTemplateNumber(value) {
  if (typeof value === 'number') return value;
  const text = String(value).trim();
  if (/^[+-]?[1-9]\d{0,2}(?:\.\d{3})+(?:,\d+)?$/.test(text)) {
    return Number(text.replaceAll('.', '').replace(',', '.'));
  }
  if (/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:e[+-]?\d+)?$/i.test(text)) {
    return Number(text.replace(',', '.'));
  }
  return NaN;
}

function applyRow(project, row, media = new Map(), interpretedNumbers) {
  const result = structuredClone(project);
  const assets = new Map(result.assets.map(asset => [asset.id, asset]));
  function cell(field) {
    const name = field.trim();
    if (!Object.hasOwn(row, name) || row[name] === undefined || row[name] === null) {
      throw new Error('Falta la columna «' + name + '».');
    }
    return row[name];
  }
  function substitute(value) {
    return typeof value === 'string' ? value.replace(templatePattern, (_, name) => String(cell(name))) : value;
  }
  function numeric(value) {
    if (!isTemplateMarker(value)) return value;
    const field = templateNames(value)[0];
    const raw = cell(field);
    const number = parseTemplateNumber(raw);
    if (!Number.isFinite(number)) throw new Error('«' + raw + '» no es un número válido para ' + value + '.');
    interpretedNumbers?.set(field, { raw, number });
    return number;
  }
  const linkedAssets = new Map();
  for (const clip of result.clips) {
    if (clip.text) clip.text.value = substitute(clip.text.value);
    if (clip.textAnim?.type === 'counter') {
      clip.textAnim.from = numeric(clip.textAnim.from);
      clip.textAnim.to = numeric(clip.textAnim.to);
    }
    if (clip.shape) {
      clip.shape.fill.colors = clip.shape.fill.colors.map(color => {
        const resolved = String(substitute(color)).trim();
        if (!validColor(resolved)) throw new Error('«' + resolved + '» no es un color hexadecimal válido.');
        return resolved;
      });
    }
    if (clip.chart) for (const item of clip.chart.data) item.value = numeric(item.value);
    if (!clip.field) continue;
    const name = String(cell(clip.field)).trim();
    const asset = media.get(name);
    if (!asset) throw new Error('No se encontró el archivo «' + name + '» para «' + clip.field + '».');
    if (asset.kind !== assets.get(clip.asset)?.kind) throw new Error('«' + name + '» tiene un tipo de archivo distinto al del clip.');
    if (clip.linkId && !asset.hasAudio) throw new Error('«' + name + '» no tiene el audio vinculado que requiere el clip.');
    if (clip.offset + clipSourceLength(clip) > asset.duration + epsilon) throw new Error('«' + name + '» es más corto que el tramo del clip.');
    assets.set(asset.id, asset);
    clip.asset = asset.id;
    if (clip.linkId) linkedAssets.set(clip.linkId, asset.id);
    delete clip.field;
  }
  for (const clip of result.clips) {
    if (clip.linkId && linkedAssets.has(clip.linkId)) clip.asset = linkedAssets.get(clip.linkId);
  }
  result.assets = [...assets.values()].filter(asset => result.clips.some(clip => clip.asset === asset.id))
    .map(({ url, file, ...asset }) => asset);
  const validated = readProject(result);
  if (!validated) throw new Error('Los valores de esta fila producen un proyecto inválido.');
  validated.assets = validated.assets.map(asset => assets.get(asset.id));
  return validated;
}

function addTemplateBadge(button, clip) {
  const names = [...clipTemplateFields(clip)];
  if (!names.length) return;
  button.classList.add('fieldClip');
  button.append(element('span', 'fieldBadge', '{ }'));
  button.title += ' · Campos: ' + names.join(', ');
}

let templateColumns = [];
function refreshTemplateColumns(headers = templateColumns) {
  templateColumns = headers;
  const names = new Set([...templateFields(projectContents()).keys(), ...templateColumns.filter(validTemplateField)]);
  $('templateColumns').replaceChildren(...[...names].map(name => new Option(name)));
}

const mediaFieldDialog = $('mediaFieldDialog');
const mediaFieldForm = $('mediaFieldForm');
let editingMediaField;
$('setMediaField').onclick = () => {
  const clip = selectedPresetClip();
  if (!clip || busy || !['video', 'image'].includes(assetOf(clip.asset)?.kind)) return;
  pause();
  editingMediaField = clip;
  refreshTemplateColumns();
  mediaFieldForm.elements.namedItem('field').value = clip.field ?? '';
  $('mediaFieldStatus').textContent = '';
  mediaFieldDialog.showModal();
};
mediaFieldForm.onsubmit = event => {
  event.preventDefault();
  const field = mediaFieldForm.elements.namedItem('field').value.trim();
  if (field && !validTemplateField(field)) {
    $('mediaFieldStatus').textContent = 'Usa de 1 a 40 letras, cifras, espacios o guiones bajos.';
    return;
  }
  const clip = editingMediaField;
  if ((clip.field ?? '') !== field) {
    recordEdit();
    if (field) clip.field = field;
    else delete clip.field;
    render();
  }
  mediaFieldDialog.close();
};
$('cancelMediaField').onclick = () => mediaFieldDialog.close();
