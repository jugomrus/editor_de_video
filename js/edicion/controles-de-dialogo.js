'use strict';

function makeEditorDialog(title, { persistent = false, titleId = 'dialog-' + id() } = {}) {
  const dialog = element('dialog', 'editorDialog');
  const form = element('form');
  const heading = element('h2', '', title);
  heading.id = titleId;
  dialog.setAttribute('aria-labelledby', heading.id);
  form.append(heading);
  dialog.append(form);
  document.body.append(dialog);
  if (!persistent) dialog.addEventListener('close', () => dialog.remove(), { once: true });
  return dialog;
}

for (const button of document.querySelectorAll('.menuButton')) {
  const menu = $(button.getAttribute('popovertarget'));
  const place = () => {
    if (!menu.matches(':popover-open')) return;
    const rect = button.getBoundingClientRect();
    const roomBelow = innerHeight - rect.bottom - 12;
    const roomAbove = rect.top - 12;
    const above = menu.scrollHeight > roomBelow && roomAbove > roomBelow;
    menu.style.maxHeight = Math.max(40, above ? roomAbove : roomBelow) + 'px';
    menu.style.left = Math.max(8, Math.min(rect.left, innerWidth - menu.offsetWidth - 8)) + 'px';
    menu.style.top = Math.max(8, above ? rect.top - menu.offsetHeight - 4 : rect.bottom + 4) + 'px';
  };
  menu.addEventListener('toggle', place);
  menu.addEventListener('click', event => {
    if (event.target.closest('button')) menu.hidePopover();
  });
  addEventListener('resize', place);
  addEventListener('scroll', place, true);
}

function filePicker(input) {
  const container = input.closest('.filePicker');
  const label = container.querySelector('span');
  container.querySelector('button').onclick = () => input.click();
  const show = file => { label.textContent = file?.name ?? 'Ningún archivo seleccionado'; };
  input.addEventListener('change', () => show(input.files[0]));
  return show;
}

function colorEditor(container, title, fallback, changed) {
  const label = element('span', '', title);
  const controls = element('div', 'actions');
  const add = makeButton('＋', () => { values.push(fallback); draw(); changed(); });
  const remove = makeButton('−', () => { values.pop(); draw(); changed(); });
  add.type = remove.type = 'button';
  add.setAttribute('aria-label', 'Añadir color');
  remove.setAttribute('aria-label', 'Quitar último color');
  container.append(label, controls);
  let values = [], min = 1, max = 1;
  function draw() {
    controls.replaceChildren();
    values.slice(0, max).forEach((value, index) => {
      const input = element('input');
      input.type = 'color';
      input.value = validColor(value) ? value : fallback;
      input.setAttribute('aria-label', title + ' ' + (index + 1));
      input.oninput = () => { values[index] = input.value; input.title = input.value; changed(); };
      input.title = value;
      controls.append(input);
      if (!validColor(value)) controls.append(element('small', '', value));
    });
    if (max > 1) {
      add.disabled = values.length >= max;
      remove.disabled = values.length <= min;
      controls.append(add, remove);
    }
  }
  return {
    set(colors) { values = [...colors]; draw(); },
    limits(nextMin, nextMax) {
      if (min === nextMin && max === nextMax) return;
      min = nextMin;
      max = nextMax;
      while (values.length < min) values.push('#3d85c6');
      draw();
    },
    read: () => values.slice(0, max),
  };
}

function rowEditor(container, columns, options) {
  const scroll = element('div', 'rowScroll');
  const table = element('table');
  table.setAttribute('aria-label', options.label);
  const headings = table.createTHead().insertRow();
  for (const column of columns) headings.append(element('th', column.className ?? '', column.label));
  headings.append(element('th', '', ''));
  const body = table.createTBody();
  const pageSize = options.pageSize ?? options.max;
  let pages = [[]], pageIndex = 0;
  const add = makeButton('＋ ' + options.addLabel, () => {
    const row = append(options.newRow(readPage()));
    updateButtons();
    options.changed?.();
    row.querySelector('input,textarea').focus();
  });
  add.type = 'button';
  scroll.append(table);
  const previous = makeButton('‹ Anterior', () => turnPage(-1));
  const next = makeButton('Siguiente ›', () => turnPage(1));
  const pageLabel = element('span', 'hint');
  pageLabel.setAttribute('aria-live', 'polite');
  previous.type = next.type = 'button';
  const toolbar = element('div', 'actions');
  toolbar.append(add);
  if (options.pageSize) toolbar.append(previous, pageLabel, next);
  container.append(scroll, toolbar);
  function readRow(row) {
    return Array.from(row.querySelectorAll('input,textarea'), control => control.value);
  }
  function readPage() { return Array.from(body.rows, readRow); }
  function read() { return pages.flatMap((values, index) => index === pageIndex ? readPage() : values); }
  function updateButtons() {
    const total = pages.reduce((count, values, index) => count + (index === pageIndex ? body.rows.length : values.length), 0);
    add.disabled = total >= options.max;
    previous.disabled = pageIndex === 0;
    next.disabled = pageIndex === pages.length - 1;
    pageLabel.textContent = 'Página ' + (pageIndex + 1) + ' de ' + pages.length;
  }
  function showPage() {
    body.replaceChildren();
    for (const values of pages[pageIndex]) append(values);
    updateButtons();
    scroll.scrollTop = 0;
  }
  function turnPage(direction) {
    pages[pageIndex] = readPage();
    pageIndex += direction;
    showPage();
  }
  function append(values) {
    const row = body.insertRow();
    columns.forEach(({ label, multiline, decimal, maxLength }, index) => {
      const control = element(multiline ? 'textarea' : 'input');
      control.value = values[index];
      control.setAttribute('aria-label', label);
      if (multiline) control.rows = 1;
      if (decimal) control.inputMode = 'decimal';
      if (maxLength) control.maxLength = maxLength;
      row.insertCell().append(control);
    });
    const remove = makeButton('−', () => { row.remove(); updateButtons(); options.changed?.(); });
    remove.type = 'button';
    remove.setAttribute('aria-label', options.removeLabel);
    row.insertCell().append(remove);
    if (options.select) {
      row.dataset.subtitleRow = '';
      const select = event => {
        if (event.target === remove) return;
        body.querySelector('.currentRow')?.classList.remove('currentRow');
        row.classList.add('currentRow');
        options.select(readRow(row));
      };
      row.addEventListener('click', select);
      row.addEventListener('focusin', event => {
        if (!row.classList.contains('currentRow')) select(event);
      });
    }
    return row;
  }
  return {
    read,
    set(rows) {
      if (rows.length > options.max) throw new Error('Se admiten hasta ' + options.max + ' filas.');
      pages = [];
      for (let start = 0; start < rows.length; start += pageSize) pages.push(rows.slice(start, start + pageSize));
      if (!pages.length) pages.push([]);
      pageIndex = 0;
      showPage();
    },
  };
}
