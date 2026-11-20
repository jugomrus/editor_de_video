'use strict';

const nativeEditor = window.EditorAndroid;
const androidScreenOption = $('androidScreenOption');
androidScreenOption.hidden = !nativeEditor.setExportRendering;
window.setAndroidExportScreenOn = active => {
  const option = $('androidKeepScreenOn');
  option.disabled = active;
  nativeEditor.setExportRendering?.(active, active && option.checked);
};
const androidExportButton = document.createElement('button');
androidExportButton.type = 'button';
androidExportButton.textContent = 'Prueba en segundo plano';
androidExportButton.addEventListener('click', () => nativeEditor.pickVideo());
document.querySelector('header .actions').append(androidExportButton);

const androidSharedImport = makeButton('Importar vídeo compartido', () => {
  if (busy) { nativeEditor.message('Espera a que termine la importación anterior.'); return; }
  if (!nativeEditor.receiveSharedInChooser()) return;
  androidSharedImport.hidden = true;
  $('mediaInput').click();
});
document.querySelector('header .actions').append(androidSharedImport);
window.offerSharedAndroidVideo = () => { androidSharedImport.hidden = !nativeEditor.hasSharedVideo?.(); };
window.offerSharedAndroidVideo();

let androidSaving = false;
document.addEventListener('click', async event => {
  const link = event.target.closest('a[download]');
  if (!link?.href.startsWith('blob:')) return;
  event.preventDefault();
  if (androidSaving) {
    nativeEditor.message('Espera a que termine el guardado anterior.');
    return;
  }
  androidSaving = true;
  let opened = false;
  try {
    const response = await fetch(link.href);
    const blob = await response.blob();
    if (!blob.size || !nativeEditor.beginDownload(link.download)) throw new Error();
    opened = true;
    const chunkSize = 192 * 1024;
    for (let offset = 0; offset < blob.size; offset += chunkSize) {
      const chunk = blob.slice(offset, offset + chunkSize);
      const encoded = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',', 2)[1]);
        reader.onerror = reject;
        reader.readAsDataURL(chunk);
      });
      if (!nativeEditor.writeDownload(encoded)) throw new Error();
    }
    if (!nativeEditor.finishDownload()) throw new Error();
    opened = false;
    if (link.download.endsWith('.json')) nativeEditor.message('Archivo guardado en Descargas.');
  } catch {
    if (opened) nativeEditor.cancelDownload();
    nativeEditor.message('No se pudo guardar el archivo en Descargas.');
  } finally {
    androidSaving = false;
  }
}, true);
