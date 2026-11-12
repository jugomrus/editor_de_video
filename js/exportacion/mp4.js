'use strict';

function mp4Integer(view, offset, width) {
  const number = width === 8 ? Number(view.getBigUint64(offset)) : view.getUint32(offset);
  if (!Number.isSafeInteger(number)) throw new Error('El índice del MP4 excede el tamaño admitido.');
  return number;
}

function mp4BoxHeader(view, start, limit) {
  const size32 = view.getUint32(0);
  const type = String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + 4, 4));
  const header = size32 === 1 ? 16 : 8;
  const size = size32 === 0 ? limit - start : mp4Integer(view, size32 === 1 ? 8 : 0, size32 === 1 ? 8 : 4);
  if (size < header || start + size > limit) throw new Error('La estructura del MP4 generado no es válida.');
  return { type, start, data: start + header, end: start + size };
}

function mp4Children(bytes, parent) {
  const boxes = [];
  for (let offset = parent.data; offset < parent.end;) {
    const box = mp4BoxHeader(new DataView(bytes.buffer, bytes.byteOffset + offset, parent.end - offset), offset, parent.end);
    boxes.push(box);
    offset = box.end;
  }
  return boxes;
}

function mp4Box(type, ...parts) {
  const size = parts.reduce((sum, part) => sum + part.byteLength, 8);
  const bytes = new Uint8Array(size);
  new DataView(bytes.buffer).setUint32(0, size);
  bytes.set([...type].map(char => char.charCodeAt(0)), 4);
  let offset = 8;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return bytes;
}

function mp4Words(words) {
  const bytes = new Uint8Array(words.length * 4);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < words.length; index++) view.setUint32(index * 4, words[index]);
  return bytes;
}

function mp4Wide(number) { return [Math.floor(number / 2 ** 32), number % 2 ** 32]; }

function mp4Timing(view, box) {
  const wide = view.getUint8(box.data) === 1;
  const offset = box.data + (wide ? 20 : 12);
  return { scale: view.getUint32(offset), offset: offset + 4, width: wide ? 8 : 4 };
}

function mp4SetDuration(bytes, box, field, duration) {
  if (field.width === 8) new DataView(bytes.buffer).setBigUint64(field.offset, BigInt(duration));
  else if (duration <= 0xffffffff) new DataView(bytes.buffer).setUint32(field.offset, duration);
  else throw new Error('La duración supera el límite del formato MP4 generado.');
  return bytes.subarray(box.start, box.end);
}

function mp4Track(bytes, trak, view) {
  const children = mp4Children(bytes, trak);
  const tkhd = children.find(box => box.type === 'tkhd');
  const mdia = children.find(box => box.type === 'mdia');
  const mdiaChildren = mp4Children(bytes, mdia);
  const mdhd = mdiaChildren.find(box => box.type === 'mdhd');
  const minf = mdiaChildren.find(box => box.type === 'minf');
  const stbl = mp4Children(bytes, minf).find(box => box.type === 'stbl');
  const wide = view.getUint8(tkhd.data) === 1;
  const id = view.getUint32(tkhd.data + (wide ? 20 : 12));
  return { id, trak, tkhd, mdia, mdhd, minf, stbl, timing: mp4Timing(view, mdhd),
    trackDuration: { offset: tkhd.data + (wide ? 28 : 20), width: wide ? 8 : 4 },
    runs: [], samples: [], duration: 0, firstDecode: null };
}

function mp4Fragment(bytes, sourceStart, tracks, defaults, runs) {
  const view = new DataView(bytes.buffer);
  let previousDataEnd = sourceStart;
  for (const traf of mp4Children(bytes, { data: 0, end: bytes.length }).filter(box => box.type === 'traf')) {
    const boxes = mp4Children(bytes, traf);
    const header = boxes.find(box => box.type === 'tfhd');
    const flags = view.getUint32(header.data) & 0xffffff;
    const id = view.getUint32(header.data + 4);
    const track = tracks.get(id);
    const fallback = defaults.get(id);
    if (!track || !fallback) throw new Error('El fragmento MP4 contiene una pista desconocida.');
    let pos = header.data + 8;
    const base = flags & 1 ? mp4Integer(view, pos, 8) : flags & 0x020000 ? sourceStart : previousDataEnd;
    if (flags & 1) pos += 8;
    const description = flags & 2 ? view.getUint32(pos) : fallback.description;
    if (flags & 2) pos += 4;
    const duration = flags & 8 ? view.getUint32(pos) : fallback.duration;
    if (flags & 8) pos += 4;
    const size = flags & 16 ? view.getUint32(pos) : fallback.size;
    if (flags & 16) pos += 4;
    const sampleFlags = flags & 32 ? view.getUint32(pos) : fallback.flags;
    const tfdt = boxes.find(box => box.type === 'tfdt');
    if (tfdt) {
      const decode = mp4Integer(view, tfdt.data + 4, view.getUint8(tfdt.data) === 1 ? 8 : 4);
      if (track.firstDecode === null) track.firstDecode = decode;
      else {
        const gap = decode - track.firstDecode - track.duration;
        const last = track.samples.at(-1);
        if (gap && last && last.duration + gap > 0) {
          last.duration += gap;
          track.duration += gap;
        }
      }
    }
    track.firstDecode ??= 0;
    let next = base;
    for (const trun of boxes.filter(box => box.type === 'trun')) {
      const fields = view.getUint32(trun.data);
      const count = view.getUint32(trun.data + 4);
      pos = trun.data + 8;
      if (fields & 1) { next = base + view.getInt32(pos); pos += 4; }
      const firstFlags = fields & 4 ? view.getUint32(pos) : null;
      if (fields & 4) pos += 4;
      const start = next;
      for (let i = 0; i < count; i++) {
        const sampleDuration = fields & 0x100 ? view.getUint32(pos) : duration;
        if (fields & 0x100) pos += 4;
        const sampleSize = fields & 0x200 ? view.getUint32(pos) : size;
        if (fields & 0x200) pos += 4;
        const attrs = fields & 0x400 ? view.getUint32(pos) : (i === 0 ? firstFlags : null) ?? sampleFlags;
        if (fields & 0x400) pos += 4;
        const composition = fields & 0x800 ? (fields >>> 24 ? view.getInt32(pos) : view.getUint32(pos)) : 0;
        if (fields & 0x800) pos += 4;
        if (pos > trun.end || !sampleSize) throw new Error('El fragmento MP4 contiene una muestra inválida.');
        track.samples.push({ duration: sampleDuration, size: sampleSize, sync: !(attrs & 0x10000), composition });
        track.duration += sampleDuration;
        next += sampleSize;
      }
      if (count) {
        const run = { start, end: next, count, description, offset: 0 };
        track.runs.push(run);
        runs.push(run);
      }
    }
    previousDataEnd = next;
  }
}

function mp4TimeTable(type, samples, key, version = 0) {
  const rows = [];
  for (const sample of samples) {
    const value = sample[key];
    if (rows.length && rows.at(-1) === value) rows[rows.length - 2]++;
    else rows.push(1, value);
  }
  return mp4Box(type, mp4Words([version << 24, rows.length / 2, ...rows]));
}

function mp4SampleTables(track) {
  const { samples, runs } = track;
  const chunks = [];
  const offsets = [];
  for (const [index, run] of runs.entries()) {
    if (run.count !== runs[index - 1]?.count || run.description !== runs[index - 1]?.description) {
      chunks.push(index + 1, run.count, run.description);
    }
    offsets.push(...mp4Wide(run.offset));
  }
  const tables = [
    mp4TimeTable('stts', samples, 'duration'),
    mp4Box('stsc', mp4Words([0, chunks.length / 3, ...chunks])),
    mp4Box('stsz', mp4Words([0, 0, samples.length, ...samples.map(sample => sample.size)])),
    mp4Box('co64', mp4Words([0, runs.length, ...offsets])),
  ];
  if (samples.some(sample => sample.composition)) {
    tables.push(mp4TimeTable('ctts', samples, 'composition', Number(samples.some(sample => sample.composition < 0))));
  }
  if (samples.some(sample => !sample.sync)) {
    const sync = [];
    for (const [index, sample] of samples.entries()) if (sample.sync) sync.push(index + 1);
    tables.push(mp4Box('stss', mp4Words([0, sync.length, ...sync])));
  }
  return tables;
}

function mp4Movie(bytes, movie, tracks, movieHeader, movieTiming) {
  let duration = 0;
  const replacements = new Map();
  for (const track of tracks.values()) {
    if (!track.samples.length) continue;
    const { trak, tkhd, mdia, mdhd, minf, stbl, timing } = track;
    const scale = movieTiming.scale / timing.scale;
    const delay = Math.round(track.firstDecode * scale);
    const content = Math.ceil(track.duration * scale);
    duration = Math.max(duration, delay + content);
    const edits = delay ? mp4Box('edts', mp4Box('elst',
      mp4Words([0x01000000, 2, ...mp4Wide(delay), 0xffffffff, 0xffffffff, 0x10000,
        ...mp4Wide(content), 0, 0, 0x10000]))) : null;
    const original = box => bytes.subarray(box.start, box.end);
    const replace = (parent, child, replacement) => mp4Children(bytes, parent)
      .map(box => box.start === child.start ? replacement : original(box));
    const descriptions = mp4Children(bytes, stbl).find(box => box.type === 'stsd');
    const table = mp4Box('stbl', original(descriptions), ...mp4SampleTables(track));
    mp4SetDuration(bytes, mdhd, timing, track.duration);
    const media = mp4Box('mdia', ...replace(mdia, minf, mp4Box('minf', ...replace(minf, stbl, table))));
    mp4SetDuration(bytes, tkhd, track.trackDuration, delay + content);
    const children = mp4Children(bytes, trak).filter(box => box.type !== 'edts')
      .map(box => box.type === 'mdia' ? media : original(box));
    if (edits) children.splice(1, 0, edits);
    replacements.set(trak.start, mp4Box('trak', ...children));
  }
  mp4SetDuration(bytes, movieHeader, movieTiming, duration);
  return mp4Box('moov', ...mp4Children(bytes, movie).flatMap(box => {
    if (box.type === 'mvex') return [];
    if (box.type === 'trak') return replacements.has(box.start) ? [replacements.get(box.start)] : [];
    return [bytes.subarray(box.start, box.end)];
  }));
}

async function finalizeMp4(blob, signal) {
  let ftyp, bytes, movie;
  const fragments = [];
  const payloads = [];
  for (let start = 0; start < blob.size;) {
    signal.throwIfAborted();
    const header = await blob.slice(start, start + 16).arrayBuffer();
    const box = mp4BoxHeader(new DataView(header), start, blob.size);
    if (box.type === 'ftyp') ftyp = blob.slice(start, box.end);
    if (box.type === 'moov') {
      bytes = new Uint8Array(await blob.slice(box.data, box.end).arrayBuffer());
      movie = { data: 0, end: bytes.length };
    }
    if (box.type === 'moof') fragments.push(box);
    if (box.type === 'mdat') payloads.push(box);
    start = box.end;
  }
  if (!fragments.length) return blob;
  if (!ftyp || !movie) throw new Error('Faltan los metadatos del MP4 generado.');
  const view = new DataView(bytes.buffer);
  const children = mp4Children(bytes, movie);
  const movieHeader = children.find(box => box.type === 'mvhd');
  const timing = mp4Timing(view, movieHeader);
  const tracks = new Map(children.filter(box => box.type === 'trak')
    .map(box => { const track = mp4Track(bytes, box, view); return [track.id, track]; }));
  const defaults = new Map(mp4Children(bytes, children.find(box => box.type === 'mvex'))
    .filter(box => box.type === 'trex').map(box => {
      const at = box.data;
      return [view.getUint32(at + 4), { description: view.getUint32(at + 8), duration: view.getUint32(at + 12),
        size: view.getUint32(at + 16), flags: view.getUint32(at + 20) }];
    }));
  const runs = [];
  for (const fragment of fragments) {
    signal.throwIfAborted();
    const data = new Uint8Array(await blob.slice(fragment.data, fragment.end).arrayBuffer());
    mp4Fragment(data, fragment.start, tracks, defaults, runs);
  }
  if (!runs.length) throw new Error('El MP4 generado no contiene muestras.');
  const placeholder = mp4Movie(bytes, movie, tracks, movieHeader, timing);
  const mediaSize = runs.reduce((total, run) => total + run.end - run.start, 16);
  const mediaHeader = new Uint8Array([0, 0, 0, 1, 109, 100, 97, 116, ...mp4Words(mp4Wide(mediaSize))]);
  let offset = ftyp.size + placeholder.length + mediaHeader.length;
  let payloadIndex = 0;
  runs.sort((a, b) => a.start - b.start);
  for (const run of runs) {
    while (payloads[payloadIndex]?.end <= run.start) payloadIndex++;
    const payload = payloads[payloadIndex];
    if (!payload || run.start < payload.data || run.end > payload.end) {
      throw new Error('El índice del MP4 apunta fuera de los datos grabados.');
    }
    run.offset = offset;
    offset += run.end - run.start;
  }
  const indexed = mp4Movie(bytes, movie, tracks, movieHeader, timing);
  return new Blob([ftyp, indexed, mediaHeader, ...runs.map(run => blob.slice(run.start, run.end))], { type: blob.type });
}
