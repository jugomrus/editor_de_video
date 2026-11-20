'use strict';

const genericTextFonts = new Set(['sans-serif', 'serif', 'monospace', 'system-ui', 'cursive', 'fantasy']);
const suggestedTextFonts = [
  'Aptos', 'Arial', 'Arial Black', 'Arial Narrow', 'Avenir', 'Baskerville', 'Bodoni MT', 'Book Antiqua',
  'Bookman Old Style', 'Calibri', 'Cambria', 'Candara', 'Century Gothic', 'Charter', 'Comic Sans MS',
  'Consolas', 'Constantia', 'Corbel', 'Courier New', 'DejaVu Sans', 'DejaVu Serif', 'Didot', 'Futura',
  'Garamond', 'Georgia', 'Gill Sans', 'Helvetica', 'Helvetica Neue', 'Impact', 'Inter', 'Lato',
  'Liberation Mono', 'Liberation Sans', 'Liberation Serif', 'Lucida Console', 'Lucida Sans Unicode',
  'Menlo', 'Montserrat', 'Noto Sans', 'Noto Serif', 'Open Sans', 'Optima', 'Palatino Linotype',
  'Poppins', 'Roboto', 'Segoe UI', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Ubuntu', 'Verdana',
];
const maxTextFontBytes = 4 * 1024 * 1024;
const maxTextFontData = 24 * 1024 * 1024;
const maxTextFontBase64 = 4 * Math.ceil(maxTextFontBytes / 3);
const projectTextFonts = new Map();
const listedSystemFonts = new Set();
const bundledTextFonts = new Map(bundledTextFontData.map(([key, name, corporate]) => [
  name + ' · Incluida', { key, name, corporate, cssFamily: 'Editor-' + key },
]));
const loadedBundledTextFonts = new Set();
const pendingBundledTextFonts = new Map();
const comicSans = 'Comic Sans MS';
const comicNeue = 'Comic Neue · Incluida';
const bundledTextFamily = family => family.toLowerCase() === comicSans.toLowerCase() ? comicNeue : family;

function importedFontLabel(font) { return font.name + ' · Importada'; }

function registerBundledTextFont(key, variants) {
  pendingBundledTextFonts.get(key)?.(variants);
}

function readBundledTextFont(key) {
  return new Promise((resolve, reject) => {
    const script = element('script');
    let variants;
    pendingBundledTextFonts.set(key, data => { variants = data; });
    const finish = () => {
      pendingBundledTextFonts.delete(key);
      script.remove();
      if (variants) resolve(variants);
      else reject(new Error('Falta el archivo local de la fuente.'));
    };
    script.onload = script.onerror = finish;
    script.src = 'fuentes/' + key + '.js';
    document.head.append(script);
  });
}

function loadBundledTextFont(family) {
  family = bundledTextFamily(family);
  const font = bundledTextFonts.get(family);
  if (!font) return;
  font.loading ??= readBundledTextFont(font.key).then(variants => Promise.all(variants.map(async ([weight, style, data]) => {
    const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(data) : Uint8Array.from(atob(data), char => char.charCodeAt(0));
    return new FontFace(font.cssFamily, bytes, { weight, style }).load();
  }))).then(faces => {
    for (const face of faces) document.fonts.add(face);
    loadedBundledTextFonts.add(family);
  });
  font.loading.catch(() => { font.loading = null; });
  return font.loading;
}

function textFontCss(family) {
  if (genericTextFonts.has(family) || projectTextFonts.has(family)) return family;
  if (family.toLowerCase() === comicSans.toLowerCase()) {
    return '"Comic Sans MS", ' + bundledTextFonts.get(comicNeue).cssFamily + ', cursive';
  }
  if (bundledTextFonts.has(family)) return bundledTextFonts.get(family).cssFamily + ', sans-serif';
  const name = family.replace(/[\\"]/g, '\\$&');
  return '"' + name + '", sans-serif';
}

function validTextFonts(fonts) {
  if (!Array.isArray(fonts) || fonts.length > 80) return false;
  let size = 0;
  const ids = new Set();
  const names = new Set();
  return fonts.every(font => {
    if (!font || typeof font.id !== 'string' || !/^Fuente_[\da-f]{8,40}$/i.test(font.id) || ids.has(font.id) ||
        typeof font.name !== 'string' || !font.name.trim() || font.name.length > 120 || names.has(font.name) ||
        typeof font.data !== 'string' || !font.data || font.data.length > maxTextFontBase64 ||
        font.data.length % 4 !== 0 || /[^a-z0-9+/=]/i.test(font.data)) return false;
    ids.add(font.id);
    names.add(font.name);
    size += font.data.length;
    return size <= maxTextFontData;
  });
}

function readFontFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function loadTextFont(font, buffer) {
  const bytes = buffer ?? Uint8Array.from(atob(font.data), char => char.charCodeAt(0));
  const face = await new FontFace(font.id, bytes).load();
  return { id: font.id, name: font.name, data: font.data, face };
}

function setProjectTextFonts(fonts) {
  for (const { face } of projectTextFonts.values()) document.fonts.delete(face);
  projectTextFonts.clear();
  for (const font of fonts) {
    document.fonts.add(font.face);
    projectTextFonts.set(font.id, font);
  }
  refreshTextFontList();
}

function serializeTextFonts() {
  return [...projectTextFonts.values()].map(({ id, name, data }) => ({ id, name, data }));
}

async function importTextFont(file) {
  if (!file) return;
  if (!file.size || file.size > maxTextFontBytes || !/\.(ttf|otf|woff2?)$/i.test(file.name)) {
    throw new Error('Elige un archivo TTF, OTF, WOFF o WOFF2 de hasta 4 MiB.');
  }
  const buffer = await file.arrayBuffer();
  const data = await readFontFile(file);
  const existing = [...projectTextFonts.values()].find(font => font.data === data);
  if (existing) return existing.id;
  const base = file.name.replace(/\.[^.]+$/, '').trim().slice(0, 110) || 'Fuente importada';
  const names = new Set([...projectTextFonts.values()].map(font => font.name));
  let name = base;
  for (let number = 2; names.has(name); number++) name = base + ' (' + number + ')';
  const font = { id: 'Fuente_' + id().replaceAll('-', ''), name, data };
  if (!validTextFonts([...serializeTextFonts(), font])) throw new Error('El proyecto ha alcanzado el límite de fuentes incrustadas.');
  const loaded = await loadTextFont(font, buffer);
  document.fonts.add(loaded.face);
  projectTextFonts.set(loaded.id, loaded);
  refreshTextFontList();
  refreshProjectDirty();
  return loaded.id;
}
