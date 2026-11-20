'use strict';

let androidHold;
let androidPinch;
let androidPinchFrame = 0;
let androidPinchPoint;

function clearAndroidHold() {
  if (androidHold) clearTimeout(androidHold.timer);
  androidHold = null;
}

androidTimeline.addEventListener('pointerdown', event => {
  clearAndroidHold();
  if (event.pointerType !== 'touch' || !event.isPrimary ||
      !androidTimeline.classList.contains('androidTimelinePan') ||
      !event.target.closest('button.clip[data-clip]')) return;
  androidHold = {
    id: event.pointerId, x: event.clientX, y: event.clientY,
    timer: setTimeout(() => {
      clearAndroidHold();
      setAndroidEditMode(true);
    }, 500),
  };
});
androidTimeline.addEventListener('pointermove', event => {
  if (androidHold?.id === event.pointerId &&
      Math.hypot(event.clientX - androidHold.x, event.clientY - androidHold.y) > 10) clearAndroidHold();
});
for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
  androidTimeline.addEventListener(type, clearAndroidHold);
}
androidTimeline.addEventListener('contextmenu', event => {
  if (event.target.closest('button.clip[data-clip]')) event.preventDefault();
});

function androidPinchCoordinates(touches) {
  const [left, right] = touches;
  const bounds = androidTimeline.getBoundingClientRect();
  const labelWidth = $('playheadThumb').closest('.rulerRow').firstElementChild.offsetWidth;
  return {
    distance: Math.hypot(left.clientX - right.clientX, left.clientY - right.clientY),
    x: (left.clientX + right.clientX) / 2 - bounds.left - labelWidth,
  };
}

androidTimeline.addEventListener('touchstart', event => {
  if (event.touches.length !== 2) return;
  clearAndroidHold();
  event.preventDefault();
  cancelClipDrag();
  const point = androidPinchCoordinates(event.touches);
  if (point.distance < 1) return;
  androidPinch = { ...point, scale: state.zoom, time: (androidTimeline.scrollLeft + point.x) / state.zoom };
}, { passive: false });

function applyAndroidPinch() {
  androidPinchFrame = 0;
  if (!androidPinch || !androidPinchPoint) return;
  setAndroidTimelineZoom(androidPinch.scale * androidPinchPoint.distance / androidPinch.distance);
  androidTimeline.scrollLeft = androidPinch.time * state.zoom - androidPinchPoint.x;
  androidPinchPoint = null;
}

androidTimeline.addEventListener('touchmove', event => {
  if (!androidPinch || event.touches.length !== 2) return;
  event.preventDefault();
  androidPinchPoint = androidPinchCoordinates(event.touches);
  if (!androidPinchFrame) androidPinchFrame = requestAnimationFrame(applyAndroidPinch);
}, { passive: false });

for (const type of ['touchend', 'touchcancel']) {
  androidTimeline.addEventListener(type, event => {
    if (!androidPinch || event.touches.length === 2) return;
    if (androidPinchFrame) cancelAnimationFrame(androidPinchFrame);
    if (type === 'touchend') applyAndroidPinch();
    androidPinch = androidPinchPoint = null;
    androidPinchFrame = 0;
  });
}
