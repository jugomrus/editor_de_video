'use strict';

const subtitleAsset = Object.freeze({ id: '@subtitulos', name: 'Subtítulos', kind: 'subtitles', duration: maxAssetLength });
const subtitleModes = ['line', 'karaoke', 'word'];
const subtitleStyles = new WeakMap();

function subtitleTime(value) {
  const match = /^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)[.,](\d{3})$/.exec(value);
  return match ? Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 1000 : NaN;
}

function parseSubtitleCues(value, vtt) {
  const blocks = value.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim().split(/\n[ \t]*\n+/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    if (vtt && /^(WEBVTT|NOTE|STYLE|REGION)(?:\s|$)/.test(lines[0])) {
      if (!/^WEBVTT(?:\s|$)/.test(lines[0])) continue;
      lines.shift();
      if (!lines.some(line => line.includes('-->'))) continue;
    }
    const index = lines.findIndex(line => line.includes('-->'));
    const range = index >= 0 && /^\s*(\S+)\s+-->\s+(\S+)/.exec(lines[index]);
    const start = range ? subtitleTime(range[1]) : NaN;
    const end = range ? subtitleTime(range[2]) : NaN;
    const text = lines.slice(index + 1).join('\n').replace(/<[^>]*>/g, '').trim()
      .replace(/&(amp|lt|gt|nbsp);/g, (_, key) => ({ amp: '&', lt: '<', gt: '>', nbsp: ' ' })[key]);
    if (!(start >= 0 && end > start && end <= maxAssetLength) || !text || text.length > 1500) {
      throw new Error('Revisa el bloque de subtítulos ' + (cues.length + 1) + '.');
    }
    cues.push({ start, end, text });
  }
  if (!cues.length || cues.length > 20000) throw new Error('El archivo debe contener entre 1 y 20.000 frases.');
  return cues.sort((a, b) => a.start - b.start);
}
function parseSrt(value) { return parseSubtitleCues(value, false); }
function parseVtt(value) { return parseSubtitleCues(value, true); }

function validClipSubtitles(subtitles, fonts) {
  return Boolean(subtitles && subtitleModes.includes(subtitles.mode) &&
    Number.isInteger(subtitles.maxLines) && subtitles.maxLines >= 1 && subtitles.maxLines <= 4 &&
    validColor(subtitles.highlight) && validClipText(subtitles.style, fonts) && Array.isArray(subtitles.cues) &&
    subtitles.cues.length && subtitles.cues.length <= 20000 && subtitles.cues.every((cue, index, cues) =>
      cue && Number.isFinite(cue.start) && Number.isFinite(cue.end) && cue.start >= 0 && cue.end > cue.start &&
      cue.end <= maxAssetLength && (!index || cues[index - 1].start <= cue.start) &&
      typeof cue.text === 'string' && cue.text.trim() && cue.text.length <= 1500));
}

function activeSubtitle(cues, time) {
  let low = 0, high = cues.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (cues[middle].start <= time) low = middle + 1;
    else high = middle;
  }
  // Los archivos VTT pueden contener frases superpuestas. La más reciente tiene prioridad.
  let ends = subtitleEnds.get(cues);
  if (!ends) {
    let latest = 0;
    ends = cues.map(cue => latest = Math.max(latest, cue.end));
    subtitleEnds.set(cues, ends);
  }
  for (let index = low - 1; index >= 0 && ends[index] > time; index--) {
    if (cues[index].end > time) return cues[index];
  }
  return null;
}
const subtitleEnds = new WeakMap();

function subtitleSurface(clip, width, height, time) {
  const config = clip.subtitles;
  const source = clipSourceTime(clip, time);
  const cue = activeSubtitle(config.cues, source);
  if (!cue) return null;
  const words = cue.text.match(/\S+/g);
  let index = -1;
  if (config.mode !== 'line') {
    const counts = words.map(word => textCharacters(word).length);
    const target = (source - cue.start) / (cue.end - cue.start) * counts.reduce((a, b) => a + b, 0);
    let sum = 0;
    index = counts.findIndex(count => (sum += count) > target);
    if (index < 0) index = words.length - 1;
  }
  let cached = subtitleStyles.get(config);
  if (cached?.cue !== cue || cached.index !== index) {
    const text = { ...config.style, value: config.mode === 'word' ? words[index] : cue.text };
    cached = { cue, index, text, animation: config.mode === 'karaoke' ? { type: 'highlight', index, color: config.highlight } : null };
    subtitleStyles.set(config, cached);
  }
  return textSurface(cached.text, width, height, cached.animation, 0, config.maxLines);
}

async function importSubtitleFile(file, start = state.time) {
  const cues = (/\.vtt$/i.test(file.name) ? parseVtt : parseSrt)(await file.text());
  const style = { ...defaultText, value: 'Subtítulos', size: 47, background: true, maxWidth: 90 };
  await loadBundledTextFont(style.family);
  return addGeneratedClip(subtitleAsset, 'subtitles', { cues, style, mode: 'line', maxLines: 2, highlight: '#facc15' },
    { start, length: Math.max(...cues.map(cue => cue.end)), transform: { ...defaultTransform, y: 0.82 } });
}

const subtitleDialog = $('subtitleDialog'), subtitleForm = $('subtitleForm');
const subtitleInput = name => subtitleForm.elements.namedItem(name);
const cueSeconds = input => /^\d+(?:[.,]\d{1,3})?$/.test(input.trim()) ? Number(input.replace(',', '.')) : NaN;
let editingSubtitles;
const subtitleRows = rowEditor($('subtitleRows'), [
  { label: 'Inicio (s)', decimal: true, className: 'subtitleTimeColumn' },
  { label: 'Fin (s)', decimal: true, className: 'subtitleTimeColumn' },
  { label: 'Texto', multiline: true, maxLength: 1500 },
], {
  label: 'Frases de subtítulos', max: 20000, pageSize: 100, addLabel: 'Añadir frase', removeLabel: 'Quitar frase',
  newRow(rows) {
    const end = cueSeconds(rows.at(-1)?.[1] ?? '');
    const start = Number.isFinite(end) && end < maxAssetLength ? end : editingSubtitles.offset;
    return [start, Math.min(maxAssetLength, start + 2), ''];
  },
  select([start]) {
    const time = cueSeconds(start);
    if (!Number.isFinite(time) || time > maxAssetLength) return;
    const clip = editingSubtitles;
    seek(Math.max(clip.start, clipTimelineTime(clip, time)));
  },
});

function openSubtitleEditor(clip) {
  if (busy) return;
  pause();
  syncPreview();
  editingSubtitles = clip;
  const { cues, style, mode, maxLines, highlight } = clip.subtitles;
  const values = { mode, maxLines, highlight, size: style.size, color: style.color, background: style.background };
  subtitleRows.set(cues.map(({ start, end, text }) => [start, end, text]));
  for (const [name, value] of Object.entries(values)) {
    const input = subtitleInput(name);
    if (input.type === 'checkbox') input.checked = value;
    else input.value = value;
  }
  $('subtitleStatus').textContent = '';
  subtitleDialog.showModal();
}

subtitleForm.onsubmit = event => {
  event.preventDefault();
  try {
    const cues = subtitleRows.read().map(([from, to, value], index) => {
      const start = cueSeconds(from), end = cueSeconds(to), text = value.trim();
      if (!(start >= 0 && end > start && end <= maxAssetLength) || !text) {
        throw new Error('Revisa el inicio, el fin o el texto de la fila ' + (index + 1) + '.');
      }
      return { start, end, text };
    }).sort((a, b) => a.start - b.start);
    if (!cues.length) throw new Error('Añade al menos una frase.');
    const style = { ...editingSubtitles.subtitles.style, size: subtitleInput('size').valueAsNumber,
      color: subtitleInput('color').value, background: subtitleInput('background').checked };
    const subtitles = { cues, style, mode: subtitleInput('mode').value, maxLines: subtitleInput('maxLines').valueAsNumber,
      highlight: subtitleInput('highlight').value };
    if (!validClipSubtitles(subtitles, projectTextFonts)) throw new Error('Revisa los valores de estilo.');
    const clip = editingSubtitles;
    const lastEnd = Math.max(...cues.map(cue => cue.end));
    const previousEnd = Math.max(...clip.subtitles.cues.map(cue => cue.end));
    const length = lastEnd > previousEnd ? Math.max(clip.length, (lastEnd - clip.offset) / clipRate(clip)) : clip.length;
    if (length > clip.length && !canPlace([{ ...clip, length }], new Set([clip.id]))) {
      throw new Error('La última frase necesita más espacio en esta pista. Acorta su tiempo o libera espacio después del clip.');
    }
    recordEdit();
    clip.length = length;
    clip.subtitles = subtitles;
    render();
    subtitleDialog.close();
  } catch (error) { $('subtitleStatus').textContent = error.message; }
};
$('cancelSubtitles').onclick = () => subtitleDialog.close();
$('importSubtitles').onclick = () => $('subtitleFile').click();
$('subtitleFile').onchange = event => {
  const files = [...event.target.files];
  event.target.value = '';
  importFiles(files, state.time);
};
