'use strict';

const androidAudioRate = 48000;
const androidAudioBlock = 1024;
const androidAudioMemory = 96 * 1024 * 1024;
const androidAacConfig = {
  codec: 'mp4a.40.2', sampleRate: androidAudioRate, numberOfChannels: 2,
  bitrate: 192000, aac: { format: 'aac' },
};

async function prepareAndroidAudio(plan, signal) {
  if (!plan.audio.length) return null;
  try {
    if (typeof AudioEncoder !== 'function' || typeof AudioData !== 'function' ||
        !(await AudioEncoder.isConfigSupported(androidAacConfig)).supported) {
      throw new Error('Este WebView no ofrece codificación AAC estéreo.');
    }
    const segments = plan.audio.flat().sort((a, b) => a.start - b.start);
    if (segments.some(segment => clipRate(segment.clip) !== 1 || segment.analyze)) {
      throw new Error('El modo experimental todavía no aplica cambios de velocidad, normalización ni reducción de ruido al audio.');
    }
    const sources = new Map();
    const byAsset = new Map();
    for (const segment of segments) {
      if (!byAsset.has(segment.asset.id)) byAsset.set(segment.asset.id, []);
      byAsset.get(segment.asset.id).push(segment);
    }
    let retainedBytes = 0;
    for (const used of byAsset.values()) {
      signal.throwIfAborted();
      const { asset } = used[0];
      const name = '«' + asset.name + '»';
      if (!asset.file) throw new Error('Vuelve a vincular ' + name + ' para incluir su audio.');
      const available = androidAudioMemory - retainedBytes;
      const estimate = Math.ceil(asset.duration * androidAudioRate) * 8;
      if (estimate < available) {
        retainedBytes += await decodeAndroidAudio(used, await audioDecodeSource(asset, available - estimate),
          available, sources, signal);
      } else {
        retainedBytes += await decodeAndroidAudioWindows(used, asset, available, sources, signal);
      }
    }
    return createAndroidAudioMixer(segments, sources, plan.length);
  } catch (error) {
    signal.throwIfAborted();
    if (confirm(error.message + '\n\n¿Exportar sin sonido?')) return null;
    throw new DOMException('Renderizado cancelado.', 'AbortError');
  }
}

async function decodeAndroidAudio(segments, file, available, sources, signal, window) {
  signal.throwIfAborted();
  const decoder = new OfflineAudioContext(2, 1, androidAudioRate);
  let audio;
  try { audio = await decoder.decodeAudioData(await file.arrayBuffer()); }
  catch { throw new Error('No se pudo decodificar el audio de «' + segments[0].asset.name + '».'); }
  signal.throwIfAborted();
  const decodedBytes = audio.length * audio.numberOfChannels * Float32Array.BYTES_PER_ELEMENT;
  if (audio.numberOfChannels > 2 || decodedBytes + file.size > available) {
    throw new Error('El audio de «' + segments[0].asset.name + '» excede el límite de memoria o tiene más de dos canales.');
  }
  return retainAndroidAudio(segments, audio, sources, available, signal, window);
}

async function decodeAndroidAudioWindows(segments, asset, available, sources, signal) {
  if (!await hasMp4AudioSignature(asset.file)) {
    throw new Error('Para extraer un tramo de «' + asset.name + '» se necesita un MP4 o MOV con una sola pista AAC.');
  }
  const index = await readIndexedMp4Audio(asset.file);
  const timing = readAacWindowTiming(index);
  const ranges = segments.map(segment => ({
    from: segment.offset, to: segment.offset + segment.end - segment.start, segments: [segment],
  })).sort((a, b) => a.from - b.from);
  const merged = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range.from <= last.to) {
      last.to = Math.max(last.to, range.to);
      last.segments.push(...range.segments);
    } else merged.push(range);
  }

  let retained = 0;
  for (const range of merged) {
    signal.throwIfAborted();
    const window = selectAacWindow(timing, range.from, range.to);
    if (!window) {
      const empty = new Int16Array(0);
      for (const segment of range.segments) sources.set(segment, { left: empty, right: empty, start: 0, multiplier: 1 });
      continue;
    }
    const estimate = Math.ceil(window.duration / timing.mediaScale * androidAudioRate) * 8;
    const remaining = available - retained;
    if (estimate >= remaining) throw new Error('El audio utilizado de «' + asset.name + '» supera la memoria disponible.');
    const file = makeAacFile(index, remaining - estimate, window);
    retained += await decodeAndroidAudio(range.segments, file, remaining, sources, signal, window);
  }
  return retained;
}

function androidAudioOffset(segment) {
  return Math.round((segment.offset - segment.start) * androidAudioRate);
}

async function retainAndroidAudio(segments, audio, sources, available, signal, window) {
  const clipFrame = time => Math.ceil(time * androidAudioRate);
  const origin = Math.round((window?.origin ?? 0) * androidAudioRate);
  const audibleEnd = window ? Math.max(0, clipFrame(window.audibleEnd) - origin) : audio.length;
  const silenceFrom = Math.min(audio.length, audibleEnd);
  const pieces = segments.map(segment => {
    const offset = androidAudioOffset(segment) - origin;
    const clamp = value => Math.min(silenceFrom, Math.max(0, value));
    return { segment, start: clamp(clipFrame(segment.start) + offset), end: clamp(clipFrame(segment.end) + offset) };
  }).sort((a, b) => a.start - b.start);
  const ranges = [];
  for (const piece of pieces) {
    let range = ranges.at(-1);
    if (!range || piece.start > range.end) {
      range = { start: piece.start, end: piece.end, clips: [] };
      ranges.push(range);
    }
    range.end = Math.max(range.end, piece.end);
    range.clips.push(piece.segment);
  }
  const channels = Array.from({ length: audio.numberOfChannels }, (_, index) => audio.getChannelData(index));
  const decodedBytes = audio.length * channels.length * Float32Array.BYTES_PER_ELEMENT;
  const packedBytes = ranges.reduce((sum, range) => sum + (range.end - range.start) * channels.length * 2, 0);
  if (decodedBytes + packedBytes > available) {
    const data = { left: channels[0].subarray(0, silenceFrom), right: channels.at(-1).subarray(0, silenceFrom), start: origin, multiplier: 1 };
    for (const segment of segments) sources.set(segment, data);
    return decodedBytes;
  }
  for (const range of ranges) {
    const packed = [];
    for (const channel of channels) {
      const output = new Int16Array(range.end - range.start);
      for (let index = 0; index < output.length; index++) {
        if (index && index % 262144 === 0) {
          await new Promise(resolve => setTimeout(resolve, 0));
          signal.throwIfAborted();
        }
        const sample = Math.max(-1, Math.min(1, channel[range.start + index]));
        output[index] = Math.min(32767, Math.round(sample * 32768));
      }
      packed.push(output);
    }
    const data = { left: packed[0], right: packed.at(-1), start: range.start + origin, multiplier: 1 / 32768 };
    for (const segment of range.clips) sources.set(segment, data);
  }
  return packedBytes;
}

function createAndroidAudioMixer(segments, sources, duration) {
  const total = Math.ceil(duration * androidAudioRate);
  const active = new Set();
  let nextSegment = 0, cursor = 0;

  function mixSegment(segment, samples, count, from, end) {
    const { left, right, start, multiplier } = sources.get(segment);
    const first = Math.max(0, Math.ceil(segment.start * androidAudioRate) - from);
    const last = Math.min(end, Math.ceil(segment.end * androidAudioRate)) - from;
    const offset = androidAudioOffset(segment) + from - start;
    const factor = enhancementGain(segment.clip) * multiplier;
    for (let point = first; point < last; point += 32) {
      const limit = Math.min(last, point + 32);
      const gainAt = frame => clipAudioGain(segment.clip, (from + frame) / androidAudioRate) * factor;
      let gain = gainAt(point);
      const step = (gainAt(limit - 1) - gain) / Math.max(1, limit - point - 1);
      for (let i = point; i < limit; i++, gain += step) {
        samples[i] += (left[offset + i] ?? 0) * gain;
        samples[count + i] += (right[offset + i] ?? 0) * gain;
      }
    }
  }

  return {
    async encodeThrough(encoder, time, signal) {
      const target = Math.min(total, Math.ceil(time * androidAudioRate));
      while (cursor < target) {
        while (encoder.encodeQueueSize > 16) {
          signal.throwIfAborted();
          await new Promise(resolve => setTimeout(resolve, 0));
        }
        signal.throwIfAborted();
        const count = Math.min(androidAudioBlock, total - cursor);
        const end = cursor + count;
        while (segments[nextSegment]?.start < end / androidAudioRate) active.add(segments[nextSegment++]);
        const samples = new Float32Array(count * 2);
        for (const segment of active) {
          if (segment.end <= cursor / androidAudioRate) active.delete(segment);
          else mixSegment(segment, samples, count, cursor, end);
        }
        for (let i = 0; i < samples.length; i++) samples[i] = Math.max(-1, Math.min(1, samples[i]));
        const audio = new AudioData({ format: 'f32-planar', sampleRate: androidAudioRate,
          numberOfFrames: count, numberOfChannels: 2, timestamp: Math.round(cursor * 1000000 / androidAudioRate), data: samples });
        try { encoder.encode(audio); }
        finally { audio.close(); }
        cursor = end;
      }
    },
  };
}
