'use strict';

const noiseFftSize = 1024;
const noiseHop = noiseFftSize / 2;
const noiseWindow = Float32Array.from({ length: noiseFftSize }, (_, i) =>
  Math.sin(Math.PI * (i + 0.5) / noiseFftSize));
const noiseReverse = Uint16Array.from({ length: noiseFftSize }, (_, index) => {
  let reversed = 0;
  for (let bit = 1; bit < noiseFftSize; bit *= 2) {
    reversed = reversed * 2 + (index & 1);
    index >>= 1;
  }
  return reversed;
});
const noiseCos = Float32Array.from({ length: noiseHop }, (_, i) => Math.cos(2 * Math.PI * i / noiseFftSize));
const noiseSin = Float32Array.from({ length: noiseHop }, (_, i) => Math.sin(2 * Math.PI * i / noiseFftSize));
const yieldAudioAnalysis = () => new Promise(resolve => setTimeout(resolve, 0));

function noiseFft(real, imaginary, inverse = false) {
  for (let i = 0; i < noiseFftSize; i++) {
    const j = noiseReverse[i];
    if (j <= i) continue;
    const r = real[i], v = imaginary[i];
    real[i] = real[j]; imaginary[i] = imaginary[j];
    real[j] = r; imaginary[j] = v;
  }
  for (let size = 2; size <= noiseFftSize; size *= 2) {
    const half = size / 2, step = noiseFftSize / size;
    for (let start = 0; start < noiseFftSize; start += size) {
      for (let i = 0; i < half; i++) {
        const a = start + i, b = a + half;
        const c = noiseCos[i * step], s = noiseSin[i * step] * (inverse ? 1 : -1);
        const r = c * real[b] - s * imaginary[b], v = s * real[b] + c * imaginary[b];
        real[b] = real[a] - r; imaginary[b] = imaginary[a] - v;
        real[a] += r; imaginary[a] += v;
      }
    }
  }
}

function noiseSpectrum(samples, start, real, imaginary) {
  imaginary.fill(0);
  for (let i = 0; i < noiseFftSize; i++) real[i] = (samples[start + i] ?? 0) * noiseWindow[i];
  noiseFft(real, imaginary);
}

function estimateNoise(samples, from, to, sampled, real, imaginary) {
  const frames = [];
  const last = Math.max(from, to - noiseFftSize);
  const count = Math.min(160, Math.max(1, Math.floor((last - from) / noiseHop) + 1));
  for (let frame = 0; frame < count; frame++) {
    const start = from + Math.round((last - from) * frame / Math.max(1, count - 1));
    noiseSpectrum(samples, start, real, imaginary);
    let energy = 0;
    const power = new Float32Array(noiseHop + 1);
    for (let bin = 0; bin <= noiseHop; bin++) {
      power[bin] = real[bin] ** 2 + imaginary[bin] ** 2;
      energy += power[bin];
    }
    frames.push({ energy, power });
  }
  frames.sort((a, b) => a.energy - b.energy);
  const profile = new Float32Array(noiseHop + 1);
  const quiet = sampled ? frames : frames.slice(0, Math.max(1, Math.ceil(count * 0.2)));
  // La mediana por banda evita que una nota aislada se tome por ruido constante.
  for (let bin = 0; bin <= noiseHop; bin++) {
    const powers = quiet.map(frame => frame.power[bin]).sort((a, b) => a - b);
    profile[bin] = powers[Math.floor(powers.length / 2)];
  }
  return profile;
}

async function reduceNoiseChannel(samples, start, end, profileRange, strength, signal) {
  const real = new Float32Array(noiseFftSize), imaginary = new Float32Array(noiseFftSize);
  const profile = estimateNoise(samples, ...profileRange, real, imaginary);
  const output = new Float32Array(end - start);
  const mask = new Float32Array(noiseHop + 1).fill(1);
  const floor = 10 ** (-24 * strength / 20);
  for (let frame = -noiseHop; frame < output.length; frame += noiseHop) {
    if ((frame + noiseHop) % (noiseHop * 128) === 0) {
      signal?.throwIfAborted();
      await yieldAudioAnalysis();
      signal?.throwIfAborted();
    }
    noiseSpectrum(samples, start + frame, real, imaginary);
    for (let bin = 0; bin <= noiseHop; bin++) {
      const power = real[bin] ** 2 + imaginary[bin] ** 2;
      const residual = 1 - (1 + strength * 2) * profile[bin] / Math.max(1e-12, power);
      const target = Math.sqrt(Math.max(floor ** 2, residual));
      mask[bin] += (target - mask[bin]) * (target > mask[bin] ? 0.85 : 0.5);
      real[bin] *= mask[bin];
      imaginary[bin] *= mask[bin];
      if (bin === 0 || bin === noiseHop) continue;
      real[noiseFftSize - bin] *= mask[bin];
      imaginary[noiseFftSize - bin] *= mask[bin];
    }
    noiseFft(real, imaginary, true);
    for (let i = Math.max(0, -frame); i < Math.min(noiseFftSize, output.length - frame); i++) {
      output[frame + i] += real[i] * noiseWindow[i] / noiseFftSize;
    }
  }
  return output;
}

async function processedAudioWav(channels, rate, signal) {
  const length = channels[0].length, stride = channels.length * 4;
  const buffer = new ArrayBuffer(44 + length * stride);
  const view = new DataView(buffer);
  const tag = (offset, value) => [...value].forEach((character, i) => view.setUint8(offset + i, character.charCodeAt(0)));
  tag(0, 'RIFF'); view.setUint32(4, buffer.byteLength - 8, true); tag(8, 'WAVE');
  tag(12, 'fmt '); view.setUint32(16, 16, true);
  view.setUint16(20, 3, true); view.setUint16(22, channels.length, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * stride, true);
  view.setUint16(32, stride, true); view.setUint16(34, 32, true);
  tag(36, 'data'); view.setUint32(40, length * stride, true);
  for (let frame = 0; frame < length; frame++) {
    if (frame % 262144 === 0) {
      await yieldAudioAnalysis();
      signal?.throwIfAborted();
    }
    for (let channel = 0; channel < channels.length; channel++) {
      view.setFloat32(44 + frame * stride + channel * 4, channels[channel][frame], true);
    }
  }
  return new Blob([buffer], { type: 'audio/wav' });
}
