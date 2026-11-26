'use strict';

const recentProjectKey = location.pathname;
const recentProjectsStore = (mode, operation) => localProjectStore('editor-video-local-recientes', 'proyectos', mode, operation);
let recentQueue = Promise.resolve();

function makeEditorDialog(title) {
  const dialog = element('dialog', 'editorDialog');
  const form = element('form');
  const heading = element('h2', '', title);
  heading.id = 'dialog-' + id();
  dialog.setAttribute('aria-labelledby', heading.id);
  form.append(heading);
  dialog.append(form);
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  return dialog;
}

function downloadLocalFile(blob, filename) {
  const link = element('a');
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = filename.replace(/[<>:"/\\|?*]/g, '-');
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function rememberRecentProject(project) {
  const snapshot = JSON.stringify(project);
  const ref = JSON.stringify([project.name, project.assets.map(asset => [asset.name, asset.size])]);
  recentQueue = recentQueue.then(async () => {
    const recent = await recentProjectsStore('readonly', store => store.get(recentProjectKey)) ?? [];
    const next = [{ ref, name: project.name, snapshot, date: Date.now() }, ...recent.filter(item => item.ref !== ref)].slice(0, 5);
    await recentProjectsStore('readwrite', store => store.put(next, recentProjectKey));
  }).catch(() => {});
}

function startEditorHome(firstVisit = false) {
  if (busy || document.querySelector('dialog[open]')) return;
  pause();
  closeTool();
  $('projectMenu').hidePopover();
  const dialog = makeEditorDialog('Inicio');
  const form = dialog.querySelector('form');
  const actions = element('div', 'actions');
  const create = orientation => {
    const project = {
      version: 2, name: 'Proyecto sin título', tracks: [makeTrack('video', 'Vídeo 1')], assets: [], clips: [],
      output: {
        exportOrientation: orientation, exportResolution: '1080', exportFit: orientation === 'portrait' ? 'cover' : 'contain',
        exportFrameRate: 'auto', exportWidth: '1920', exportHeight: '1080',
      },
    };
    dialog.close();
    openProject({ text: async () => JSON.stringify(project) }, false, false);
  };
  const open = effectAction('Abrir proyecto…', () => { dialog.close(); $('open').click(); });
  const resume = effectAction('Ir al editor', () => dialog.close());
  actions.append(effectAction('Nuevo vídeo vertical', () => create('portrait'), 'Nuevo vídeo vertical'),
    effectAction('Nuevo vídeo horizontal', () => create('landscape'), 'Nuevo vídeo horizontal'), open, resume);
  recoveryReady.then(() => {
    const recovery = $('restoreRecovery');
    if (!recovery.hidden && dialog.open) actions.append(effectAction(recovery.textContent, () => {
      dialog.close();
      recovery.click();
    }));
  });
  form.append(actions, element('h3', '', 'Proyectos recientes'));
  const list = element('div', 'dialogStack');
  list.textContent = 'Cargando…';
  form.append(list);
  if (firstVisit) {
    const guide = element('ol');
    for (const step of [
      'Elige vídeo vertical u horizontal.',
      'Importa vídeos, imágenes y audio.',
      'Arrastra los archivos a la línea de tiempo y selecciona un clip para editarlo.',
      'Revisa el resultado en Vista previa.',
      'Guarda el proyecto y exporta el vídeo.',
    ]) guide.append(element('li', '', step));
    form.append(element('h3', '', 'Primeros pasos'), guide);
  }
  form.onsubmit = event => event.preventDefault();
  dialog.showModal();
  recentQueue.then(() => recentProjectsStore('readonly', store => store.get(recentProjectKey))).then(recent => {
    list.textContent = recent?.length ? '' : 'Los proyectos que abras o guardes aparecerán aquí.';
    for (const item of recent ?? []) {
      const date = new Date(item.date).toLocaleDateString('es-ES', { dateStyle: 'short' });
      list.append(effectAction(item.name + ' · ' + date, () => {
        dialog.close();
        openProject({ text: async () => item.snapshot });
      }));
    }
  }).catch(() => { list.textContent = 'Proyectos recientes no disponibles.'; });
}

function initEditorHome() {
  if (window.top !== window || window.androidRenderExport) return;
  let firstVisit = true;
  try {
    const key = 'editor-video:inicio:' + location.pathname;
    firstVisit = localStorage.getItem(key) !== 'v1';
    localStorage.setItem(key, 'v1');
  } catch { /* La guía seguirá disponible al iniciar. */ }
  startEditorHome(firstVisit);
}

$('projectHome').onclick = () => startEditorHome();
