'use strict';

const chartAsset = Object.freeze({ id: '@grafico', name: 'Gráfico', kind: 'chart', duration: maxAssetLength });
const chartTypes = { bar: 'Barras verticales', hbar: 'Barras horizontales', line: 'Línea', pie: 'Sectores' };
const defaultChart = {
  type: 'bar', data: [{ label: 'A', value: 30 }, { label: 'B', value: 60 }, { label: 'C', value: 45 }],
  style: { colors: ['#52c7ed', '#a99aed', '#47d1a3', '#facc70'], family: defaultText.family, values: true, grid: true },
  growDuration: 1.2,
};
const chartSurfaces = new WeakMap();
const chartNumber = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 2, useGrouping: 'always' });

function validClipChart(chart, fonts) {
  return Boolean(chart && Object.hasOwn(chartTypes, chart.type) && Array.isArray(chart.data) &&
    chart.data.length > 0 && chart.data.length <= 12 && chart.data.every(item => item && typeof item.label === 'string' &&
      item.label.trim() && item.label.length <= 60 && (isTemplateMarker(item.value) ||
        (Number.isFinite(item.value) && Math.abs(item.value) <= 1e15 && (chart.type !== 'pie' || item.value >= 0)))) &&
    Number.isFinite(chart.growDuration) && chart.growDuration >= 0 && chart.growDuration <= 10 &&
    chart.style && Array.isArray(chart.style.colors) && chart.style.colors.length >= 1 && chart.style.colors.length <= 6 &&
    chart.style.colors.every(validColor) && ['values', 'grid'].every(key => typeof chart.style[key] === 'boolean') &&
    validClipText({ ...defaultText, family: chart.style.family }, fonts));
}

function chartSurface(chart, frameWidth, frameHeight, elapsed) {
  const aspect = frameWidth / frameHeight;
  const progress = chart.growDuration ? clampComposition(elapsed / chart.growDuration, 0, 1) : 1;
  const cached = chartSurfaces.get(chart);
  if (cached?.aspect === aspect && cached.progress === progress) return cached;
  const width = Math.round(1080 * Math.max(1, aspect) * 0.88);
  const height = Math.round(1080 * Math.max(1, 1 / aspect) * 0.68);
  const canvas = element('canvas');
  const scale = Math.min(1, 2048 / Math.max(width, height));
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  const unit = Math.min(width, height);
  const size = Math.max(12, Math.min(unit * 0.045, height / (chart.data.length + 2) * 0.55));
  ctx.font = '600 ' + size + 'px ' + textFontCss(chart.style.family);
  ctx.textBaseline = 'middle';
  const data = chart.data.map(item => ({ ...item, value: isTemplateMarker(item.value) ? 0 : item.value }));
  if (chart.type === 'pie') drawChartPie(ctx, chart, data, width, height, progress, size);
  else drawChartAxes(ctx, chart, data, width, height, progress, size);
  const surface = { canvas, width, height, aspect, progress };
  chartSurfaces.set(chart, surface);
  return surface;
}

function drawChartAxes(ctx, chart, data, width, height, progress, size) {
  const horizontal = chart.type === 'hbar';
  const left = horizontal ? width * 0.26 : width * 0.09, right = width * (horizontal ? 0.87 : 0.95);
  const top = height * 0.09, bottom = height * 0.88;
  const min = Math.min(0, ...data.map(point => point.value));
  const max = Math.max(0, ...data.map(point => point.value));
  const range = max - min || 1;
  const axis = value => (value - min) / range;
  const x = value => left + axis(value) * (right - left);
  const y = value => bottom - axis(value) * (bottom - top);
  ctx.lineWidth = 2;
  if (chart.style.grid) {
    ctx.strokeStyle = '#ffffff40';
    for (let index = 0; index <= 5; index++) {
      const value = min + (max - min) * index / 5;
      ctx.beginPath();
      if (horizontal) { ctx.moveTo(x(value), top); ctx.lineTo(x(value), bottom); }
      else { ctx.moveTo(left, y(value)); ctx.lineTo(right, y(value)); }
      ctx.stroke();
    }
  }
  const span = horizontal ? bottom - top : right - left;
  const step = span / data.length;
  const points = [];
  data.forEach(({ label, value }, index) => {
    const center = (horizontal ? top : left) + step * (index + 0.5);
    const animation = chart.type === 'line' ? easings.easeOut(progress) :
      easings.easeOut(clampComposition((progress - index * 0.035) / (1 - (data.length - 1) * 0.035), 0, 1));
    const amount = value * animation;
    const color = chart.style.colors[index % chart.style.colors.length];
    ctx.fillStyle = color;
    if (horizontal) ctx.fillRect(x(0), center - step * 0.31, x(amount) - x(0), step * 0.62);
    else if (chart.type === 'bar') ctx.fillRect(center - step * 0.31, y(0), step * 0.62, y(amount) - y(0));
    else points.push([center, y(value)]);
    ctx.fillStyle = '#fff';
    ctx.textAlign = horizontal ? 'right' : 'center';
    ctx.fillText(label, horizontal ? left - size * 0.32 : center, horizontal ? center : bottom + size, horizontal ? left - size : step * 0.95);
    if (chart.style.values) {
      ctx.textAlign = horizontal ? (amount < 0 ? 'right' : 'left') : 'center';
      ctx.fillText(chartNumber.format(amount), horizontal ? x(amount) + size * (amount < 0 ? -0.25 : 0.25) : center,
        horizontal ? center : y(amount) + size * (amount < 0 ? 0.72 : -0.72), horizontal ? width * 0.105 : step * 0.95);
    }
  });
  if (points.length && progress > 0) {
    ctx.strokeStyle = chart.style.colors[0];
    ctx.fillStyle = ctx.strokeStyle;
    ctx.lineWidth = Math.max(2, size * 0.17);
    ctx.beginPath();
    points.forEach(([px, py], index) => index ? ctx.lineTo(px, py) : ctx.moveTo(px, py));
    const length = points.slice(1).reduce((sum, [px, py], index) => sum + Math.hypot(px - points[index][0], py - points[index][1]), 0);
    if (length) {
      ctx.setLineDash([length, length]);
      ctx.lineDashOffset = length * (1 - easings.easeOut(progress));
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.arc(...points[0], size / 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function drawChartPie(ctx, chart, data, width, height, progress, size) {
  const radius = Math.min(width * 0.24, height * 0.42);
  const x = width * 0.31, y = height / 2;
  const sum = data.reduce((total, item) => total + Math.max(0, item.value), 0);
  let start = -Math.PI / 2;
  ctx.textAlign = 'left';
  data.forEach(({ label, value }, index) => {
    const angle = sum ? Math.max(0, value) / sum * Math.PI * 2 : 0;
    const end = Math.min(start + angle, -Math.PI / 2 + Math.PI * 2 * easings.easeOut(progress));
    ctx.fillStyle = chart.style.colors[index % chart.style.colors.length];
    if (end > start) {
      ctx.beginPath(); ctx.moveTo(x, y); ctx.arc(x, y, radius, start, end); ctx.fill();
    }
    start += angle;
    const row = y + (index - (data.length - 1) / 2) * size * 1.6;
    ctx.fillRect(width * 0.61, row - size / 3, size * 0.7, size * 0.7);
    ctx.fillStyle = '#fff';
    ctx.fillText(label + (chart.style.values ? ' · ' + chartNumber.format(value * progress) : ''), width * 0.61 + size, row,
      width * 0.37 - size);
  });
}

const chartDialog = $('chartDialog'), chartForm = $('chartForm');
const chartInput = name => chartForm.elements.namedItem(name);
let editingChart, chartSampleFrame;
const chartRows = rowEditor($('chartRows'), [
  { label: 'Etiqueta', maxLength: 60 }, { label: 'Valor', maxLength: 80 },
], { label: 'Datos del gráfico', max: 12, addLabel: 'Añadir fila', removeLabel: 'Quitar fila',
  newRow: () => ['', ''], changed: refreshChartSample });
const chartColors = colorEditor($('chartColors'), 'Colores', '#52c7ed', refreshChartSample);
chartColors.limits(1, 6);
const chartFileName = filePicker($('chartCsv'));
chartInput('type').append(...Object.entries(chartTypes).map(([id, label]) => new Option(label, id)));

function openChartEditor(clip = null) {
  if (busy) return;
  pause();
  syncPreview();
  editingChart = clip;
  const chart = clip?.chart ?? defaultChart;
  const values = { type: chart.type, growDuration: chart.growDuration, family: chart.style.family,
    values: chart.style.values, grid: chart.style.grid };
  chartRows.set(chart.data.map(({ label, value }) => [label, value]));
  chartColors.set(chart.style.colors);
  $('chartCsv').value = '';
  chartFileName();
  for (const [name, value] of Object.entries(values)) {
    const input = chartInput(name);
    if (input.type === 'checkbox') input.checked = value;
    else input.value = value;
  }
  const fonts = $('chartFonts');
  fonts.replaceChildren(...[...new Set([defaultText.family, ...bundledTextFonts.keys(), ...projectTextFonts.keys()])].map(name => new Option(name, name)));
  $('chartStatus').textContent = '';
  chartDialog.showModal();
  refreshChartSample();
}

function chartDataFromRows(rows) {
  return rows.map(([label, cell]) => {
    const raw = String(cell ?? '').trim();
    return { label: String(label ?? '').trim(), value: isTemplateMarker(raw) ? raw : raw ? Number(raw.replace(',', '.')) : NaN };
  });
}

function formChart() {
  return { type: chartInput('type').value, growDuration: chartInput('growDuration').valueAsNumber,
    data: chartDataFromRows(chartRows.read()), style: { colors: chartColors.read(),
      family: chartInput('family').value.trim(), values: chartInput('values').checked, grid: chartInput('grid').checked } };
}

function drawChartSample(chart, elapsed) {
  const sample = $('chartSample');
  const { width, height } = compositionSize;
  sample.width = Math.round(420 * Math.min(1, width / height));
  sample.height = Math.round(420 * Math.min(1, height / width));
  if (validClipChart(chart, projectTextFonts)) drawGeneratedSample(sample, chartSurface(chart, width, height, elapsed));
}

function refreshChartSample() {
  cancelAnimationFrame(chartSampleFrame);
  const chart = formChart();
  $('chartGrid').hidden = chart.type === 'pie';
  $('playChartSample').disabled = !validClipChart(chart, projectTextFonts) || !chart.growDuration;
  drawChartSample(chart, chart.growDuration);
  const family = bundledTextFamily(chart.style.family);
  if (bundledTextFonts.has(family) && !loadedBundledTextFonts.has(family)) {
    loadBundledTextFont(family).then(() => {
      if (chartDialog.open && chartInput('family').value.trim() === chart.style.family && !chartSampleFrame) {
        drawChartSample(formChart(), chartInput('growDuration').valueAsNumber);
      }
    }).catch(() => {});
  }
  chartSampleFrame = undefined;
}

chartForm.oninput = refreshChartSample;
$('playChartSample').onclick = () => {
  cancelAnimationFrame(chartSampleFrame);
  const chart = formChart(), start = performance.now();
  function draw(now) {
    const elapsed = (now - start) / 1000;
    drawChartSample(chart, elapsed);
    chartSampleFrame = elapsed < chart.growDuration ? requestAnimationFrame(draw) : undefined;
  }
  chartSampleFrame = requestAnimationFrame(draw);
};
chartDialog.addEventListener('close', () => cancelAnimationFrame(chartSampleFrame));

chartForm.onsubmit = async event => {
  event.preventDefault();
  const chart = formChart();
  const apply = $('applyChart');
  if (apply.disabled) return;
  apply.disabled = true;
  try {
    if (!validClipChart(chart, projectTextFonts)) throw new Error('Revisa las dos columnas, los colores y la duración. Admite hasta 12 filas.');
    await loadBundledTextFont(chart.style.family);
    if (!chartDialog.open) return;
    if (editingChart) {
      recordEdit();
      editingChart.chart = chart;
      render();
    } else if (!(await addGeneratedClip(chartAsset, 'chart', chart))) return;
    chartDialog.close();
  } catch (error) { $('chartStatus').textContent = error.message; }
  finally { apply.disabled = false; }
};
$('addChart').onclick = () => openChartEditor();
$('cancelChart').onclick = () => chartDialog.close();
$('chartCsv').onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const rows = parseCsv(await file.text());
    if (/^(etiqueta|label|categoría|nombre)$/i.test(rows[0]?.[0] ?? '')) rows.shift();
    if (!chartDialog.open || event.target.files[0] !== file) return;
    chartRows.set(rows.map(([label, value]) => [label ?? '', value ?? '']));
    $('chartStatus').textContent = '';
    refreshChartSample();
  } catch (error) { if (chartDialog.open && event.target.files[0] === file) $('chartStatus').textContent = error.message; }
};
