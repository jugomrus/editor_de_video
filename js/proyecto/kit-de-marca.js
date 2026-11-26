'use strict';

let brandKit;
const brandMedia = { logo: 'Logotipo', intro: 'Intro', closing: 'Cierre' };
const brandStore = (mode, operation) => localProjectStore('editor-video-local-marca', 'kits', mode, operation);
const brandStorageKey = location.pathname;

async function initBrandKit() {
  try { brandKit = await brandStore('readonly', store => store.get(brandStorageKey)); }
  catch { /* El editor sigue disponible si el navegador bloquea el almacenamiento. */ }
}

async function reconnectBrandMedia() {
  await brandReady;
  const stored = [...new Set(Object.keys(brandMedia).map(key => brandKit?.[key]).filter(Boolean))];
  if (!stored.length) return;
  const identities = new Set(stored.map(mediaIdentity));
  const missing = state.assets.filter(asset => !asset.url && identities.has(mediaIdentity(asset)));
  if (!missing.length) return;
  const { linked } = await linkMediaMatches(missing, stored.map(file => ({ file })), true);
  if (linked) render();
}

function brandTextStyle(text) {
  if (!brandKit) return text;
  return { ...text, family: brandKit.family, color: brandKit.foreground,
    background: true, backgroundColor: brandKit.background, strokeColor: brandKit.background };
}

async function openBrandKit() {
  await brandReady;
  if (busy || document.querySelector('dialog[open]')) return;
  $('projectMenu').hidePopover();
  pause();
  syncPreview();
  const dialog = makeEditorDialog('Kit de marca');
  const form = dialog.querySelector('form');
  const colorStyle = element('div', 'dialogGrid');
  const draft = { ...brandKit };
  function field(label, key, type, fallback) {
    const container = element('label', 'exportFormat', label);
    const input = element('input');
    Object.assign(input, { type, value: draft[key] ?? fallback, required: true, maxLength: 120 });
    container.append(input);
    colorStyle.append(container);
    return input;
  }
  const family = field('Fuente', 'family', 'text', 'Arial');
  const foreground = field('Color del texto', 'foreground', 'color', '#ffffff');
  const background = field('Color del fondo', 'background', 'color', '#162d24');
  const sample = element('p', 'brandSample', 'Texto y rótulos');
  function previewStyle() {
    sample.style.fontFamily = family.value;
    sample.style.color = foreground.value;
    sample.style.backgroundColor = background.value;
    loadBundledTextFont(family.value.trim())?.catch(() => {});
  }
  form.append(element('p', 'hint', 'Los textos y rótulos nuevos usan estos colores y esta fuente. Puedes aplicar el kit a textos que ya estén en el montaje.'), colorStyle, sample);
  for (const [key, label] of Object.entries(brandMedia)) {
    const row = element('div', 'brandMediaRow');
    const caption = element('label', 'exportFormat', label);
    const input = element('input');
    const name = element('span', 'hint');
    const show = () => { name.textContent = draft[key]?.name ?? 'Sin archivo'; };
    input.type = 'file';
    input.accept = key === 'logo' ? 'image/*' : 'image/*,video/*';
    input.onchange = () => {
      const selected = input.files?.[0];
      if (selected) { draft[key] = selected; show(); }
    };
    caption.append(input);
    row.append(caption, name, effectAction('Quitar', () => { delete draft[key]; input.value = ''; show(); }, 'Quitar ' + label.toLowerCase()));
    show();
    form.append(row);
  }
  const status = element('p', 'hint');
  status.setAttribute('role', 'status');
  const actions = element('div', 'actions');
  const save = element('button', 'primary', 'Guardar kit');
  actions.append(effectAction('Cancelar', () => dialog.close()), save);
  form.append(status, actions);
  form.oninput = previewStyle;
  form.onsubmit = async event => {
    event.preventDefault();
    const font = family.value.trim();
    if (!font || /^[\s]*Fuente_/i.test(font) || /[\u0000-\u001f]/.test(font)) {
      status.textContent = 'Indica el nombre de una fuente integrada o instalada.';
      return;
    }
    save.disabled = true;
    const next = { ...draft, family: font, foreground: foreground.value, background: background.value };
    try {
      await brandStore('readwrite', store => store.put(next, brandStorageKey));
      brandKit = next;
      dialog.close();
      notice('Kit de marca guardado.');
    } catch {
      status.textContent = 'No se pudo guardar el kit en este navegador. Comprueba el espacio disponible.';
    } finally { save.disabled = false; }
  };
  dialog.showModal();
  previewStyle();
}

async function insertBrandMedia(kind) {
  await brandReady;
  if (busy) return;
  $('projectMenu').hidePopover();
  const file = brandKit?.[kind];
  if (!file) { notice('Añade el archivo en Proyecto → Kit de marca.'); return; }
  const selected = selectedClips().find(clip => clip.text);
  const start = kind === 'intro' ? 0 : kind === 'closing' ? duration() : selected?.start ?? Math.min(state.time, duration());
  await importFiles([file]);
  const asset = state.assets.find(item => mediaIdentity(item) === mediaIdentity(file));
  if (!asset?.url || (kind === 'logo' ? asset.kind !== 'image' : !['image', 'video'].includes(asset.kind))) {
    notice('El archivo del kit no es una imagen o un vídeo compatible.');
    return;
  }
  const length = kind === 'logo' ? selected?.length ?? Math.min(5, duration() - start || 5) : assetLength(asset);
  if (Math.max(start + length, duration() + (kind === 'intro' ? length : 0)) > maxTimeline ||
      kind === 'intro' && state.markers.some(marker => marker.time + length > maxTimeline)) {
    notice('El archivo supera la duración máxima de la línea de tiempo.');
    return;
  }
  recordEdit();
  if (kind === 'intro') {
    state.clips = state.clips.map(clip => ({ ...clip, start: clip.start + length }));
    state.markers = state.markers.map(marker => ({ ...marker, time: marker.time + length }));
  }
  const track = kind === 'logo' ? prependVisualTrack() : state.tracks.findIndex(track => track.kind === 'video');
  const { clip } = placeClip(asset, track < 0 ? appendTrack('video') : track, start, false, length);
  if (kind === 'logo') clip.transform = { ...defaultTransform, x: 0.85, y: 0.15, scale: 0.22 };
  selectInsertedClip(clip);
  notice(brandMedia[kind] + ' del kit añadido al montaje.');
}

$('brandKit').onclick = openBrandKit;
$('insertBrandLogo').onclick = () => insertBrandMedia('logo');
$('insertBrandIntro').onclick = () => insertBrandMedia('intro');
$('insertBrandClosing').onclick = () => insertBrandMedia('closing');
const brandReady = initBrandKit();
