import { videoFormats } from '/shared/format.mjs';
// Small DOM toolkit for the app (no framework).

/** h('div.card', { onclick }, child, 'text', [more]) -> element. Falsy children are skipped. */
export function h(spec, attrs, ...children) {
  if (attrs != null && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) { children.unshift(attrs); attrs = null; }
  const [tag, ...classes] = spec.split('.');
  const el = document.createElement(tag || 'div');
  if (classes.length) el.className = classes.join(' ');
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className += (el.className ? ' ' : '') + value;
    else if (key === 'style' && typeof value === 'object') Object.assign(el.style, value);
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key in el && key !== 'list' && typeof value !== 'string') el[key] = value;
    else if (key === 'value') el.value = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  append(el, children);
  // an icon-only button or link is named by its tooltip for screen readers too
  if ((tag === 'button' || tag === 'a') && el.title && !el.hasAttribute('aria-label') && !el.textContent.trim()) el.setAttribute('aria-label', el.title.split('\n')[0]);
  return el;
}
export function append(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false || child === '') continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}
export const clear = (el) => { el.replaceChildren(); return el; };
export const mount = (el, ...children) => append(clear(el), children);

const ICONS = {
  expand: 'M4 9V4h5 M20 9V4h-5 M4 15v5h5 M20 15v5h-5', menu: 'M4 6h16 M4 12h16 M4 18h16',
  spark: 'M12 2l1.8 5.4L19 9l-5.2 1.6L12 16l-1.8-5.4L5 9l5.2-1.6z M19 15l.9 2.6 2.6.9-2.6.9L19 22l-.9-2.6-2.6-.9 2.6-.9z',
  check: 'M5 12.5l4.5 4.5L19 7.5', warn: 'M12 3l10 18H2z M12 10v5 M12 18v.5', x: 'M6 6l12 12 M18 6L6 18', info: 'M12 3a9 9 0 100 18 9 9 0 000-18z M12 11v6 M12 7.5v.5',
  plus: 'M12 5v14 M5 12h14', copy: 'M9 9h10v11H9z M5 15V4h10', gear: 'M12 8.5a3.5 3.5 0 100 7 3.5 3.5 0 000-7z M4 12h2 M18 12h2 M12 4v2 M12 18v2 M6.3 6.3l1.4 1.4 M16.3 16.3l1.4 1.4 M6.3 17.7l1.4-1.4 M16.3 7.7l1.4-1.4',
  chevron: 'M6 9l6 6 6-6', folder: 'M3 6h6l2 2h10v11H3z', search: 'M11 4a7 7 0 100 14 7 7 0 000-14z M16 16l5 5', trash: 'M5 7h14 M9 7V4h6v3 M7 7l1 13h8l1-13',
  star: 'M12 3l2.7 5.6 6.3.9-4.5 4.4 1 6.1L12 17l-5.5 3 1-6.1L3 9.5l6.3-.9z', download: 'M12 4v11 M7 11l5 5 5-5 M5 20h14', shuffle: 'M4 7h3l10 10h3 M4 17h3l3-3 M14 10l3-3h3 M18 5l2 2-2 2 M18 15l2 2-2 2',
  bulb: 'M9 18h6 M10 21h4 M12 3a6 6 0 00-3.5 10.9V16h7v-2.1A6 6 0 0012 3z', image: 'M4 5h16v14H4z M4 15l4-4 4 4 3-3 5 5 M15 9.5v.01', eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z M12 9a3 3 0 100 6 3 3 0 000-6z',
  list: 'M8 6h12 M8 12h12 M8 18h12 M4 6v.01 M4 12v.01 M4 18v.01', rocket: 'M12 2c4 2 6 6 6 10l-2 4H8l-2-4c0-4 2-8 6-10z M9 20l3 2 3-2 M12 8.5a1.5 1.5 0 100 3 1.5 1.5 0 000-3z', link: 'M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1 M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1',
  plug: 'M9 3v5 M15 3v5 M6 8h12v3a6 6 0 01-12 0z M12 17v4', undo: 'M8 5L4 9l4 4 M4 9h10a5 5 0 010 10h-3',
  history: 'M3.5 12a8.5 8.5 0 1 0 2.5-6 M3 4v4h4 M12 8v4.5l3 2', doc: 'M6 3h8l4 4v14H6z M14 3v4h4 M9 12h6 M9 16h6',
  power: 'M12 3v8 M6.4 6.9a8 8 0 1 0 11.2 0', dots: 'M5 12v.01 M12 12v.01 M19 12v.01', refresh: 'M21 4v6h-6 M19.5 15a8 8 0 11-1.9-8.3L21 10', edit: 'M4 20h4l11-11-4-4L4 16z M13.5 6.5l4 4',
  home: 'M3 11.5L12 4l9 7.5 M5.5 9.5V20h13V9.5 M10 20v-6h4v6',
  external: 'M14 4h6v6 M20 4l-9 9 M18 14v6H4V6h6',
};
/** An icon; with `tip` it is a status icon that explains itself on hover (an SVG <title>). */
export function icon(name, size = 16, tip) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', size); svg.setAttribute('height', size);
  svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round'); svg.setAttribute('aria-hidden', 'true'); svg.classList.add('icon');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name] || ICONS.info); svg.append(path);
  if (tip) { const t = document.createElementNS('http://www.w3.org/2000/svg', 'title'); t.textContent = tip; svg.prepend(t); }
  return svg;
}
export const btn = (label, onclick, { kind = '', ic, title, disabled } = {}) => h('button.btn' + (kind ? '.' + kind.split(' ').join('.') : ''), { type: 'button', onclick, title, disabled }, ic && icon(ic), label);

export function debounce(fn, ms) {
  let t; const wrapped = (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  wrapped.flush = (...args) => { clearTimeout(t); fn(...args); };
  return wrapped;
}

let toastHost;
export function toast(message, kind = 'ok', ms = 3200) {
  if (!toastHost) { toastHost = h('div.toasts', { role: 'status', 'aria-live': 'polite' }); document.body.append(toastHost); }
  const el = h('div.toast.' + kind, icon(kind === 'bad' ? 'warn' : kind === 'info' ? 'info' : 'check'), h('span', message));
  toastHost.append(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 250); }, kind === 'bad' ? ms * 2 : ms);
}
export async function copyText(text, what = 'Copied') {
  try { await navigator.clipboard.writeText(text); }
  catch { const ta = h('textarea', { value: text, style: { position: 'fixed', opacity: 0 } }); document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove(); }
  toast(what);
}
export function download(filename, content, type = 'text/plain;charset=utf-8') {
  const url = URL.createObjectURL(content instanceof Blob ? content : new Blob([content], { type }));
  const a = h('a', { href: url, download: filename }); document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** Modal dialog or right-hand drawer. Returns { el, body, close }. Escape and the backdrop close it. */
export function dialog({ title, wide = false, drawer = false, onClose } = {}, ...content) {
  const body = h('div.dialog-body');
  const close = () => { document.removeEventListener('keydown', onKey); back.remove(); onClose?.(); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const panel = h('div.dialog' + (wide ? '.wide' : '') + (drawer ? '.drawer' : ''), { role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('header.dialog-head', h('h2', title), h('button.icon-btn', { type: 'button', onclick: close, title: 'Close (Esc)', 'aria-label': 'Close' }, icon('x', 18))), body);
  const back = h('div.backdrop' + (drawer ? '.side' : ''), { onmousedown: (e) => { if (e.target === back) close(); } }, panel);
  append(body, content);
  document.body.append(back); document.addEventListener('keydown', onKey);
  (panel.querySelector('input,textarea,select,button.btn') || panel).focus?.();
  return { el: panel, body, close };
}

/** In-app replacement for confirm(): resolves true when the user agrees. */
export function confirmDialog(message, { title = 'Are you sure?', ok = 'Yes', danger = false } = {}) {
  return new Promise((resolve) => {
    let answer = false;
    const d = dialog({ title, onClose: () => resolve(answer) }, h('p', message),
      h('div.dialog-actions', h('span.spacer'), btn('Cancel', () => d.close(), { kind: 'ghost' }), btn(ok, () => { answer = true; d.close(); }, { kind: danger ? 'danger solid' : 'primary' })));
  });
}
/** In-app replacement for prompt(): resolves the text, or null when cancelled. */
export function promptDialog(title, label, value = '', { ok = 'Save', maxLength = 120 } = {}) {
  return new Promise((resolve) => {
    let answer = null;
    const input = h('input', { type: 'text', value, maxLength });
    const done = () => { answer = input.value.trim() || null; d.close(); };
    const d = dialog({ title, onClose: () => resolve(answer) }, h('form.form', { onsubmit: (e) => { e.preventDefault(); done(); } }, field(label, input),
      h('div.dialog-actions', h('span.spacer'), btn('Cancel', () => d.close(), { kind: 'ghost' }), btn(ok, done, { kind: 'primary' }))));
    input.select();
  });
}
/** A normal-looking button that opens the file picker and shows the chosen file's name. */
export function filePick(accept, onFile, label = 'Choose image…') {
  const name = h('span.muted.file-name', 'No file chosen');
  const input = h('input', { type: 'file', accept, hidden: true, onchange: (e) => { const f = e.target.files[0]; if (f) { name.textContent = f.name; onFile(f); } } });
  return h('span.file-pick', btn(label, () => input.click(), { ic: 'image', kind: 'small' }), name, input);
}

export const mac = /Mac|iPhone|iPad/.test(navigator.platform);
export const shortcut = text => mac ? text.replaceAll('Ctrl+Shift+', '⇧⌘').replaceAll('Ctrl+', '⌘').replaceAll('Shift+', '⇧').replaceAll('Alt+', '⌥') : text;

let closePopover;
export function dismissPopover() { closePopover?.(); }
addEventListener('hashchange', () => closePopover?.());
addEventListener('resize', () => closePopover?.());
/** Popover menu anchored under a button, or (`at`: {x, y}) a right-click menu at the pointer. */
export function popover(anchor, build, { at = null, onClose } = {}) {
  closePopover?.();
  const pop = h('div.popover');
  const close = () => {
    if (closePopover !== close) return;
    closePopover = null;
    pop.remove();
    document.removeEventListener('mousedown', outside, true);
    document.removeEventListener('keydown', esc);
    removeEventListener('scroll', close, true);
    removeEventListener('blur', close);
    onClose?.();
  };
  closePopover = close;
  // a right-click menu closes on any press outside it, its own card included
  const outside = (e) => { if (!pop.contains(e.target) && (at || !anchor.contains(e.target))) close(); };
  const esc = (e) => { if (e.key === 'Escape') close(); };
  append(pop, [build(close)]);
  document.body.append(pop);
  // Project and channel pickers are conventional lists of buttons too.
  if (anchor?.closest('#top') && !pop.querySelector('.command-menu')) {
    const choices = [...pop.querySelectorAll('button:enabled')];
    pop.onkeydown = e => {
      e.stopPropagation();
      if (e.key === 'Escape' || e.key === 'Tab') { close(); anchor.focus(); return; }
      if (!['ArrowUp','ArrowDown','Home','End'].includes(e.key)) return;
      e.preventDefault();
      const i = choices.indexOf(document.activeElement);
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? -1 : i + (e.key === 'ArrowUp' ? -1 : 1);
      choices[(next + choices.length) % choices.length]?.focus();
    };
    queueMicrotask(() => {
      const active = pop.querySelector('[aria-current=step]') || choices[0];
      active?.focus({ preventScroll: true });
      active?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  }
  if (at) {
    const top = at.y + pop.offsetHeight + 8 > innerHeight ? Math.max(8, at.y - pop.offsetHeight) : at.y;
    pop.style.top = top + 'px';
    pop.style.left = Math.max(8, Math.min(at.x, innerWidth - pop.offsetWidth - 8)) + 'px';
  } else {
    const r = anchor.getBoundingClientRect();
    pop.style.top = r.bottom + 6 + 'px';
    pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8)) + 'px';
    pop.style.maxHeight = innerHeight - r.bottom - 20 + 'px';
  }
  // Esc works at once. A press outside counts from the next moment on for a menu opened by a click; a right-click menu
  // opens after its own press, so for it every press outside counts at once.
  document.addEventListener('keydown', esc);
  const listen = () => {
    if (!pop.isConnected) return;
    document.addEventListener('mousedown', outside, true);
    addEventListener('blur', close);
    if (at) addEventListener('scroll', close, true);   // it would float away from its card
  };
  if (at) listen(); else setTimeout(listen);
  return close;
}

/** Segmented control. options: [[value, label]] */
export function segmented(options, value, onChange, { label } = {}) {
  const el = h('div.seg', { role: 'radiogroup', 'aria-label': label });
  for (const [val, text, title] of options) {
    el.append(h('button' + (val === value ? '.on' : ''), { type: 'button', role: 'radio', 'aria-checked': String(val === value), title, onclick: () => { if (val !== value) onChange(val); } }, text));
  }
  return el;
}

export const field = (label, control, hint) => h('label.field', h('span.label', label), control, hint && h('span.hint', hint));

const CHECK_TIP = { ok: 'Passed: nothing to do', info: 'A note: worth knowing, nothing is wrong', warn: 'A warning: worth fixing before you publish', bad: 'A problem: fix it before you publish' };
/** Checks list from shared/analyze.mjs results. */
export function checksList(checks, { onAction } = {}) {
  const order = { bad: 0, warn: 1, info: 2, ok: 3 };
  return h('ul.checks', [...checks].sort((a, b) => order[a.level] - order[b.level]).map((c) => h('li.' + c.level,
    icon(c.level === 'ok' ? 'check' : c.level === 'info' ? 'info' : 'warn', 15, CHECK_TIP[c.level] || CHECK_TIP.info),
    h('div', h('span.check-label', c.label),
      c.detail && h('p.check-detail', c.detail), c.action && onAction && h('button.link', { type: 'button', onclick: () => onAction(c.action) }, 'Fix it for me')))));
}

export function autoGrow(textarea) {
  const fit = () => { textarea.style.height = 'auto'; textarea.style.height = textarea.scrollHeight + 2 + 'px'; };
  textarea.addEventListener('input', fit); requestAnimationFrame(fit);
  return textarea;
}
export const timeAgo = (ts) => {
  const s = (Date.now() - (typeof ts === 'number' ? ts : Date.parse(ts))) / 1000;
  if (!isFinite(s)) return '';
  if (s < 60) return 'just now'; if (s < 3600) return Math.floor(s / 60) + ' min ago'; if (s < 86400) return Math.floor(s / 3600) + ' h ago';
  return Math.floor(s / 86400) + ' d ago';
};

export function formatPicker(initial=null){
  const options=h('div.format-options'), hint=h('p.muted',{'aria-live':'polite'});
  const formats=initial ? [{id:"keep",label:"Keep current size",width:initial.width,height:initial.height,shape:"Original",ratio:initial.width+" × "+initial.height},...videoFormats] : videoFormats;
  let current;
  function select(f){
    current=f;
    for(const [i,el] of [...options.children].entries()) el.setAttribute('aria-pressed',String(formats[i]===f));
    hint.textContent=f.id==='keep' ? 'The copy keeps its original frame size.' : f.shape+' · '+f.width+' × '+f.height+' px · '+f.ratio+' video and thumbnail';
  }
  for(const f of formats) options.append(h('button.format-choice',{type:'button',onclick:()=>select(f)},
    h('span.format-frame',{'aria-hidden':'true'},h('i',{style:{width:(32*Math.min(1,f.width/f.height))+'px',aspectRatio:f.width+' / '+f.height}})),
    h('span',h('b',f.label),h('small',f.ratio))));
  select(formats[0]);
  return {el:h('section.format-picker', h('strong','Frame size'), options, hint),
    value:()=>current.id==='keep'?{}:{videoFormat:current.id}};
}


export function saveAsDialog(doc,title) {
  return new Promise(resolve=>{
    const name=h('input',{type:'text',required:true,maxLength:100,value:(title||'Untitled').slice(0,95)+' copy'});
    const format=formatPicker(doc);
    const save=()=>{
      const value=name.value.trim();
      if(!value){name.focus();return;}
      resolve({name:value,...format.value()});
      d.close();
    };
    const d=dialog({title:'Save As',onClose:()=>resolve(null)},
      h('form.form',{onsubmit:e=>{e.preventDefault();save();}},
        field('New project name',name),format.el,
        h('p.muted','The copy keeps the full timeline. Check framing, titles and graphics after changing the shape.'),
        h('div.dialog-actions',btn('Cancel',()=>d.close()),btn('Save As',save,{kind:'primary'}))));
    name.select();
  });
}
