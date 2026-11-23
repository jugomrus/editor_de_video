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
  return { offsets, sampleSizes, chunkSamples, header, track, description };
}

function buildAacPayload(file, movieBytes, boxes, tables, prefixLength, maxBytes, window) {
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
  const ranges = [], selectedOffsets = [], selectedChunks = [], selectedSizes = [];
  let mapping = 0, sample = 0, size = 0;
  for (let chunk = 1; chunk <= chunks; chunk++) {
    if (mapping + 1 < mappings && chunk === view.getUint32(mappingsAt(mapping + 1))) mapping++;
    const count = view.getUint32(mappingsAt(mapping) + 4);
    requireLargeAudio(sample + count <= samples);
    const first = window ? Math.max(sample, window.first) : sample;
    const last = window ? Math.min(sample + count, window.last) : sample + count;
    const entry = index => fixedSize || view.getUint32(sampleSizes.data + 12 + index * 4);
    const at = offsets.data + 8 + (chunk - 1) * width;
    let start = mp4Integer(view, at, width);
    if (last <= first) { sample += count; continue; }
    if (fixedSize) start += (first - sample) * fixedSize;
    else for (let n = sample; n < first; n++) start += entry(n);
    let length = 0;
    for (let n = first; n < last; n++) {
      const bytes = entry(n);
      length += bytes;
      if (window) selectedSizes.push(bytes);
    }
    sample += count;
    const end = start + length;
    requireLargeAudio(length > 0 && media.some(box => start >= box.data && end <= box.end));
    requireLargeAudio(size + length <= maxBytes - movieBytes.length - prefixLength,
      'La propia pista de audio excede el límite de memoria local.');
    const next = prefixLength + size;
    if (window) {
      selectedOffsets.push(...mp4Wide(next));
      if (selectedChunks.at(-2) !== last - first) selectedChunks.push(selectedOffsets.length / 2, last - first, 1);
    } else if (width === 8) view.setBigUint64(at, BigInt(next));
    else view.setUint32(at, next);
    size += length;
    if (ranges.at(-1)?.end === start) ranges.at(-1).end = end;
    else ranges.push({ start, end });
  }
  requireLargeAudio(sample === samples);
  return { size, parts: ranges.map(({ start, end }) => file.slice(start, end)), selectedOffsets, selectedChunks, selectedSizes };
}

async function readIndexedMp4Audio(file) {
  const boxes = await topLevelAudioBoxes(file);
  const signature = boxes.find(box => box.type === 'ftyp');
  const movie = boxes.find(box => box.type === 'moov');
  requireLargeAudio(signature && signature.end - signature.start <= 65536 &&
    movie && movie.end - movie.start <= 24 * 1024 * 1024 && !boxes.some(box => box.type === 'moof'),
    'La extracción por bloques requiere un MP4 o MOV clásico con índice de audio.');
  const bytes = new Uint8Array(await file.slice(movie.data, movie.end).arrayBuffer());
  const tables = aacAudioTables(bytes, { data: 0, end: bytes.length }, new DataView(bytes.buffer));
  const prefix = file.slice(signature.start, signature.end);
  return { file, bytes, boxes, tables, prefix };
}

function makeAacFile(index, maxBytes, window) {
  const { file, bytes, boxes, tables, prefix } = index;
  const payload = buildAacPayload(file, bytes, boxes, tables, prefix.size + 8, maxBytes, window);
  const { size, parts } = payload;
  const header = mp4Words([size + 8, 0x6d646174]);
  const { header: mvhd, track } = tables;
  const movie = window ? makeAacWindowMovie(index, window, payload)
    : mp4Box('moov', bytes.subarray(mvhd.start, mvhd.end), bytes.subarray(track.start, track.end));
  requireLargeAudio(prefix.size + header.length + size + movie.length <= maxBytes,
    'La propia pista de audio excede el límite de memoria local.');
  return new Blob([prefix, header, ...parts, movie], { type: 'audio/mp4' });
}

async function extractLargeMp4Audio(file, maxBytes) {
  return makeAacFile(await readIndexedMp4Audio(file), maxBytes);
}

async function hasMp4AudioSignature(file) {
  const head = await file.slice(0, 8).arrayBuffer();
  return head.byteLength === 8 && new DataView(head).getUint32(4) === 0x66747970;
}

async function audioDecodeSource(asset, available) {
  const { file } = asset;
  const fits = file.size <= available;
  const probeSize = 16 * 1024 * 1024;
  if (!fits || (file.size >= probeSize && (asset.kind === 'video' || /\.(mp4|mov|m4a)$/i.test(file.name)))) {
    try {
      if (await hasMp4AudioSignature(file)) return await extractLargeMp4Audio(file, available);
    } catch (error) {
      if (!fits) throw new Error('«' + asset.name + '» no cabe en la memoria disponible. ' + error.message, { cause: error });
    }
  }
  requireLargeAudio(fits, '«' + asset.name + '» no cabe en la memoria disponible.');
  return file;
}

function readAacWindowTiming(index) {
  const { bytes, tables } = index;
  const view = new DataView(bytes.buffer);
  const track = mp4Track(bytes, tables.track, view);
  const movieTime = mp4Timing(view, tables.header);
  const mediaScale = track.timing.scale;
  requireLargeAudio(mediaScale > 0 && movieTime.scale > 0);
  const stbl = mp4Children(bytes, track.stbl);
  const timing = stbl.find(box => box.type === 'stts');
  requireLargeAudio(timing && timing.end - timing.data >= 8 && !stbl.some(box => box.type === 'ctts'));
  const entries = view.getUint32(timing.data + 4);
  requireLargeAudio(entries > 0 && entries <= 1500000 && 8 + entries * 8 <= timing.end - timing.data);
  let start = 0, first = 0;
  const runs = [];
  for (let i = 0; i < entries; i++) {
    const count = view.getUint32(timing.data + 8 + i * 8);
    const step = view.getUint32(timing.data + 12 + i * 8);
    const end = start + count * step;
    requireLargeAudio(count > 0 && step > 0 && Number.isSafeInteger(end) && first + count <= 1500000);
    runs.push({ start, end, first, count, step });
    start = end;
    first += count;
  }
  requireLargeAudio(first === view.getUint32(tables.sampleSizes.data + 8));
  const edit = mp4Children(bytes, track.trak).find(box => box.type === 'edts');
  let origin = 0, end = start;
  if (edit) {
    const list = mp4Children(bytes, edit).find(box => box.type === 'elst');
    requireLargeAudio(list && list.end - list.data >= 20);
    const wide = view.getUint8(list.data) === 1, width = wide ? 8 : 4;
    const entry = list.data + 8;
    requireLargeAudio(entry + 2 * width + 4 <= list.end && view.getUint32(list.data + 4) === 1 &&
      view.getUint32(entry + 2 * width) === 0x00010000, 'El MP4 usa una lista de edición de audio no compatible con recortes.');
    const duration = mp4Integer(view, entry, width);
    origin = wide ? Number(view.getBigInt64(entry + width)) : view.getInt32(entry + width);
    requireLargeAudio(Number.isSafeInteger(origin) && origin >= 0 && origin < start && duration > 0);
    end = Math.min(start, origin + Math.round(duration * mediaScale / movieTime.scale));
  }
  return { track, movieTime, mediaScale, origin, end, runs };
}

function selectAacWindow(timing, from, to) {
  const { mediaScale, origin, end, runs } = timing;
  const margin = 0.12;
  const actualEnd = Math.min(end, origin + Math.round(to * mediaScale));
  if (origin + Math.floor(from * mediaScale) >= actualEnd) return null;
  const left = Math.max(0, origin + Math.floor((from - margin) * mediaScale));
  const right = Math.min(end, origin + Math.ceil((to + margin) * mediaScale));
  const counts = [];
  let first, last, start, duration = 0;
  for (const run of runs) {
    if (run.end <= left) continue;
    if (run.start >= right) break;
    const low = Math.max(0, Math.floor((left - run.start) / run.step));
    const high = Math.min(run.count, Math.ceil((right - run.start) / run.step));
    first ??= run.first + low;
    start ??= run.start + low * run.step;
    last = run.first + high;
    duration += (high - low) * run.step;
    counts.push(high - low, run.step);
  }
  requireLargeAudio(first !== undefined && duration > 0);
  return { ...timing, first, last, counts, duration, origin: (start - origin) / mediaScale,
    audibleEnd: actualEnd / mediaScale - timing.origin / mediaScale };
}

function makeAacWindowMovie(index, window, payload) {
  const { bytes, tables } = index;
  const { track, movieTime, mediaScale, duration, counts } = window;
  const { selectedOffsets, selectedChunks, selectedSizes } = payload;
  const copy = box => bytes.subarray(box.start, box.end);
  const time = Math.ceil(duration * movieTime.scale / mediaScale);
  const replace = (type, box, replaceWith, omitted = []) => mp4Box(type, ...mp4Children(bytes, box)
    .filter(child => !omitted.includes(child.type))
    .map(child => replaceWith[child.type] ?? copy(child)));
  const table = mp4Box('stbl', copy(tables.description),
    mp4Box('stts', mp4Words([0, counts.length / 2, ...counts])),
    mp4Box('stsc', mp4Words([0, selectedChunks.length / 3, ...selectedChunks])),
    mp4Box('stsz', mp4Words([0, 0, selectedSizes.length, ...selectedSizes])),
    mp4Box('co64', mp4Words([0, selectedOffsets.length / 2, ...selectedOffsets])));
  const info = replace('minf', track.minf, { stbl: table });
  const media = replace('mdia', track.mdia, {
    mdhd: mp4SetDuration(bytes, track.mdhd, track.timing, duration), minf: info,
  });
  const selectedTrack = replace('trak', track.trak, {
    tkhd: mp4SetDuration(bytes, track.tkhd, track.trackDuration, time), mdia: media,
  }, ['edts']);
  return mp4Box('moov', mp4SetDuration(bytes, tables.header, movieTime, time), selectedTrack);
}
