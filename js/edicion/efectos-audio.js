'use strict';

const audioFades = { fadeIn: 'Fundido de entrada', fadeOut: 'Fundido de salida' };
const maxAudioFade = 10;
const audioFadeLimit = clip => Math.floor(Math.min(maxAudioFade, clip.length) * 100 + epsilon) / 100;

function clipAudioGain(clip, time) {
  const fadeIn = Math.min(clip.fadeIn ?? 0, clip.length);
  const fadeOut = Math.min(clip.fadeOut ?? 0, clip.length);
  const attack = fadeIn ? Math.max(0, (time - clip.start) / fadeIn) : 1;
  const release = fadeOut ? Math.max(0, (endOf(clip) - time) / fadeOut) : 1;
  const cross = clipCrossfade(clip, time);
  const blend = cross ? Math.sin((cross.incoming ? cross.progress : 1 - cross.progress) * Math.PI / 2) : 1;
  return clipVolumeAt(clip, time) * Math.min(1, attack, release) * blend;
}

function openAudioFade(clip, type) {
  selectPaletteEffect(null);
  editingEffect = { clip, type, previous: clip[type] };
  seek(type === 'fadeIn' ? clip.start : endOf(clip));
  const maximum = audioFadeLimit(clip);
  $('transitionCutLabel').textContent = audioFades[type] + ' · ' + assetOf(clip.asset).name;
  transitionTypeInput.hidden = true;
  $('transitionTypeLabel').hidden = true;
  transitionHint.textContent = '';
  $('applyTransition').disabled = false;
  $('applyTransition').hidden = false;
  $('autoDissolve').hidden = true;
  transitionDurationInput.disabled = false;
  transitionDurationInput.max = maximum;
  transitionDurationInput.value = Math.min(clip[type] ?? (type === 'fadeIn' ? 1 : 2), maximum);
  $('removeTransition').hidden = !clip[type];
  transitionDialog.showModal();
}

function drawAudioFadeMarkers(lane, clip, scale) {
  if (clip.length < minTransitionDuration) return;
  for (const [type, label] of Object.entries(audioFades)) {
    const start = type === 'fadeIn';
    const accepts = effect => effect === type;
    let drag, ignoreClick = false;
    const marker = makeButton(start ? '↗' : '↘', event => {
      if ((!ignoreClick || event.detail === 0) && canUseSelectedEffect(accepts)) openAudioFade(clip, type);
      ignoreClick = false;
    }, 'audioFadeMarker');
    marker.type = 'button';
    marker.dataset.fade = type;
    marker.dataset.clip = clip.id;
    const inset = Math.min(11, clip.length * scale / 4);
    marker.style.left = ((start ? clip.start : endOf(clip)) * scale + (start ? inset : -inset)) + 'px';
    marker.title = label;
    marker.setAttribute('aria-label', label + ' · ' + assetOf(clip.asset).name);
    marker.classList.toggle('applied', Boolean(clip[type]));
    bindEffectDrop(marker, accepts, () => openAudioFade(clip, type));
    if (clip[type]) {
      const band = element('span', 'audioFadeBand ' + (start ? 'in' : 'out'));
      const initial = Math.min(clip[type], audioFadeLimit(clip));
      const scroller = $('scroller');
      const display = seconds => {
        band.style.left = ((start ? clip.start : endOf(clip) - seconds) * scale) + 'px';
        band.style.width = seconds * scale + 'px';
        marker.title = label + ' · ' + seconds.toFixed(2) + ' s · Arrastra para ajustar';
      };
      display(initial);
      lane.append(band);
      function stop() {
        if (!drag) return;
        const id = drag.id;
        drag = null;
        if (activeClipDrag === stop) activeClipDrag = null;
        display(initial);
        if (marker.hasPointerCapture(id)) marker.releasePointerCapture(id);
      }
      marker.addEventListener('pointerdown', event => {
        if (event.button !== 0 || drag || scrollsTimeline(event, scroller)) return;
        cancelClipDrag();
        ignoreClick = false;
        drag = { id: event.pointerId, x: event.clientX + scroller.scrollLeft, seconds: initial };
        activeClipDrag = stop;
        marker.setPointerCapture(event.pointerId);
      });
      marker.addEventListener('pointermove', event => {
        if (drag?.id !== event.pointerId) return;
        const delta = event.clientX + scroller.scrollLeft - drag.x;
        if (!ignoreClick && Math.abs(delta) < 4) return;
        ignoreClick = true;
        const seconds = Math.round((initial + (start ? delta : -delta) / scale) * 100) / 100;
        drag.seconds = Math.max(minTransitionDuration, Math.min(audioFadeLimit(clip), seconds));
        display(drag.seconds);
      });
      marker.addEventListener('pointerup', event => {
        if (drag?.id !== event.pointerId) return;
        const seconds = drag.seconds;
        stop();
        if (!ignoreClick || seconds === initial) return;
        recordEdit();
        clip[type] = seconds;
        render();
        notice(label + ' ajustado a ' + seconds.toFixed(2) + ' s.');
      });
      for (const name of ['pointercancel', 'lostpointercapture']) {
        marker.addEventListener(name, event => { if (drag?.id === event.pointerId) stop(); });
      }
    }
    lane.append(marker);
  }
}
