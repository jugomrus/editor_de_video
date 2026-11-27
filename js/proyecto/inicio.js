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

function safeLocalFilename(filename) {
  return filename.replace(/[<>:"/\\|?*]/g, '-');
}

function downloadLocalFile(blob, filename) {
  const link = element('a');
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = safeLocalFilename(filename);
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function rememberRecentProject(project, filename) {
  const name = project.name;
  const displayFile = filename ?? safeLocalFilename((name.trim() || 'Proyecto') + '.json');
  recentQueue = recentQueue.then(async () => {
    const recent = await recentProjectsStore('readonly', store => store.get(recentProjectKey)) ?? [];
    const entries = recent.map(item => ({ name: item.name, filename: item.filename, date: item.date }));
    const next = [{ name, filename: displayFile, date: Date.now() },
      ...entries.filter(item => item.name !== name || (item.filename && item.filename !== displayFile))].slice(0, 5);
    await recentProjectsStore('readwrite', store => store.put(next, recentProjectKey));
  }).catch(() => {});
}

function startEditorHome(firstVisit = false) {
  if (busy || document.querySelector('dialog[open]')) return;
  pause();
  closeTool();
  $('projectMenu').hidePopover();
  const dialog = makeEditorDialog('Inicio');
  dialog.classList.add('editorHome');
  const form = dialog.querySelector('form');
  const actions = element('div', 'actions');
  const create = async orientation => {
    const project = {
      version: 2, name: 'Proyecto sin título', tracks: [makeTrack('video', 'Vídeo 1')], assets: [], clips: [],
      output: {
        exportOrientation: orientation, exportResolution: '1080', exportFit: orientation === 'portrait' ? 'cover' : 'contain',
        exportFrameRate: 'auto', exportWidth: '1920', exportHeight: '1080',
      },
    };
    if (await openProject({ text: async () => JSON.stringify(project) }, false, false) && dialog.open) dialog.close();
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
  form.append(actions, element('h3', '', 'Proyectos recientes'),
    element('p', 'hint', 'Selecciona un proyecto reciente y elige su archivo JSON o ZIP para abrir la versión actual.'));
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
        const filename = item.filename || safeLocalFilename((item.name.trim() || 'Proyecto') + '.json');
        notice('Selecciona el archivo original «' + filename + '» para abrir la versión actual.');
        $('open').click();
      }, 'Buscar archivo del proyecto «' + item.name + '»'));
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
