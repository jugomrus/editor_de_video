'use strict';

const textAsset = Object.freeze({ id: '@texto', name: 'Texto', kind: 'text', duration: maxAssetLength });
const defaultText = Object.freeze({
  value: 'Tu texto', family: 'Source Sans 3 · Incluida', size: 72, weight: 700, italic: false, underline: false, strike: false,
  align: 'center', letterSpacing: 0, lineHeight: 1.2, maxWidth: 85, color: '#ffffff', opacity: 100,
  stroke: 0, strokeColor: '#000000', background: false, backgroundColor: '#000000',
  padding: 12, shadow: false, shadowColor: '#000000', casing: 'original',
});
const textRanges = {
  size: [8, 300], weight: [100, 900], letterSpacing: [-20, 80], lineHeight: [0.6, 3],
  maxWidth: [10, 100], opacity: [0, 100], stroke: [0, 24], padding: [0, 100],
};
const textChoices = { align: ['left', 'center', 'right'], casing: ['original', 'upper', 'lower'] };
const textSurfaces = new WeakMap();
const textGraphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

function validClipText(text, fonts) {
  return Boolean(text && typeof text.value === 'string' && text.value.length <= 1500 && text.value.trim() &&
    typeof text.family === 'string' && text.family.trim() && text.family.length <= 120 && !/[\u0000-\u001f]/.test(text.family) &&
    (!/^Fuente_/i.test(text.family) || fonts.has(text.family)) &&
    Object.entries(textRanges).every(([key, [min, max]]) => Number.isFinite(text[key]) && text[key] >= min && text[key] <= max) &&
    Object.entries(textChoices).every(([key, options]) => options.includes(text[key])) &&
    ['italic', 'underline', 'strike', 'background', 'shadow'].every(key => typeof text[key] === 'boolean') &&
    ['color', 'strokeColor', 'backgroundColor', 'shadowColor'].every(key => typeof text[key] === 'string' && /^#[\da-f]{6}$/i.test(text[key])));
}

function clipDisplayName(clip) {
  return clip.text ? clip.text.value.trim().replace(/\s+/g, ' ').slice(0, 85) : assetOf(clip.asset).name;
}

function textCharacters(value) {
  return textGraphemes ? Array.from(textGraphemes.segment(value), part => part.segment) : Array.from(value);
}

function wrapTextLines(value, maxWidth, measure) {
  const lines = [];
  for (const paragraph of value.split(/\r?\n/)) {
    let line = '';
    for (const word of paragraph.match(/\S+\s*|\s+/g) ?? []) {
      if (line && measure((line + word).trimEnd()) > maxWidth) {
        lines.push(line.trimEnd());
        line = '';
      }
      if (measure(word.trimEnd()) <= maxWidth) {
        line += word;
        continue;
      }
      for (const letter of textCharacters(word.trimEnd())) {
        if (line && measure(line + letter) > maxWidth) {
          lines.push(line);
          line = '';
        }
        line += letter;
      }
      if (/\s$/.test(word)) line += ' ';
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

function setTextPen(context, text) {
  context.font = (text.italic ? 'italic ' : '') + text.weight + ' ' + text.size + 'px ' + textFontCss(text.family);
  context.textAlign = 'left';
  context.textBaseline = 'alphabetic';
  if ('letterSpacing' in context) context.letterSpacing = text.letterSpacing + 'px';
}

function textSurface(text, frameWidth, frameHeight) {
  const aspect = frameWidth / frameHeight;
  const cached = textSurfaces.get(text);
  if (cached?.aspect === aspect) return cached;
  const canvas = element('canvas');
  const context = canvas.getContext('2d');
  setTextPen(context, text);
  const value = text.casing === 'upper' ? text.value.toLocaleUpperCase() :
    text.casing === 'lower' ? text.value.toLocaleLowerCase() : text.value;
  const measure = line => context.measureText(line).width;
  const padding = Math.ceil((text.background ? text.padding : 0) + text.stroke + (text.shadow ? 16 : 0) + text.size * 0.23);
  const shortEdge = 1080;
  const logicalWidth = shortEdge * Math.max(1, aspect);
  const maxWidth = Math.max(32, logicalWidth * text.maxWidth / 100 - 2 * padding);
  const lines = wrapTextLines(value, maxWidth, measure);
  const widths = lines.map(measure);
  const metrics = context.measureText('Ágj');
  const ascent = metrics.fontBoundingBoxAscent || text.size;
  const descent = metrics.fontBoundingBoxDescent || text.size * 0.3;
  const lineHeight = text.size * text.lineHeight;
  const contentWidth = Math.max(1, ...widths);
  const width = Math.ceil(contentWidth + 2 * padding);
  const height = Math.ceil(ascent + descent + (lines.length - 1) * lineHeight + 2 * padding);
  const rasterScale = Math.min(1, 4096 / Math.max(width, height), Math.sqrt(4000000 / (width * height)));
  canvas.width = Math.max(1, Math.ceil(width * rasterScale));
  canvas.height = Math.max(1, Math.ceil(height * rasterScale));
  context.scale(rasterScale, rasterScale);
  setTextPen(context, text);
  if (text.background) {
    context.fillStyle = text.backgroundColor;
    context.fillRect(0, 0, width, height);
  }
  context.fillStyle = text.color;
  context.strokeStyle = text.strokeColor;
  context.lineWidth = text.stroke * 2;
  context.lineJoin = 'round';
  lines.forEach((line, index) => {
    const free = contentWidth - widths[index];
    const x = padding + (text.align === 'center' ? free / 2 : text.align === 'right' ? free : 0);
    const y = padding + ascent + index * lineHeight;
    if (text.stroke) context.strokeText(line, x, y);
    if (text.shadow) {
      context.shadowColor = text.shadowColor;
      context.shadowBlur = 8 * rasterScale;
      context.shadowOffsetY = 4 * rasterScale;
    }
    context.fillText(line, x, y);
    if (text.underline) context.fillRect(x, y + text.size * 0.09, widths[index], Math.max(1, text.size / 16));
    if (text.strike) context.fillRect(x, y - text.size * 0.31, widths[index], Math.max(1, text.size / 16));
    if (text.shadow) context.shadowColor = 'transparent';
  });
  const surface = { canvas, width, height, aspect };
  textSurfaces.set(text, surface);
  return surface;
}

function textCompositionRect(width, height, surface, transform) {
  const factor = Math.min(width, height) / 1080;
  return compositionRect(width, height, { naturalWidth: surface.width * factor, naturalHeight: surface.height * factor },
    'actual', transform);
}

function updateTextCompositionLayer(layer, width, height) {
  const surface = textSurface(layer.clip.text, width, height);
  if (layer.textSurface !== surface) {
    layer.textSurface = surface;
    layer.media.width = surface.canvas.width;
    layer.media.height = surface.canvas.height;
    layer.media.getContext('2d').drawImage(surface.canvas, 0, 0);
  }
  return surface;
}
