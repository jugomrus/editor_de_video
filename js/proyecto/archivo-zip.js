'use strict';

const zipCrcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  return value;
});
async function zipChecksum(blob, signal) {
  let crc = 0xffffffff;
  const reader = blob.stream().getReader();
  try {
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) return (crc ^ 0xffffffff) >>> 0;
      for (const byte of value) crc = (crc >>> 8) ^ zipCrcTable[(crc ^ byte) & 255];
    }
  } finally { await reader.cancel(); }
}

async function storeZip(files, signal) {
  if (files.length > 65535) throw new Error('El ZIP admite hasta 65.535 archivos.');
  const utf8 = new TextEncoder(), parts = [], directory = [];
  let offset = 0, directorySize = 0;
  const header = (length, signature) => {
    const bytes = new Uint8Array(length);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, signature, true);
    return { bytes, view };
  };
  for (const { name, blob } of files) {
    const label = utf8.encode(name);
    if (offset + blob.size + 30 + label.length > 0xffffffff) throw new Error('El ZIP supera 4 GB. Guarda los vídeos en una carpeta.');
    const crc = await zipChecksum(blob, signal);
    const local = header(30, 0x04034b50), central = header(46, 0x02014b50);
    local.view.setUint16(4, 20, true);
    local.view.setUint16(6, 0x0800, true);
    local.view.setUint16(12, 33, true);
    local.view.setUint32(14, crc, true);
    local.view.setUint32(18, blob.size, true);
    local.view.setUint32(22, blob.size, true);
    local.view.setUint16(26, label.length, true);
    central.view.setUint16(4, 20, true);
    central.bytes.set(local.bytes.subarray(4, 28), 6);
    central.view.setUint32(42, offset, true);
    parts.push(local.bytes, label, blob);
    directory.push(central.bytes, label);
    offset += local.bytes.length + label.length + blob.size;
    directorySize += central.bytes.length + label.length;
  }
  if (offset + directorySize + 22 > 0xffffffff) throw new Error('El ZIP supera 4 GB. Guarda los vídeos en una carpeta.');
  const end = header(22, 0x06054b50);
  end.view.setUint16(8, files.length, true);
  end.view.setUint16(10, files.length, true);
  end.view.setUint32(12, directorySize, true);
  end.view.setUint32(16, offset, true);
  return new Blob([...parts, ...directory, end.bytes], { type: 'application/zip' });
}
