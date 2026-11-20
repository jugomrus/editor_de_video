'use strict';

const largeAudioSource = 256 * 1024 * 1024;

function requireLargeAudio(condition, message = 'El MP4 no tiene un índice de audio compatible.') {
  if (!condition) throw new Error(message);
}

async function topLevelAudioBoxes(file) {
  const boxes = [];
  for (let offset = 0; offset < file.size;) {
    requireLargeAudio(boxes.length < 4096);
    const view = new DataView(await file.slice(offset, offset + 16).arrayBuffer());
    const box = mp4BoxHeader(view, offset, file.size);
    boxes.push(box);
    offset = box.end;
  }
  return boxes;
}

function aacAudioTables(bytes, movie, view) {
  const children = box => mp4Children(bytes, box);
  const find = (parent, type) => children(parent).find(box => box.type === type);
  const audio = children(movie).filter(box => box.type === 'trak').filter(track => {
    const media = find(track, 'mdia');
    const handler = media && find(media, 'hdlr');
    return handler && handler.end - handler.data >= 12 && view.getUint32(handler.data + 8) === 0x736f756e;
  });
  requireLargeAudio(audio.length === 1, 'La extracción admite MP4 con una sola pista de audio AAC.');
  const track = audio[0];
  const info = find(find(track, 'mdia'), 'minf');
  const table = info && find(info, 'stbl');
  requireLargeAudio(table);
  const description = find(table, 'stsd');
  requireLargeAudio(description && description.end - description.data >= 16 &&
    view.getUint32(description.data + 4) === 1 && view.getUint32(description.data + 12) === 0x6d703461,
    'La extracción admite una sola descripción de audio AAC sin cifrar.');
  const offsets = find(table, 'stco') ?? find(table, 'co64');
  const sampleSizes = find(table, 'stsz');
  const chunkSamples = find(table, 'stsc');
  const header = find(movie, 'mvhd');
  requireLargeAudio(offsets && sampleSizes && chunkSamples && header);
  return { offsets, sampleSizes, chunkSamples, header, track };
}

function buildAacPayload(file, movieBytes, boxes, tables, prefixLength, maxBytes) {
  const { offsets, sampleSizes, chunkSamples } = tables;
  const view = new DataView(movieBytes.buffer);
  const width = offsets.type === 'co64' ? 8 : 4;
  requireLargeAudio(offsets.end - offsets.data >= 8 && chunkSamples.end - chunkSamples.data >= 8 &&
    sampleSizes.end - sampleSizes.data >= 12);
  const chunks = view.getUint32(offsets.data + 4);
  const mappings = view.getUint32(chunkSamples.data + 4);
  const fixedSize = view.getUint32(sampleSizes.data + 4);
  const samples = view.getUint32(sampleSizes.data + 8);
  requireLargeAudio(chunks > 0 && chunks <= 300000 && mappings > 0 && mappings <= chunks &&
    samples > 0 && samples <= 1500000 &&
    offsets.data + 8 + width * chunks <= offsets.end &&
    chunkSamples.data + 8 + 12 * mappings <= chunkSamples.end &&
    (fixedSize || sampleSizes.data + 12 + samples * 4 <= sampleSizes.end));

  const mappingsAt = index => chunkSamples.data + 8 + index * 12;
  for (let index = 0, previous = 0; index < mappings; index++) {
    const position = mappingsAt(index);
    const first = view.getUint32(position);
    requireLargeAudio(first <= chunks && (index ? first > previous : first === 1) &&
      view.getUint32(position + 4) > 0 && view.getUint32(position + 8) === 1);
    previous = first;
  }

  const media = boxes.filter(box => box.type === 'mdat');
  const ranges = [];
  let mapping = 0, sample = 0, size = 0;
  for (let chunk = 1; chunk <= chunks; chunk++) {
    if (mapping + 1 < mappings && chunk === view.getUint32(mappingsAt(mapping + 1))) mapping++;
    const count = view.getUint32(mappingsAt(mapping) + 4);
    requireLargeAudio(sample + count <= samples);
    let length = fixedSize * count;
    if (!fixedSize) {
      for (let n = sample; n < sample + count; n++) length += view.getUint32(sampleSizes.data + 12 + n * 4);
    }
    sample += count;
    const at = offsets.data + 8 + (chunk - 1) * width;
    const start = mp4Integer(view, at, width);
    const end = start + length;
    requireLargeAudio(length > 0 && media.some(box => start >= box.data && end <= box.end));
    requireLargeAudio(size + length <= maxBytes - movieBytes.length - prefixLength,
      'La propia pista de audio excede el límite de memoria local.');
    const next = prefixLength + size;
    if (width === 8) view.setBigUint64(at, BigInt(next));
    else view.setUint32(at, next);
    size += length;
    if (ranges.at(-1)?.end === start) ranges.at(-1).end = end;
    else ranges.push({ start, end });
  }
  requireLargeAudio(sample === samples);
  return { size, parts: ranges.map(({ start, end }) => file.slice(start, end)) };
}

async function extractLargeMp4Audio(file, maxBytes) {
  const boxes = await topLevelAudioBoxes(file);
  const signature = boxes.find(box => box.type === 'ftyp');
  const movie = boxes.find(box => box.type === 'moov');
  requireLargeAudio(signature && signature.end - signature.start <= 65536 &&
    movie && movie.end - movie.start <= 24 * 1024 * 1024 && !boxes.some(box => box.type === 'moof'),
    'La extracción por bloques requiere un MP4 o MOV clásico con índice de audio.');
  const bytes = new Uint8Array(await file.slice(movie.data, movie.end).arrayBuffer());
  const tables = aacAudioTables(bytes, { data: 0, end: bytes.length }, new DataView(bytes.buffer));
  const prefix = file.slice(signature.start, signature.end);
  const { size, parts } = buildAacPayload(file, bytes, boxes, tables, prefix.size + 8, maxBytes);
  const header = mp4Words([size + 8, 0x6d646174]);
  const { header: mvhd, track } = tables;
  const isolated = mp4Box('moov', bytes.subarray(mvhd.start, mvhd.end), bytes.subarray(track.start, track.end));
  return new Blob([prefix, header, ...parts, isolated], { type: 'audio/mp4' });
}

async function audioDecodeSource(asset, available) {
  const { file } = asset;
  const fits = file.size <= available;
  const probeSize = 16 * 1024 * 1024;
  if (!fits || (file.size >= probeSize && (asset.kind === 'video' || /\.(mp4|mov|m4a)$/i.test(file.name)))) {
    try {
      return await extractLargeMp4Audio(file, available);
    } catch (error) {
      if (!fits) throw new Error('«' + asset.name + '» no cabe en la memoria disponible. ' + error.message, { cause: error });
    }
  }
  return file;
}
