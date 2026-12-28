// Device-sized mockups for checking the project's cover, title and layout.
import { formatDuration, escapeHtml } from '/shared/format.mjs';

export const DEVICES = {
  desktop: { label: 'Desktop', w: 1440, h: 900 },
  tablet: { label: 'Tablet', w: 820, h: 1180 },
  phone: { label: 'Phone', w: 390, h: 844 },
  tv: { label: 'TV', w: 1920, h: 1080 },
};
export const SURFACES = {
  home: { label: 'Grid' },
  search: { label: 'List' },
  watch: { label: 'Compact' },
  channel: { label: 'Profile' },
};

const esc = escapeHtml;
let uid = 0;

// ---------- colour-blindness matrices (feColorMatrix, sRGB) ----------
const VISION = {
  protanopia: '0.567 0.433 0 0 0  0.558 0.442 0 0 0  0 0.242 0.758 0 0  0 0 0 1 0',
  deuteranopia: '0.625 0.375 0 0 0  0.7 0.3 0 0 0  0 0.3 0.7 0 0  0 0 0 1 0',
  tritanopia: '0.95 0.05 0 0 0  0 0.433 0.567 0 0  0 0.475 0.525 0 0  0 0 0 1 0',
};
const DEFAULT_EFFECTS = { grayscale: false, blur: 0, vision: 'none', highlight: false, safeZones: false, guides: 'off' };
/**
 * Guide lines over a thumbnail: '4' = 2x2, '9' = 3x3 (rule of thirds), else none. Each line
 * is drawn twice, dark and wide under light and thin, so it shows on any image; the width stays the same at every size.
 */
export function guidesSvg(guides) {
  const k = String(guides) === '9' ? 3 : String(guides) === '4' ? 2 : 0;
  if (!k) return '';
  let d = '';
  for (let i = 1; i < k; i++) { const p = +(100 * i / k).toFixed(3); d += `M${p} 0V100M0 ${p}H100`; }
  return `<svg class="thumb-guides g${k * k}" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false"><path class="g-edge" d="${d}"/><path class="g-line" d="${d}"/></svg>`;
}
function effectsOf(e) { return { ...DEFAULT_EFFECTS, ...(e || {}) }; }
function filterDefs(id, e) {
  const m = VISION[e.vision];
  if (!m) return '';
  return `<svg class="mock-defs" width="0" height="0" aria-hidden="true" focusable="false"><filter id="${id}" color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values="${m}"/></filter></svg>`;
}
function filterCss(id, e) {
  const f = [];
  if (e.grayscale) f.push('grayscale(1)');
  const b = Number(e.blur);
  if (b > 0 && isFinite(b)) f.push(`blur(${b}px)`);
  if (VISION[e.vision]) f.push(`url(#${id})`);
  return f.join(' ');
}

const firstLetter = (name) => (Array.from(String(name || '?').trim())[0] || '?').toUpperCase();
function avatar(name, url, size) {
  const st = `width:${size}px;height:${size}px`;
  if (url) return `<span class="mock-av" style="${st}"><img src="${esc(url)}" alt="" loading="lazy" decoding="async"></span>`;
  return `<span class="mock-av mock-av-letter" style="${st};font-size:${Math.round(size * 0.48)}px">${esc(firstLetter(name))}</span>`;
}
const vAvatar = (v, size) => avatar(v.channelName, v.channelAvatarUrl, size);

function withDraft(list, draft, slot) {
  const arr = (list || []).filter((v) => v && v !== draft && !(draft && v.id != null && v.id === draft.id && v.isDraft));
  if (!draft) return arr;
  const i = Math.max(0, Math.min(arr.length, (Math.floor(Number(slot)) || 1) - 1));
  arr.splice(i, 0, draft);
  return arr;
}
const vLink = v => v.id != null && !v.isDraft ? ' data-vid="' + esc(v.id) + '"' : '';
const draftCls = (v, ctx) => (v.isDraft ? ' mock-draft' + (ctx.e.highlight ? ' mock-hl' : '') : '');

// ---------- card parts ----------
function coverStyle(v){
  if(!v?.isDraft || !/^\d+ \/ \d+$/.test(v.coverRatio)) return '';
  const [w,h]=v.coverRatio.split('/').map(Number);
  return ' style="aspect-ratio:'+v.coverRatio+(h>=w?';max-width:'+Math.round(420*w/h)+'px;margin-inline:auto':'')+'"';
}
function thumb(v, ctx, hover = true) {
  const dur = formatDuration(v.durationSec);
  let h = v.thumbUrl ? `<img ${v.isDraft ? 'style="object-fit:contain"' : ''} src="${esc(v.thumbUrl)}" alt="" loading="lazy" decoding="async">` : '';
  if (v.isDraft) h += guidesSvg(ctx.e.guides);   // under the duration, the tag and the covered areas
  if (dur) h += `<span class="mock-dur">${esc(dur)}</span>`;
  if (v.isDraft) {
    if (ctx.e.highlight) h += '<span class="mock-tag">YOUR VIDEO</span>';
    if (ctx.e.safeZones) {
      h += '<span class="mock-sz mock-sz-dur"><i>duration</i></span>';
      if (hover && ctx.hover) h += '<span class="mock-sz mock-sz-hover"><i>hover</i></span>';
    }
  }
  return `<div class="mock-thumb"${coverStyle(v)}>${h}</div>`;
}
const title = (v, tag = 'h3') => `<${tag} class="mock-title">${esc(v.title || '')}</${tag}>`;
function card(v, ctx, style = 'rich') {
  const identity = v.channelName ? '<div class="mock-sub">' + esc(v.channelName) + '</div>' : '';
  const description = style === 'srow' && v.description ? '<div class="mock-desc">' + esc(v.description) + '</div>' : '';
  const avatar = (style === 'rich' || style === 'pcard') && v.channelName ? vAvatar(v, 32) : '';
  const details = '<div class="mock-info">' + title(v) + identity + description + '</div>';
  return '<div class="mock-card mock-' + style + draftCls(v, ctx) + '"' + vLink(v) + '>' + thumb(v, ctx) +
    (style === 'pcard' || style === 'rich' ? '<div class="mock-det">' + avatar + details + '</div>' : details) + '</div>';
}
function screen(o, ctx) {
  const profile = o.surface === 'channel';
  const mode = o.surface === 'watch' ? 'ccard' : o.surface === 'search' ? 'srow'
    : o.device === 'tv' ? 'tcard' : o.device === 'phone' ? 'pcard' : 'rich';
  const cards = withDraft(o.videos, o.draft, profile ? 1 : o.slot).map(v => card(v, ctx, mode));
  const heading = profile ? o.channel?.name || 'Project profile' : o.videos.length ? 'Project library' : 'Project preview';
  const banner = profile && o.channel?.bannerUrl ? '<img class="mock-banner" src="' + esc(o.channel.bannerUrl) + '" alt="">' : '';
  const handle = profile && o.channel?.handle ? '<small>' + esc(o.channel.handle) + '</small>' : '';
  return '<div class="mock-scroll">' + banner + '<div class="mock-heading">' + esc(heading) + handle +
    '</div><div class="mock-list mock-list-' + mode + (cards.length === 1 ? ' mock-only' : '') + '">' + cards.join('') + '</div></div>';
}

function normalize(o) {
  const device = DEVICES[o.device] ? o.device : 'desktop';
  const surface = SURFACES[o.surface] ? o.surface : 'home';
  const theme = (o.theme === 'light' ? 'light' : 'dark');
  const draft = o.draft ? { ...o.draft, isDraft: true } : null;
  return { ...o, device, surface, theme, draft, videos: o.videos || [], e: effectsOf(o.effects) };
}

export function renderPreview(host, opts = {}) {
  const id = 'mockf' + (++uid);
  const el = document.createElement('div');
  el.className = 'mock mock-frame';
  let cur = { scale: 'fit', ...opts };
  let lastKey = '';
  let ro = null;
  let raf = 0;

  function fit() {
    const dev = el.firstElementChild;
    if (!dev) return;
    const w = dev.offsetWidth, h = dev.offsetHeight;
    let s = cur.scale;
    if (s === 'contain') {
      // as large as the host allows in both directions, never above real size
      const hw = host.clientWidth, hh = host.clientHeight;
      s = Math.min(1, hw > 0 ? hw / w : 1, hh > 120 ? hh / h : 1);
    } else if (s === 'fit' || s == null || !(Number(s) > 0)) {
      const hw = host.clientWidth;
      s = hw > 0 ? Math.min(1, hw / w) : 1;
    } else s = Number(s);
    dev.style.transform = `scale(${s})`;
    el.style.setProperty('--mock-inv', String(s > 0 ? 1 / s : 1));   // guide lines keep one screen pixel at any zoom
    el.style.width = Math.floor(w * s) + 'px';
    el.style.height = Math.floor(h * s) + 'px';
  }

  // ---------- grab a card and drop it on another card: it takes that place ----------
  // The draft: `onMove(position)` gets its new 1-based place in the list. Any other video: `onReorder({ id, target })` gets its id and the id of the card it was dropped on ('draft' for ours).
  let drag = null;
  const movable = (o) => typeof o.onMove === 'function' && o.surface !== 'channel';   // profile view pins the draft first
  const reorderable = (o) => typeof o.onReorder === 'function' && o.surface !== 'channel';
  const listOf = (card) => [...card.parentElement.children].filter((c) => c.classList.contains('mock-card'));
  const scaleNow = () => { const dev = el.firstElementChild; return dev && dev.offsetWidth ? dev.getBoundingClientRect().width / dev.offsetWidth : 1; };
  function dragMove(ev) {
    if (!drag) return;
    if (ev) { drag.px = ev.clientX; drag.py = ev.clientY; }
    const dx = drag.px - drag.x, dy = drag.py - drag.y;
    if (!drag.on) {
      if (Math.hypot(dx, dy) < 6) return;
      drag.on = true; drag.card.classList.add('mock-dragging'); el.classList.add('mock-drag-on');
      drag.timer = setInterval(dragScroll, 16);
    }
    const s = scaleNow(), sc = drag.scroll;
    drag.card.style.transform = `translate(${dx / s}px, ${dy / s + (sc ? sc.scrollTop - drag.scroll0 : 0)}px)`;
    const under = document.elementFromPoint(drag.px, drag.py)?.closest?.('.mock-card') || null;
    const over = under && under !== drag.card && under.parentElement === drag.card.parentElement ? under : null;
    if (over !== drag.over) { drag.over?.classList.remove('mock-drop'); over?.classList.add('mock-drop'); drag.over = over; }
  }
  /** Near the top or bottom edge of the page the list scrolls, so the card can be taken further than what is on screen. */
  function dragScroll() {
    const sc = drag?.scroll; if (!sc) return;
    const r = sc.getBoundingClientRect(), edge = Math.min(70, r.height / 4);
    const speed = drag.py < r.top + edge ? -(r.top + edge - drag.py) : drag.py > r.bottom - edge ? drag.py - (r.bottom - edge) : 0;
    if (!speed) return;
    const before = sc.scrollTop; sc.scrollTop += Math.max(-18, Math.min(18, speed / 3));
    if (sc.scrollTop !== before) dragMove();
  }
  function dragEnd(ev, cancel) {
    const d = drag; drag = null;
    removeEventListener('pointermove', dragMove); removeEventListener('pointerup', dragEnd); removeEventListener('pointercancel', dragStop); removeEventListener('keydown', dragKey, true);
    if (!d) return;
    clearInterval(d.timer);
    d.card.classList.remove('mock-dragging'); d.card.style.transform = ''; el.classList.remove('mock-drag-on'); d.over?.classList.remove('mock-drop');
    if (!d.on || cancel || !d.over || !d.card.isConnected) return;
    if (!d.mine) return cur.onReorder({ id: d.card.dataset.vid, target: d.over.classList.contains('mock-draft') ? 'draft' : d.over.dataset.vid || null });
    cur.onMove((Number(d.card.parentElement.dataset.first) || 0) + listOf(d.card).indexOf(d.over) + 1);
  }
  const dragStop = (ev) => dragEnd(ev, true);
  const dragKey = (ev) => { if (ev.key === 'Escape') { ev.stopPropagation(); dragEnd(ev, true); } };
  el.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0 || drag) return;
    const card = ev.target.closest?.('.mock-card');
    if (!card || !el.contains(card) || listOf(card).length < 2) return;
    const mine = card.classList.contains('mock-draft'), o = normalize(cur);
    if (mine ? !movable(o) : !(reorderable(o) && card.dataset.vid)) return;
    const scroll = card.closest('.mock-scroll');
    drag = { card, mine, x: ev.clientX, y: ev.clientY, px: ev.clientX, py: ev.clientY, on: false, over: null, scroll, scroll0: scroll ? scroll.scrollTop : 0, timer: 0 };
    ev.preventDefault();   // no text selection and no native image drag while the card is held
    addEventListener('pointermove', dragMove); addEventListener('pointerup', dragEnd); addEventListener('pointercancel', dragStop); addEventListener('keydown', dragKey, true);
  });
  el.addEventListener('dragstart', (ev) => { if (ev.target.closest?.('.mock-card')) ev.preventDefault(); });

  function render() {
    if (drag) dragEnd(null, true);
    const o = normalize(cur);
    const D = DEVICES[o.device];
    const key = o.device + '/' + o.surface;
    const oldScroll = el.querySelector('.mock-scroll');
    const keep = key === lastKey && oldScroll ? oldScroll.scrollTop : null;
    const ctx = { e: o.e, hover: o.device === 'desktop' };
    const body = screen(o, ctx);
    el.dataset.theme = o.theme;
    el.dataset.device = o.device;
    const fcss = filterCss(id, o.e);
    el.innerHTML = `<div class="mock-device mock-dev-${o.device} mock-s-${o.surface}">${filterDefs(id, o.e)}<div class="mock-screen" style="width:${D.w}px;height:${D.h}px${fcss ? ';filter:' + fcss : ''}">${body}</div></div>`;
    const sc = el.querySelector('.mock-scroll');
    if (sc) {
      if (keep != null) sc.scrollTop = keep;
      else if (o.device === 'tv' && o.surface !== 'watch') {
        const f = sc.querySelector('.mock-draft');
        if (f && f.offsetTop + f.offsetHeight > sc.clientHeight - 40) sc.scrollTop = Math.max(0, f.offsetTop - 140);
      }
    }
    lastKey = key;
    el.classList.toggle('mock-movable', movable(o));
    if (movable(o)) el.querySelector('.mock-draft')?.setAttribute('title', 'Drag your video onto another one to take its place');
    fit();
  }

  host.replaceChildren(el);
  render();
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(fit); });
    ro.observe(host);
  }
  return {
    el,
    update(partial = {}) {
      const prevE = cur.effects;
      cur = { ...cur, ...partial };
      if (partial.effects) cur.effects = { ...effectsOf(prevE), ...partial.effects };
      render();
    },
    destroy() { if (drag) dragEnd(null, true); if (ro) ro.disconnect(); cancelAnimationFrame(raf); el.remove(); },
  };
}

const VARIANTS = {
  'home-desktop': { device: 'desktop', w: 373, card: (v, ctx) => card(v, ctx) },
  'home-phone': { device: 'phone', w: 390, card: (v, ctx) => card(v, ctx, 'pcard') },
  suggested: { device: 'desktop', w: 402, card: (v, ctx) => card(v, ctx, 'ccard') },
  'search-desktop': { device: 'desktop', w: 1096, card: (v, ctx) => card(v, ctx, 'srow') },
  tv: { device: 'tv', w: 420, card: (v, ctx) => card(v, ctx, 'tcard') },
};

export function renderCard(host, { variant = 'home-desktop', theme = 'dark', video, effects } = {}) {
  const V = VARIANTS[variant] || VARIANTS['home-desktop'];
  const e = effectsOf(effects);
  const id = 'mockf' + (++uid);
  const el = document.createElement('div');
  el.className = 'mock mock-cardview';
  el.dataset.theme = (theme === 'light' ? 'light' : 'dark');
  el.dataset.variant = variant;
  const v = video ? { ...video } : { title: '' };
  const fcss = filterCss(id, e);
  el.innerHTML = `${filterDefs(id, e)}<div class="mock-dev-${V.device} mock-solo mock-solo-${variant}" style="width:${V.w}px${fcss ? ';filter:' + fcss : ''}">${V.card(v, { e, hover: V.device === 'desktop' })}</div>`;
  if (host) host.appendChild(el);
  return el;
}

let measureHost = null;
const measureCache = new Map();
export function measureTitle({ variant = 'home-desktop', title: text = '' } = {}) {
  text = String(text ?? '');
  const key = variant + '\u0000' + text;
  if (measureCache.has(key)) return { ...measureCache.get(key) };
  if (!measureHost || !measureHost.isConnected) {
    measureHost = document.createElement('div');
    measureHost.setAttribute('aria-hidden', 'true');
    measureHost.style.cssText = 'position:fixed;left:-20000px;top:0;visibility:hidden;pointer-events:none;contain:layout style;';
    document.body.appendChild(measureHost);
  }
  const el = renderCard(measureHost, { variant, theme: 'dark', video: { id: 'measure', title: text, thumbUrl: null, channelName: 'Profile', channelAvatarUrl: null, durationSec: null } });
  const t = el.querySelector('.mock-title');
  t.classList.add('mock-measure');
  const lh = parseFloat(getComputedStyle(t).lineHeight) || 20;
  const linesOf = (s) => { t.textContent = s; return s ? Math.max(1, Math.round(t.getBoundingClientRect().height / lh)) : 0; };
  const full = linesOf(text);
  let res;
  if (full <= 2) res = { truncated: false, visibleText: text, lines: full, fullLines: full };
  else {
    const chars = Array.from(text);
    let lo = 0, hi = chars.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (linesOf(chars.slice(0, mid).join('').trimEnd() + '…') <= 2) lo = mid; else hi = mid - 1;
    }
    res = { truncated: true, visibleText: chars.slice(0, lo).join('').trimEnd(), lines: 2, fullLines: full };
  }
  el.remove();
  if (measureCache.size > 500) measureCache.clear();
  measureCache.set(key, res);
  return { ...res };
}
