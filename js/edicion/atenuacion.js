'use strict';

const defaultDucking = { reduction: 12, threshold: -37, hold: 0.55 };
const duckAttack = 0.09, duckRelease = 0.38;
let previewDuckingDraft;
let previewDucking = new Map();

function validDucking(clip, kind) {
  const effect = clip.ducking;
  return effect === undefined || (kind === 'audio' && effect &&
    typeof effect.track === 'string' && effect.track.length <= 80 &&
    Number.isInteger(effect.reduction) && effect.reduction >= 3 && effect.reduction <= 36 &&
    Number.isInteger(effect.threshold) && effect.threshold >= -60 && effect.threshold <= -15 &&
    (effect.hold === undefined || (Number.isFinite(effect.hold) && effect.hold >= 0 && effect.hold <= 2)));
}

function selectedMusicClip(clips = selectedClips()) {
  const audio = clips.filter(clip => kindOf(clip) === 'audio');
  return audio.length === 1 ? audio[0] : null;
}

async function prepareDucking(clips, signal, report, draft) {
  const effects = new Map();
  const envelopes = new Map();
  for (const music of clips) {
    const settings = draft?.clip === music ? draft.settings : music.ducking;
    if (!settings) continue;
    const voiceTrack = draft?.clip === music ? draft.track : state.tracks.findIndex(track => track.duckingId === settings.track);
    if (voiceTrack < 0 || voiceTrack === music.track || state.tracks[voiceTrack]?.muted) continue;
    const hold = settings.hold ?? defaultDucking.hold;
    const voices = state.clips.filter(voice => voice.track === voiceTrack && voice.start < endOf(music) + duckAttack &&
      endOf(voice) > music.start - hold - duckRelease && (voice.volumeKeys?.length
      ? voice.volumeKeys.some(key => key.volume > 0) : clipVolume(voice) > 0));
    const segments = [];
    for (const voice of voices) {
      signal.throwIfAborted();
      const asset = assetOf(voice.asset);
      if (!asset?.url) throw new Error('Vuelve a vincular la pista de voz «' + asset.name + '».');
      if (!envelopes.has(asset)) {
        report('Analizando la pista de voz «' + asset.name + '»…');
        const waveform = await readWaveform(asset);
        signal.throwIfAborted();
        if (!waveform?.voice.length) throw new Error('No se pudo analizar la pista de voz «' + asset.name + '».');
        envelopes.set(asset, waveform.voice);
      }
      segments.push({ clip: voice, levels: envelopes.get(asset) });
    }
    if (segments.length) effects.set(music.id, { minimum: dbToAmplitude(-settings.reduction),
      threshold: dbToAmplitude(settings.threshold), hold, segments });
  }
  return effects;
}

const voiceWindow = 0.04;
function duckingGain(effect, time) {
  if (!effect) return 1;
  const hold = effect.hold ?? defaultDucking.hold;
  const recovery = hold + duckRelease;
  let amount = 0;
  for (const { clip, levels } of effect.segments) {
    if (time < clip.start - duckAttack || time > endOf(clip) + recovery) continue;
    const rate = clipRate(clip);
    const current = clipSourceTime(clip, time);
    const first = Math.ceil(clip.offset / voiceWindow - epsilon);
    const last = Math.floor((clip.offset + clipSourceLength(clip)) / voiceWindow - epsilon);
    const from = Math.max(first, Math.floor((current - recovery * rate) / voiceWindow));
    const to = Math.min(last, Math.floor((current + duckAttack * rate) / voiceWindow));
    for (let i = from; i <= to; i++) {
      const moment = clipTimelineTime(clip, (i + 0.5) * voiceWindow);
      const level = levels[i] * clipAudioGain(clip, moment) * enhancementGain(clip);
      if (!(level > effect.threshold)) continue;
      const distance = moment - time;
      amount = Math.max(amount, clampComposition(1 - Math.max(distance / duckAttack, (-distance - hold) / duckRelease), 0, 1));
    }
    if (amount === 1) break;
  }
  return 1 - amount * (1 - effect.minimum);
}

function measureVoiceLevel(audio) {
  const windowSamples = Math.round(voiceWindow * audio.sampleRate);
  const count = Math.ceil(audio.length / windowSamples);
  const levels = new Float32Array(count);
  for (let channel = 0; channel < audio.numberOfChannels; channel++) {
    const samples = audio.getChannelData(channel);
    let low = 0, band = 0;
    const highPass = 1 - Math.exp(-2 * Math.PI * 220 / audio.sampleRate);
    const lowPass = 1 - Math.exp(-2 * Math.PI * 3000 / audio.sampleRate);
    for (let bin = 0; bin < count; bin++) {
      let squares = 0;
      const start = bin * windowSamples, stop = Math.min(samples.length, start + windowSamples);
      for (let i = start; i < stop; i++) {
        low += (samples[i] - low) * highPass;
        band += (samples[i] - low - band) * lowPass;
        squares += band * band;
      }
      levels[bin] = Math.max(levels[bin], Math.sqrt(squares / (stop - start)));
    }
  }
  return levels;
}

function openDucking(clip) {
  if (busy || !clip) return;
  const sources = state.tracks.flatMap((track, index) => track.kind === 'audio' && index !== clip.track &&
    state.clips.some(item => item.track === index) ? [{ track, index }] : []);
  if (!sources.length) {
    notice('Coloca la música y la voz en pistas de audio distintas y selecciona el clip de música.');
    return;
  }
  closeTool();
  pause();
  const dialog = makeEditorDialog('Atenuar música con voz');
  const form = dialog.querySelector('form');
  const track = element('select');
  for (const source of sources) track.add(new Option(source.track.name, source.index));
  track.value = String(sources.find(source => source.track.duckingId && source.track.duckingId === clip.ducking?.track)?.index ?? sources[0].index);
  const addField = (label, input) => {
    const field = element('label', 'exportFormat', label);
    field.append(input);
    form.append(field);
  };
  addField('Pista de voz', track);
  const fields = {};
  for (const [key, label, min, max, step] of [
    ['reduction', 'Reducción de la música (dB)', 3, 36, 1],
    ['threshold', 'Umbral de voz (dB)', -60, -15, 1],
    ['hold', 'Espera antes de recuperar (s)', 0, 2, 0.05],
  ]) {
    const input = element('input');
    Object.assign(input, { type: 'number', min, max, step, required: true, value: clip.ducking?.[key] ?? defaultDucking[key] });
    addField(label, input);
    fields[key] = input;
  }
  const values = () => Object.fromEntries(Object.entries(fields).map(([key, input]) => [key, input.valueAsNumber]));
  const help = element('p', 'hint', 'La espera mantiene la música atenuada durante las pausas breves. Después recupera su volumen gradualmente.');
  const status = element('p', 'hint');
  status.setAttribute('role', 'status');
  const actions = element('div', 'actions');
  let savedTime;
  const stopSample = () => {
    if (savedTime === undefined) return;
    previewDuckingDraft = undefined;
    seek(savedTime);
    savedTime = undefined;
    listen.textContent = 'Escuchar muestra';
  };
  const listen = effectAction('Escuchar muestra', async () => {
    if (previewDuckingDraft && (playing || previewAudioPreparation)) {
      stopSample();
      status.textContent = 'Muestra detenida.';
      return;
    }
    stopSample();
    if (!form.reportValidity()) return;
    const voiceTrack = Number(track.value);
    const overlap = state.clips.filter(voice => voice.track === voiceTrack && voice.start < endOf(clip) && endOf(voice) > clip.start);
    if (!overlap.length || state.tracks[voiceTrack].muted) { status.textContent = 'La pista de voz debe estar activa y coincidir con la música.'; return; }
    savedTime = state.time;
    const start = Math.max(clip.start, Math.min(...overlap.map(voice => voice.start)) - 1);
    seek(start, false);
    previewDuckingDraft = { clip, track: voiceTrack, settings: values(), status, listen };
    listen.textContent = 'Detener muestra';
    const currentDraft = previewDuckingDraft;
    await togglePlayback();
    if (previewDuckingDraft === currentDraft) {
      if (playing) animationPreviewEnd = Math.min(endOf(clip), start + 8);
      else stopSample();
    }
  });
  actions.append(effectAction('Cancelar', () => dialog.close()), listen);
  if (clip.ducking) actions.append(effectAction('Eliminar efecto', () => {
    dialog.close();
    removeAppliedEffects([{ clip, key: 'ducking' }]);
  }));
  actions.append(element('button', 'primary', 'Aplicar'));
  form.append(help, status, actions);
  form.onsubmit = event => {
    event.preventDefault();
    const voice = state.tracks[Number(track.value)];
    if (!voice || !form.reportValidity()) return;
    stopSample();
    recordEdit();
    voice.duckingId ??= id();
    clip.ducking = { ...values(), track: voice.duckingId };
    dialog.close();
    editClips(state.clips, 'Atenuación automática aplicada.');
  };
  dialog.addEventListener('close', stopSample, { once: true });
  dialog.showModal();
}

$('duckMusic').onclick = () => openDucking(selectedMusicClip());
