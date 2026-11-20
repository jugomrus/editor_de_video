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
    let decodedBytes = 0;
    for (const segment of segments) {
      if (sources.has(segment.asset.id)) continue;
      signal.throwIfAborted();
      const file = segment.asset.file;
      const name = '«' + segment.asset.name + '»';
      if (!file) throw new Error('Vuelve a vincular ' + name + ' para incluir su audio.');
      const estimate = segment.asset.duration * androidAudioRate * 8;
      const available = androidAudioMemory - estimate - decodedBytes;
      if (available <= 0) throw new Error('El audio de ' + name + ' supera la memoria reservada para este modo.');
      const source = file.size > largeAudioSource ? await extractLargeMp4Audio(file, available) : file;
      if (source.size > available) {
        throw new Error('El audio de ' + name + ' supera la memoria reservada para este modo.');
      }
      const decoder = new OfflineAudioContext(2, 1, androidAudioRate);
      let audio;
      try { audio = await decoder.decodeAudioData(await source.arrayBuffer()); }
      catch { throw new Error('No se pudo decodificar el audio de ' + name + '.'); }
      signal.throwIfAborted();
      decodedBytes += audio.length * audio.numberOfChannels * Float32Array.BYTES_PER_ELEMENT;
      if (decodedBytes > androidAudioMemory || audio.numberOfChannels > 2) {
        throw new Error('El audio de ' + name + ' excede el límite de memoria o tiene más de dos canales.');
      }
      sources.set(segment.asset.id, [audio.getChannelData(0), audio.getChannelData(audio.numberOfChannels - 1)]);
    }
    return createAndroidAudioMixer(segments, sources, plan.length);
  } catch (error) {
    signal.throwIfAborted();
    if (confirm(error.message + '\n\n¿Exportar sin sonido?')) return null;
    throw new DOMException('Renderizado cancelado.', 'AbortError');
  }
}

function createAndroidAudioMixer(segments, sources, duration) {
  const total = Math.ceil(duration * androidAudioRate);
  const active = new Set();
  let nextSegment = 0, cursor = 0;

  function mixSegment(segment, samples, count, from, end) {
    const [left, right] = sources.get(segment.asset.id);
    const first = Math.max(0, Math.ceil(segment.start * androidAudioRate) - from);
    const last = Math.min(end, Math.ceil(segment.end * androidAudioRate)) - from;
    const offset = Math.round((segment.offset - segment.start) * androidAudioRate) + from;
    const factor = enhancementGain(segment.clip);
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
