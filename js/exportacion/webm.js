'use strict';

const webmIds = {
  segment: 0x18538067, seekHead: 0x114d9b74, info: 0x1549a966, tracks: 0x1654ae6b,
  cluster: 0x1f43b675, cues: 0x1c53bb6b, scale: 0x2ad7b1, duration: 0x4489,
  track: 0xae, number: 0xd7, type: 0x83, defaultDuration: 0x23e383,
  timestamp: 0xe7, simpleBlock: 0xa3, group: 0xa0, block: 0xa1,
  reference: 0xfb, blockDuration: 0x9b, crc: 0xbf,
};
const webmLevelOne = new Set([webmIds.seekHead, webmIds.info, webmIds.tracks, webmIds.cluster,
  webmIds.cues, 0x1941a469, 0x1043a770, 0x1254c367]);

function webmVint(bytes, start, id = false) {
  const first = bytes[start];
  let bit = 0x80, width = 1;
  while (bit && !(first & bit)) { bit >>= 1; width++; }
  if (!bit || start + width > bytes.length || (id && width > 4)) {
    throw new Error('El índice WebM contiene un campo inválido.');
  }
  let value = id ? first : first & (bit - 1);
  let unknown = !id && value === bit - 1;
  for (let i = 1; i < width; i++) {
    const byte = bytes[start + i];
    value = value * 256 + byte;
    unknown &&= byte === 255;
  }
  if (!unknown && !Number.isSafeInteger(value)) throw new Error('El índice WebM excede el tamaño admitido.');
  return { value, width, unknown };
}

function webmReader(blob, signal) {
  let start = -1, bytes = new Uint8Array();
  async function read(offset, length) {
    signal.throwIfAborted();
    if (offset < start || offset + length > start + bytes.length) {
      start = offset;
      bytes = new Uint8Array(await blob.slice(start, start + Math.max(65536, length)).arrayBuffer());
    }
    return bytes.subarray(offset - start, offset - start + length);
  }
  async function header(offset, limit) {
    const data = await read(offset, Math.min(12, limit - offset));
    const id = webmVint(data, 0, true);
    const size = webmVint(data, id.width);
    const content = offset + id.width + size.width;
    const end = size.unknown ? limit : content + size.value;
    if (end > limit) throw new Error('El índice WebM apunta fuera de los datos grabados.');
    return { id: id.value, start: offset, data: content, end, unknown: size.unknown };
  }
  async function uint(box) {
    const length = box.end - box.data;
    if (length < 1 || length > 8) throw new Error('El índice WebM contiene un número inválido.');
    const data = await read(box.data, length);
    return data.reduce((value, byte) => value * 256 + byte, 0);
  }
  async function children(box) {
    const result = [];
    for (let offset = box.data; offset < box.end;) {
      const child = await header(offset, box.end);
      if (child.unknown) throw new Error('El archivo WebM contiene metadatos de tamaño indeterminado.');
      result.push(child);
      offset = child.end;
    }
    return result;
  }
  return { read, header, uint, children };
}

function webmNumber(value, width = Math.max(1, Math.ceil(Math.log2(value + 1) / 8))) {
  const bytes = new Uint8Array(width);
  for (let index = width - 1; index >= 0; index--) {
    bytes[index] = value % 256;
    value = Math.floor(value / 256);
  }
  return bytes;
}

function webmHeader(id, length) {
  const width = Math.max(1, Math.ceil(Math.log2(length + 2) / 7));
  const size = webmNumber(length, width);
  size[0] |= 0x80 >> (width - 1);
  return new Uint8Array([...webmNumber(id), ...size]);
}

function webmElement(id, parts) {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const header = webmHeader(id, length);
  const result = new Uint8Array(header.length + length);
  result.set(header);
  let offset = header.length;
  for (const part of parts) { result.set(part, offset); offset += part.length; }
  return result;
}

function webmUint(id, value, width) { return webmElement(id, [webmNumber(value, width)]); }

async function webmTrackInfo(reader, tracks) {
  const result = new Map();
  for (const entry of await reader.children(tracks)) {
    if (entry.id !== webmIds.track) continue;
    const fields = await reader.children(entry);
    const number = fields.find(field => field.id === webmIds.number);
    const kind = fields.find(field => field.id === webmIds.type);
    const duration = fields.find(field => field.id === webmIds.defaultDuration);
    if (number && kind) result.set(await reader.uint(number), { kind: await reader.uint(kind),
      defaultDuration: duration ? await reader.uint(duration) : 0, last: null, step: 0, blockDuration: 0 });
  }
  return result;
}

async function webmBlock(reader, box, keyframe) {
  const data = await reader.read(box.data, Math.min(11, box.end - box.data));
  const track = webmVint(data, 0);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return { track: track.value, time: view.getInt16(track.width),
    keyframe: keyframe ?? Boolean(view.getUint8(track.width + 2) & 0x80) };
}

async function webmCluster(reader, cluster, tracks, cues) {
  let time = 0, indexedAudio = false;
  const audioOnly = ![...tracks.values()].some(track => track.kind === 1);
  for (let offset = cluster.data; offset < cluster.end;) {
    const child = await reader.header(offset, cluster.end);
    if (cluster.unknown && webmLevelOne.has(child.id)) { cluster.end = offset; break; }
    if (child.unknown) throw new Error('El archivo WebM contiene un bloque de tamaño indeterminado.');
    let block, blockDuration = 0;
    if (child.id === webmIds.timestamp) time = await reader.uint(child);
    if (child.id === webmIds.simpleBlock) block = await webmBlock(reader, child);
    if (child.id === webmIds.group) {
      const group = await reader.children(child);
      const content = group.find(field => field.id === webmIds.block);
      const duration = group.find(field => field.id === webmIds.blockDuration);
      if (content) block = await webmBlock(reader, content, !group.some(field => field.id === webmIds.reference));
      if (duration) blockDuration = await reader.uint(duration);
    }
    const track = block && tracks.get(block.track);
    if (track) {
      const timestamp = time + block.time;
      if (timestamp >= 0 && (track.kind === 1 && block.keyframe || audioOnly && track.kind === 2 && !indexedAudio)) {
        cues.push({ timestamp, track: block.track, cluster, relative: child.start - cluster.data });
        if (track.kind === 2) indexedAudio = true;
      }
      if (track.last === null || timestamp > track.last) {
        if (track.last !== null) track.step = timestamp - track.last;
        track.last = timestamp;
        track.blockDuration = blockDuration;
      }
    }
    offset = child.end;
  }
}

function webmCueIndex(cues) {
  return webmElement(webmIds.cues, cues.map(cue => webmElement(0xbb, [
    webmUint(0xb3, cue.timestamp),
    webmElement(0xb7, [webmUint(0xf7, cue.track), webmUint(0xf1, cue.cluster.position, 8),
      webmUint(0xf0, cue.relative)]),
  ])));
}

function webmSeekIndex(entries) {
  return webmElement(webmIds.seekHead, entries.map(([id, offset]) => webmElement(0x4dbb, [
    webmElement(0x53ab, [webmNumber(id)]), webmUint(0x53ac, offset, 8),
  ])));
}

async function finalizeWebm(blob, signal) {
  const reader = webmReader(blob, signal);
  let segment;
  for (let offset = 0; offset < blob.size;) {
    const box = await reader.header(offset, blob.size);
    if (box.id === webmIds.segment) { segment = box; break; }
    offset = box.end;
  }
  if (!segment) throw new Error('Faltan los metadatos del WebM generado.');
  let info, tracksBox, existingCues;
  const retained = [], cues = [];
  let tracks = new Map();
  for (let offset = segment.data; offset < segment.end;) {
    const box = await reader.header(offset, segment.end);
    if (box.id === webmIds.info) info = box;
    else if (box.id === webmIds.cues) existingCues = box;
    else if (![webmIds.seekHead, webmIds.crc].includes(box.id)) {
      if (box.id === webmIds.tracks) {
        tracksBox = box;
        tracks = await webmTrackInfo(reader, box);
      }
      if (box.id === webmIds.cluster) await webmCluster(reader, box, tracks, cues);
      retained.push(box);
    }
    offset = box.end;
  }
  if (!info || !tracksBox) throw new Error('Faltan las pistas del WebM generado.');
  const fields = await reader.children(info);
  const scaleField = fields.find(field => field.id === webmIds.scale);
  const scale = scaleField ? await reader.uint(scaleField) : 1000000;
  const durationField = fields.find(field => field.id === webmIds.duration);
  let duration = 0;
  if (durationField) {
    const length = durationField.end - durationField.data;
    const data = await reader.read(durationField.data, length);
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    duration = length === 8 ? view.getFloat64(0) : length === 4 ? view.getFloat32(0) : 0;
  }
  if (Number.isFinite(duration) && duration > 0 && existingCues && existingCues.end > existingCues.data) return blob;
  if (!Number.isFinite(duration) || duration <= 0) {
    duration = Math.max(0, ...[...tracks.values()].map(track => track.last === null ? 0 :
      track.last + (track.blockDuration || track.defaultDuration / scale || track.step || (track.kind === 1 ? 1e9 / 30 : 2e7) / scale)));
  }
  if (!Number.isFinite(duration) || duration <= 0 || !cues.length) {
    throw new Error('No se pudo calcular la duración y el índice del WebM generado.');
  }
  const durationBytes = new Uint8Array(8);
  new DataView(durationBytes.buffer).setFloat64(0, duration);
  const infoFields = [];
  for (const field of fields) {
    if (field.id === webmIds.duration || field.id === webmIds.crc) continue;
    infoFields.push(new Uint8Array(await blob.slice(field.start, field.end).arrayBuffer()));
  }
  const header = webmElement(webmIds.info, [...infoFields, webmElement(webmIds.duration, [durationBytes])]);
  cues.sort((a, b) => a.timestamp - b.timestamp);
  const indexPoints = cues.filter((cue, index) => !index || cue.timestamp !== cues[index - 1].timestamp);
  const entries = [[webmIds.info, 0], [webmIds.cues, 0], [webmIds.tracks, 0]];
  const seekSize = webmSeekIndex(entries).length;
  const cueSize = webmCueIndex(indexPoints.map(cue => ({ ...cue, cluster: { position: 0 } }))).length;
  entries[0][1] = seekSize;
  entries[1][1] = seekSize + header.length;
  let position = seekSize + header.length + cueSize;
  for (const box of retained) {
    box.position = position;
    if (box.id === webmIds.cluster && box.unknown) {
      box.header = webmHeader(box.id, box.end - box.data);
      position += box.header.length + box.end - box.data;
    } else position += box.end - box.start;
  }
  entries[2][1] = tracksBox.position;
  const media = retained.flatMap(box => box.header ? [box.header, blob.slice(box.data, box.end)] :
    [blob.slice(box.start, box.end)]);
  return new Blob([blob.slice(0, segment.start), webmHeader(webmIds.segment, position), webmSeekIndex(entries), header,
    webmCueIndex(indexPoints), ...media], { type: blob.type });
}

// El multiplexor indexa el comienzo del último bloque. Conservamos su índice y
// corregimos la duración declarada para incluir la duración del último fotograma.
async function updateWebmFrameDuration(blob, seconds, signal) {
  const reader = webmReader(blob, signal);
  let segment;
  for (let offset = 0; offset < blob.size;) {
    const box = await reader.header(offset, blob.size);
    if (box.id === webmIds.segment) { segment = box; break; }
    offset = box.end;
  }
  if (!segment) return blob;
  for (let offset = segment.data; offset < segment.end;) {
    const box = await reader.header(offset, segment.end);
    if (box.id === webmIds.cluster) return blob;
    offset = box.end;
    if (box.id !== webmIds.info) continue;
    const fields = await reader.children(box);
    const duration = fields.find(field => field.id === webmIds.duration);
    if (!duration || duration.end - duration.data !== 8) return blob;
    const scale = fields.find(field => field.id === webmIds.scale);
    const nanoseconds = scale ? await reader.uint(scale) : 1000000;
    const data = new Uint8Array(8);
    new DataView(data.buffer).setFloat64(0, seconds * 1e9 / nanoseconds);
    return new Blob([blob.slice(0, duration.data), data, blob.slice(duration.end)], { type: blob.type });
  }
  return blob;
}
