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
const shadowDefaults = Object.freeze({ shadowAngle: 90, shadowDistance: 4, shadowBlur: 8 });
const shadowRanges = { shadowAngle: [0, 360], shadowDistance: [0, 100], shadowBlur: [0, 50] };
const textShadow = text => ({ ...shadowDefaults, ...Object.fromEntries(Object.keys(shadowDefaults)
  .filter(key => text[key] !== undefined).map(key => [key, text[key]])) });
const textChoices = { align: ['left', 'center', 'right'], casing: ['original', 'upper', 'lower'] };
const textSurfaces = new WeakMap();
const textLayouts = new WeakMap();
const textGraphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

function shadowReach(text) {
  const { shadowDistance, shadowBlur } = textShadow(text);
  return Math.ceil(shadowDistance + shadowBlur * 1.5);
}

function validClipText(text, fonts) {
  return Boolean(text && typeof text.value === 'string' && text.value.length <= 1500 && text.value.trim() &&
    typeof text.family === 'string' && text.family.trim() && text.family.length <= 120 && !/[\u0000-\u001f]/.test(text.family) &&
    (!/^Fuente_/i.test(text.family) || fonts.has(text.family)) &&
    Object.entries(textRanges).every(([key, [min, max]]) => Number.isFinite(text[key]) && text[key] >= min && text[key] <= max) &&
    Object.entries(textChoices).every(([key, options]) => options.includes(text[key])) &&
    (text.fitVertical === undefined || typeof text.fitVertical === 'boolean') &&
    Object.entries(shadowRanges).every(([key, [min, max]]) => text[key] === undefined ||
      Number.isFinite(text[key]) && text[key] >= min && text[key] <= max) &&
    ['italic', 'underline', 'strike', 'background', 'shadow'].every(key => typeof text[key] === 'boolean') &&
    ['color', 'strokeColor', 'backgroundColor', 'shadowColor'].every(key => typeof text[key] === 'string' && /^#[\da-f]{6}$/i.test(text[key])));
}

function clipDisplayName(clip) {
  if (clip.shape) return (clip.shape.type === 'fullFrame' ? 'Fondo · ' + shapeFills[clip.shape.fill.kind] : 'Forma · ' + shapeTypes[clip.shape.type]);
  if (clip.chart) return 'Gráfico · ' + chartTypes[clip.chart.type];
  return clip.text ? clip.text.value.trim().replace(/\s+/g, ' ').slice(0, 85) : assetOf(clip.asset).name;
}

function textCharacters(value) {
  return textGraphemes ? Array.from(textGraphemes.segment(value), part => part.segment) : Array.from(value);
}

function wrapTextLines(value, maxWidth, measure) {
  const lines = [];
  for (const paragraph of value.split(/\r?\n/)) {
    let line = '';
    for (const word of paragraph.match(/\S+(?:[ \t]+·[ \t]+\S+)?[ \t]*|[ \t]+/g) ?? []) {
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

function textLayout(text, frameWidth, frameHeight, maxLines = Infinity) {
  const aspect = frameWidth / frameHeight;
  const cached = textLayouts.get(text);
  if (cached?.aspect === aspect && cached.maxLines === maxLines) return cached;
  const context = element('canvas').getContext('2d');
  const value = text.casing === 'upper' ? text.value.toLocaleUpperCase() :
    text.casing === 'lower' ? text.value.toLocaleLowerCase() : text.value;
  const measure = line => context.measureText(line).width;
  const logicalWidth = 1080 * Math.max(1, aspect);
  const original = text;
  let padding, lines;
  function wrapAt(size) {
    text = size === original.size ? original : { ...original, size };
    setTextPen(context, text);
    padding = Math.ceil((text.background ? text.padding : 0) + text.stroke + (text.shadow ? shadowReach(text) : 0) + text.size * 0.23);
    const width = Math.max(32, logicalWidth * text.maxWidth / 100 - 2 * padding);
    lines = wrapTextLines(value, width, measure);
  }
  wrapAt(original.size);
  if (original.fitVertical && aspect < 1) {
    const target = Math.max(2, value.split(/\r?\n/).length);
    const minimum = Math.min(original.size, 28);
    if (lines.length > target && original.size > minimum) {
      let low = minimum, high = Math.floor(original.size);
      while (high - low > 1) {
        const size = Math.floor((low + high) / 2);
        wrapAt(size);
        if (lines.length <= target) low = size;
        else high = size;
      }
      wrapAt(low);
    }
  }
  if (lines.length > maxLines) {
    lines.length = maxLines;
    let last = lines.at(-1);
    while (last && measure(last + '…') > maxWidth) last = last.slice(0, -1);
    lines[maxLines - 1] = last + '…';
  }
  const widths = lines.map(measure);
  const metrics = context.measureText('Ágj');
  const ascent = metrics.fontBoundingBoxAscent || text.size;
  const descent = metrics.fontBoundingBoxDescent || text.size * 0.3;
  const lineHeight = text.size * text.lineHeight;
  const contentWidth = Math.max(1, ...widths);
  const width = Math.ceil(contentWidth + 2 * padding);
  const height = Math.ceil(ascent + descent + (lines.length - 1) * lineHeight + 2 * padding);
  const rasterScale = Math.min(1, 4096 / Math.max(width, height), Math.sqrt(4000000 / (width * height)));
  let graphemeIndex = 0, wordIndex = 0;
  const rows = lines.map((line, index) => {
    const free = contentWidth - widths[index];
    const x = padding + (text.align === 'center' ? free / 2 : text.align === 'right' ? free : 0);
    const y = padding + ascent + index * lineHeight;
    const glyphs = textCharacters(line);
    const first = graphemeIndex;
    graphemeIndex += glyphs.length;
    const words = [...line.matchAll(/\S+/g)].map(word => ({
      value: word[0], x: x + measure(line.slice(0, word.index)), width: measure(word[0]), index: wordIndex++,
    }));
    return { line, x, y, width: widths[index], glyphs, first, words };
  });
  const layout = { text, aspect, maxLines, width, height, rasterScale, rows, graphemeCount: graphemeIndex, wordCount: wordIndex };
  textLayouts.set(original, layout);
  return layout;
}

function drawTextLayout(context, layout, animation, elapsed) {
  const { text, width, height, rasterScale, rows, graphemeCount } = layout;
  const canvas = context.canvas;
  canvas.width = Math.max(1, Math.ceil(width * rasterScale));
  canvas.height = Math.max(1, Math.ceil(height * rasterScale));
  context.scale(rasterScale, rasterScale);
  setTextPen(context, text);
  const progress = (index = 0) => animation ? clampComposition(easings[animation.ease](
    clampComposition((elapsed - index * (animation.stagger ?? 0)) / animation.duration, 0, 1)), 0, 1) : 1;
  const revealed = animation?.type === 'typewriter' ? Math.floor(progress() * graphemeCount) : graphemeCount;
  if (text.background) {
    let opacity = 1;
    if (animation?.type === 'words') {
      opacity = rows.reduce((sum, row) => sum + row.words.reduce((total, word) => total + progress(word.index), 0), 0) /
        Math.max(1, layout.wordCount);
    } else if (animation?.type === 'lines') {
      const visible = rows.filter(row => row.line.trim());
      opacity = rows.reduce((sum, row, index) => sum + (row.line.trim() ? progress(index) : 0), 0) / Math.max(1, visible.length);
    } else if (animation?.type === 'typewriter') opacity = revealed / Math.max(1, graphemeCount);
    context.globalAlpha = opacity;
    context.fillStyle = text.backgroundColor;
    context.fillRect(0, 0, width, height);
    context.globalAlpha = 1;
  }
  context.fillStyle = text.color;
  context.strokeStyle = text.strokeColor;
  context.lineWidth = text.stroke * 2;
  context.lineJoin = 'round';
  const shadow = textShadow(text), shadowRadians = shadow.shadowAngle * Math.PI / 180;
  const paint = (line, x, y, width, opacity = 1) => {
    if (!line || opacity <= 0) return;
    context.globalAlpha = opacity;
    if (text.stroke) context.strokeText(line, x, y);
    if (text.shadow) {
      context.shadowColor = text.shadowColor;
      context.shadowBlur = shadow.shadowBlur * rasterScale;
      context.shadowOffsetX = Math.cos(shadowRadians) * shadow.shadowDistance * rasterScale;
      context.shadowOffsetY = Math.sin(shadowRadians) * shadow.shadowDistance * rasterScale;
    }
    context.fillText(line, x, y);
    if (text.underline) context.fillRect(x, y + text.size * 0.09, width, Math.max(1, text.size / 16));
    if (text.strike) context.fillRect(x, y - text.size * 0.31, width, Math.max(1, text.size / 16));
    if (text.shadow) context.shadowColor = 'transparent';
  };
  rows.forEach((row, index) => {
    const { line, x, y, width, glyphs, first, words } = row;
    if (animation?.type === 'highlight') {
      paint(line, x, y, width);
      const word = words.find(word => word.index === animation.index);
      if (word) {
        context.fillStyle = animation.color;
        paint(word.value, word.x, y, word.width);
        context.fillStyle = text.color;
      }
    } else if (animation?.type === 'words') {
      for (const word of words) {
        const p = progress(word.index);
        paint(word.value, word.x, y + (1 - p) * text.size / 4, word.width, p);
      }
    } else if (animation?.type === 'lines') {
      const p = progress(index);
      paint(line, x, y + (1 - p) * text.size / 4, width, p);
    } else if (revealed < first + glyphs.length) {
      const part = glyphs.slice(0, Math.max(0, revealed - first)).join('');
      paint(part, x, y, context.measureText(part).width);
    } else paint(line, x, y, width);
  });
}

function textSurface(text, frameWidth, frameHeight, animation, elapsed = 0, maxLines = Infinity) {
  const aspect = frameWidth / frameHeight;
  const cached = textSurfaces.get(text);
  if (cached?.aspect === aspect && cached.maxLines === maxLines && cached.animation === animation && (!animation || cached.elapsed === elapsed)) return cached;
  let rendered = text;
  if (animation?.type === 'counter') {
    const p = easings[animation.ease](clampComposition(elapsed / animation.duration, 0, 1));
    const from = Number(animation.from) || 0, to = Number(animation.to) || 0;
    const value = new Intl.NumberFormat('es-ES', {
      minimumFractionDigits: animation.decimals, maximumFractionDigits: animation.decimals, useGrouping: 'always',
    }).format(from * (1 - p) + to * p);
    rendered = { ...text, value: text.value.replaceAll('{n}', value) };
  }
  const layout = textLayout(rendered, frameWidth, frameHeight, maxLines);
  const canvas = element('canvas');
  drawTextLayout(canvas.getContext('2d'), layout, animation, elapsed);
  const surface = { canvas, width: layout.width, height: layout.height, fontSize: layout.text.size, aspect, maxLines, animation, elapsed };
  textSurfaces.set(text, surface);
  return surface;
}

function textCompositionRect(width, height, surface, transform) {
  const factor = Math.min(width, height) / 1080;
  return compositionRect(width, height, { naturalWidth: surface.width * factor, naturalHeight: surface.height * factor },
    'actual', transform);
}
