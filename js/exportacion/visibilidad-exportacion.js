'use strict';

// Pausa la exportación al ocultar la pestaña y mantiene la pantalla encendida mientras está visible.
function watchExportVisibility(controller, statusElement = exportStatus) {
  const { signal } = controller;
  const paused = 'Pausado. Vuelve a esta pestaña para continuar.';
  let lock, requesting = false, disposed = false, realtime = false, status;

  async function keepScreenOn() {
    if (disposed || signal.aborted || document.hidden || !navigator.wakeLock || requesting || (lock && !lock.released)) return;
    requesting = true;
    try {
      const acquired = await navigator.wakeLock.request('screen');
      if (disposed || signal.aborted || document.hidden) await acquired.release();
      else lock = acquired;
    } catch { /* La exportación sigue si el navegador no concede el bloqueo. */ }
    finally { requesting = false; }
  }

  function onVisibility() {
    if (signal.aborted) return;
    if (document.hidden && realtime) {
      controller.abort(new Error('La fase en tiempo real se interrumpió al ocultar la pestaña. Puedes iniciar la exportación de nuevo.'));
    } else if (document.hidden && statusElement.textContent !== paused) {
      status = statusElement.textContent;
      statusElement.textContent = paused;
    } else if (!document.hidden) {
      if (statusElement.textContent === paused) statusElement.textContent = status ?? 'Preparando los clips…';
      void keepScreenOn();
    }
  }
  document.addEventListener('visibilitychange', onVisibility);
  onVisibility();
  return {
    setRealtime(value) { realtime = value; onVisibility(); },
    wait(waitSignal = signal) {
      waitSignal.throwIfAborted();
      if (!document.hidden) return;
      onVisibility();
      waitSignal.throwIfAborted();
      return new Promise((resolve, reject) => {
        function settle() {
          if (!waitSignal.aborted && document.hidden) return;
          document.removeEventListener('visibilitychange', settle);
          waitSignal.removeEventListener('abort', settle);
          if (waitSignal.aborted) reject(waitSignal.reason);
          else resolve();
        }
        document.addEventListener('visibilitychange', settle);
        waitSignal.addEventListener('abort', settle, { once: true });
        settle();
      });
    },
    dispose() {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      if (lock && !lock.released) void lock.release().catch(() => {});
    },
  };
}
