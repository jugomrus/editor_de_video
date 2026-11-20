'use strict';

const minClipGainDb = -36, maxClipGainDb = 24;
const peakTarget = 10 ** (-1 / 20);
const maxAudioAnalysisBytes = 256 * 1024 * 1024;
const analysisSampleRate = 44100;
const audioAnalysisCache = new WeakMap();
const maxCachedAnalysesPerFile = 8;
const dbToAmplitude = db => 10 ** (db / 20);

function validAudioEnhancement(clip, kind, duration) {
  const { gainDb, normalizePeak, noiseReduction: noise } = clip;
  if (gainDb === undefined && normalizePeak === undefined && noise === undefined) return true;
  return kind === 'audio' &&
    (gainDb === undefined || (Number.isFinite(gainDb) && gainDb >= minClipGainDb && gainDb <= maxClipGainDb)) &&
    (normalizePeak === undefined || typeof normalizePeak === 'boolean') &&
    (noise === undefined || (noise && Number.isInteger(noise.strength) && noise.strength >= 0 && noise.strength <= 100 &&
      (noise.mode === 'auto' || (noise.mode === 'sample' &&
        Number.isFinite(noise.from) && Number.isFinite(noise.to) &&
        noise.from >= 0 && noise.to - noise.from >= 0.1 - epsilon && noise.to <= duration + epsilon))));
}

async function scanAudioPeak(channels, start, end, signal) {
  let peak = 0;
  for (const samples of channels) {
    for (let i = start; i < end; i++) {
      if ((i - start) % 262144 === 0) {
        await yieldAudioAnalysis();
        signal.throwIfAborted();
      }
      peak = Math.max(peak, Math.abs(samples[i]));
    }
  }
  return peak;
}

async function analyzeClipAudio(clip, asset, range, signal) {
  const noise = clip.noiseReduction;
  if (!noise?.strength && !clip.normalizePeak) return null;
  signal.throwIfAborted();
  const file = asset?.file;
  const name = asset?.name ?? 'audio';
  if (!file) throw new Error('Vuelve a vincular «' + name + '» para aplicar los ajustes de audio.');
  const Decoder = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!Decoder) throw new Error('El navegador no permite analizar el audio.');
  const available = maxAudioAnalysisBytes - Math.ceil(asset.duration * analysisSampleRate) * 8;
  if (available <= 0) {
    throw new Error('«' + name + '» supera el límite de análisis local. Importa un fragmento más corto o usa la ganancia manual.');
  }
  const first = range.offset;
  const last = Math.min(asset.duration, first + (range.end - range.start) * clipRate(clip));
  const key = JSON.stringify([first, last, noise?.strength ? noise : null, Boolean(clip.normalizePeak)]);
  const cached = audioAnalysisCache.get(file)?.get(key);
  if (cached) return cached;

  const decoder = new Decoder(1, 1, analysisSampleRate);
  let audio;
  try {
    const source = await audioDecodeSource(asset, available);
    audio = await decoder.decodeAudioData(await source.arrayBuffer());
  } catch (error) {
    throw new Error('No se pudo analizar la pista de «' + name + '». ' + (error?.message ?? ''), { cause: error });
  }
  signal.throwIfAborted();
  if (audio.length * audio.numberOfChannels * 4 > maxAudioAnalysisBytes) {
    throw new Error('La pista de «' + name + '» supera el límite de análisis local.');
  }
  const rate = audio.sampleRate;
  const start = Math.min(audio.length, Math.floor(first * rate));
  const end = Math.min(audio.length, Math.ceil(last * rate));
  if (end <= start) throw new Error('«' + name + '» no contiene audio en el tramo seleccionado.');
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
  let output = channels, blob = null;
  if (noise?.strength) {
    const sample = noise.mode === 'sample';
    const from = sample ? Math.floor(noise.from * rate) : start;
    const to = sample ? Math.min(audio.length, Math.ceil(noise.to * rate)) : end;
    if (sample && to - from < rate * 0.095) throw new Error('La muestra de «' + name + '» queda fuera de su pista de audio.');
    output = [];
    for (const samples of channels) {
      output.push(await reduceNoiseChannel(samples, start, end, [from, to, sample], noise.strength / 100, signal));
    }
    blob = await processedAudioWav(output, rate, signal);
  }
  const peak = clip.normalizePeak
    ? await scanAudioPeak(output, blob ? 0 : start, blob ? end - start : end, signal)
    : 0;
  const normalization = peak > 0.00001 ? Math.min(dbToAmplitude(maxClipGainDb), peakTarget / peak) : 1;
  const result = { normalization, blob, origin: blob ? start / rate : 0 };
  // Varias entradas por archivo: las mitades de un clip dividido no deben expulsarse entre sí.
  const entries = audioAnalysisCache.get(file) ?? new Map();
  entries.delete(key);
  entries.set(key, result);
  if (entries.size > maxCachedAnalysesPerFile) entries.delete(entries.keys().next().value);
  audioAnalysisCache.set(file, entries);
  return result;
}

function enhancementGain(clip, analyzed, bypass = false) {
  return bypass ? 1 : dbToAmplitude(clip.gainDb ?? 0) * (analyzed?.normalization ?? 1);
}

function createClipAudioRoute(context, media, destination) {
  const source = context.createMediaElementSource(media);
  const gain = context.createGain();
  source.connect(gain);
  gain.connect(destination);
  return {
    set(value, immediate = false) {
      const now = context.currentTime;
      gain.gain.cancelScheduledValues(now);
      if (immediate) gain.gain.setValueAtTime(value, now);
      else gain.gain.setTargetAtTime(value, now, 0.008);
    },
    dispose() {
      source.disconnect();
      gain.disconnect();
    },
  };
}

function createMixMeter(context, destination) {
  const input = context.createGain();
  const splitter = context.createChannelSplitter(2);
  input.channelCount = 2;
  input.channelCountMode = 'explicit';
  input.connect(destination);
  input.connect(splitter);
  const analyzers = Array.from({ length: 2 }, (_, channel) => {
    const analyser = context.createAnalyser();
    analyser.fftSize = 4096;
    splitter.connect(analyser, channel);
    return analyser;
  });
  const samples = new Float32Array(analyzers[0].fftSize);
  return {
    input,
    read() {
      let peak = 0;
      for (const analyser of analyzers) {
        analyser.getFloatTimeDomainData(samples);
        for (const value of samples) peak = Math.max(peak, Math.abs(value));
      }
      return peak;
    },
  };
}
