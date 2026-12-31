// Layout simulations of YouTube on each device, drawn here (not captures), to judge a cover and title where viewers meet them.
import { formatDuration, escapeHtml } from '/shared/format.mjs';

export const DEVICES = {
  desktop: { label: 'Desktop', w: 1920, h: 1080 },
  tablet: { label: 'Tablet', w: 1180, h: 820 },
  phone: { label: 'Phone', w: 390, h: 844 },
  tv: { label: 'TV', w: 1920, h: 1080 },
};
export const SURFACES = {
  home: { label: 'Home' },
  search: { label: 'Search' },
  watch: { label: 'Suggested' },
  channel: { label: 'Channel' },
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

// ---------- icons (24 x 24, drawn as lines) ----------
const PATHS = {
  menu: 'M3 6h18M3 12h18M3 18h18', search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13M15.2 15.2 21 21', back: 'M20 12H4M11 5l-7 7 7 7',
  mic: 'M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21', plus: 'M12 5v14M5 12h14',
  bell: 'M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15zM10 20.5a2 2 0 0 0 4 0', cast: 'M3 8V5h18v14h-7M3 12a7 7 0 0 1 7 7M3 15.5A3.5 3.5 0 0 1 6.5 19M3 19h.01',
  home: 'M4 10.5 12 4l8 6.5V20h-5.5v-6h-5v6H4z', shorts: 'M15.5 3.6 7 8.2a3.4 3.4 0 0 0 .5 6.2l1 .4-1.2.6a3.3 3.3 0 0 0 3.2 5.8l7.8-4.4a3.4 3.4 0 0 0-.6-6.2l-1-.4 1.6-.8a3.3 3.3 0 0 0-2.8-5.8M10.3 9.4v5.2l4.4-2.6z',
  subs: 'M4 9.5h16V20H4zM6 6.5h12M8 3.5h8M10.3 12v5.5l4.6-2.75z', you: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17M12 7a2.8 2.8 0 1 0 0 5.6A2.8 2.8 0 0 0 12 7M6.3 18.2a6 6 0 0 1 11.4 0',
  history: 'M4 5v4h4M4.6 9a8 8 0 1 1-.6 4M12 8v4.5l3 2', list: 'M4 6h16M4 11h16M4 16h8M15.5 14v6l4.5-3z', video: 'M4 5h16v14H4zM10 9v6l5-3z', clock: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17M12 7.5V12l3.5 2',
  like: 'M7 10.5 11.5 3c1.8 0 2.6 1.3 2.2 3l-.8 3.5H19a1.8 1.8 0 0 1 1.7 2.3l-1.9 6.7a2 2 0 0 1-1.9 1.5H7zM3.5 10.5H7V20H3.5z', share: 'M13.5 5v4C7 9.500 4 13.500 3 19c2.500-3.700 5.500-5 10.500-5v4.200L21 11.500z',
  save: 'M6 4h12v16.500l-6-4.500-6 4.500z', trending: 'M12 3c1 4 5.500 5.500 5.500 10.500a5.500 5.500 0 0 1-11 0c0-2 1-3.500 2-4.500.300 1.500 1 2.300 2 2.500C10 8.500 10.500 5.500 12 3', game: 'M7 8h10a4 4 0 0 1 4 4.500l-.6 4a2.300 2.300 0 0 1-4.200 1L15 15.500H9l-1.200 2a2.300 2.300 0 0 1-4.200-1l-.6-4A4 4 0 0 1 7 8M8 10.500v3M6.500 12h3M15.500 12h.01M17.500 11h.01', music: 'M9.500 18V5.500L18 4v11.500M9.500 18a2.500 2.500 0 1 1-5 0 2.500 2.500 0 0 1 5 0M18 15.500a2.500 2.500 0 1 1-5 0 2.500 2.500 0 0 1 5 0',
  gear: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6M12 3v3M12 18v3M3 12h3M18 12h3M5.600 5.600l2.200 2.200M16.200 16.200l2.200 2.200M18.400 5.600l-2.200 2.200M7.800 16.200l-2.200 2.200', filter: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 4.500v5M8 14.500v5',
};
const ico = (name, size = 24) => `<svg class="mock-i" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><path d="${PATHS[name]}"/></svg>`;
const kebab = '<svg class="mock-kebab" width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="5.500" r="1.500"/><circle cx="12" cy="12" r="1.500"/><circle cx="12" cy="18.500" r="1.500"/></svg>';
const logo = '<span class="mock-logo" data-go="home"><svg width="29" height="20" viewBox="0 0 29 20" aria-hidden="true"><rect width="29" height="20" rx="5.500" fill="#f03"/><path d="M11.600 5.700v8.600L19 10z" fill="#fff"/></svg><b>YouTube</b></span>';
const tick = '<svg class="mock-tick" width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path fill-rule="evenodd" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20m-1.800 15-4.700-4.700 1.600-1.600 3.100 3.100 6.700-6.700 1.600 1.600z"/></svg>';

// The page and its title measurements need YouTube's font; it comes with the app, so this takes no time.
if (typeof document !== 'undefined' && document.fonts) await Promise.all([400, 500, 700].map((w) => document.fonts.load(`${w} 16px Roboto`))).catch(() => {});

// ---------- cards ----------
/** "534K views" as YouTube's Home and Channel pages show it: a play mark and the number. */
function counts(v) {
  if (!v.views && !v.age) return esc(v.stats || '');
  const n = /^\d[\d.,]*(?:\s?(?:[KMB]|mil|mill\.|Mio\.|Mrd\.))?(?=\s|$)/i.exec(v.views || '');
  return `<span class="mock-views">${n ? '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.500 1.700v8.600L10 6z"/></svg>' + esc(n[0]) : esc(v.views || '')}</span>${v.age ? `<span class="mock-age">${esc(v.age)}</span>` : ''}`;
}
const channelLine = (v) => (v.channelName ? esc(v.channelName) + (v.verified ? tick : '') : '');
function card(v, ctx, style = 'rich') {
  const name = channelLine(v), stats = esc(v.stats || ''), sub = (html, cls = '') => (html ? `<div class="mock-sub${cls}">${html}</div>` : '');
  let body;
  if (style === 'srow') body = `<div class="mock-info">${title(v)}${sub(stats)}${name ? `<div class="mock-by">${vAvatar(v, 24)}${sub(name)}</div>` : ''}${v.description ? `<div class="mock-desc">${esc(v.description)}</div>` : ''}</div>${kebab}`;
  else if (style === 'pcard') body = `<div class="mock-det">${vAvatar(v, 36)}<div class="mock-info">${title(v)}${sub([name, stats].filter(Boolean).join(' · '))}</div>${kebab}</div>`;
  else if (style === 'rich') body = `<div class="mock-det">${vAvatar(v, 36)}<div class="mock-info">${title(v)}${sub(`<span>${name}</span>` + counts(v), ' mock-counts')}</div>${kebab}</div>`;
  else if (style === 'own') body = `<div class="mock-det"><div class="mock-info">${title(v)}${sub(counts(v), ' mock-counts')}</div>${kebab}</div>`;
  else body = `<div class="mock-info">${title(v)}${sub(name)}${sub(stats)}</div>${style === 'ccard' ? kebab : ''}`;
  return `<div class="mock-card mock-${style === 'own' ? 'rich mock-own' : style}${draftCls(v, ctx)}"${vLink(v)}>${thumb(v, ctx)}${body}</div>`;
}
const cards = (list, ctx, style) => `<div class="mock-list mock-list-${style === 'own' ? 'rich' : style}">${list.map((v) => card(v, ctx, style)).join('')}</div>`;

// ---------- the pages around the cards ----------
const chips = (names) => `<div class="mock-chips">${names.map((n, i) => `<span${i ? '' : ' class="on"'}>${n}</span>`).join('')}</div>`;
const HOME_CHIPS = ['All', 'Gaming', 'Music', 'Live', 'Mixes', 'Podcasts', 'Action-adventure games', 'News', 'Comedy', 'Recently uploaded', 'Watched', 'New to you'];
const SEARCH_CHIPS = ['All', 'Shorts', 'Videos', 'Unwatched', 'Watched', 'Recently uploaded', 'Live', 'Playlists'];
/** YouTube's own search bar. What is typed in it survives a redraw (render() below). */
const searchBar = (o, phone) => `<form class="mock-search"><input type="text" name="q" maxlength="200" autocomplete="off" spellcheck="false" placeholder="${phone ? 'Search YouTube' : 'Search'}" aria-label="Search YouTube" value="${esc(o.query || '')}"><button type="submit" aria-label="Search">${ico('search')}</button></form>`;
const me = (o, size) => avatar(o.channel?.name || o.draft?.channelName || 'You', o.channel?.avatarUrl, size);
const round = (name) => `<span class="mock-round">${ico(name)}</span>`;

const DOTS = '<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.700"/><circle cx="12" cy="12" r="1.700"/><circle cx="19" cy="12" r="1.700"/></svg>';
function guide(o) {
  const chevron = (down) => `<svg class="mock-i mock-chev" width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><path d="${down ? 'M5 9l7 7 7-7' : 'M5 15l7-7 7 7'}"/></svg>`;
  const row = (icon, label, go, open) => `<div class="mock-g${go === 'home' && o.surface === 'home' ? ' on' : ''}"${go ? ` data-go="${go}"` : ''}>${icon ? ico(icon) : DOTS}<span>${label}</span>${open == null ? '' : chevron(!open)}</div>`;
  const under = (rows) => (rows ? `<div class="mock-under">${rows}</div>` : '');
  const others = [...new Map(o.videos.filter((v) => v.channelName && v.channelName !== o.draft?.channelName).map((v) => [v.channelName, v])).values()].slice(0, 3);
  return '<div class="mock-guide">' + row('home', 'Home', 'home') + row('shorts', 'Shorts') + row('you', 'You', 'channel', true) + under(row('history', 'History') + row('list', 'Playlists') + row('like', 'Liked videos')) +
    row('subs', 'Subscriptions', null, others.length > 0) + under(others.map((v) => `<div class="mock-g">${vAvatar(v, 24)}<span>${esc(v.channelName)}</span></div>`).join('')) + row(null, 'More', null, false) + '<div class="mock-foot"><span>Terms</span><span>Privacy</span><span>More</span></div></div>';
}
const miniGuide = (o) => `<div class="mock-mini">${[['home', 'home'], ['shorts'], ['you', 'channel'], ['subs']].map(([i, go]) => `<span class="${go === 'home' && o.surface === 'home' ? 'on' : ''}"${go ? ` data-go="${go}"` : ''}>${ico(i)}</span>`).join('')}<span>${DOTS}</span></div>`;
const masthead = (o) => `<div class="mock-top">${`<span class="mock-left">${round('menu')}${logo}</span>`}<span class="mock-mid">${searchBar(o)}<span class="mock-round mock-mic">${ico('mic')}</span></span><span class="mock-right"><span class="mock-create">${ico('plus')}Create</span>${me(o, 32)}</span></div>`;
function appBar(o) {
  if (o.surface === 'search') return `<div class="mock-top"><span class="mock-round" data-go="home">${ico('back')}</span>${searchBar(o, true)}<span class="mock-round mock-mic">${ico('mic')}</span></div>`;
  if (o.surface === 'channel') return `<div class="mock-top"><span class="mock-round" data-go="home">${ico('back')}</span><span class="mock-right">${round('cast')}<span class="mock-round" data-go="search">${ico('search')}</span>${kebab}</span></div>`;
  return `<div class="mock-top">${logo}<span class="mock-right">${round('cast')}${round('bell')}<span class="mock-round" data-go="search">${ico('search')}</span></span></div>`;
}
const tabBar = (o) => '<div class="mock-tabs-bottom">' + [['home', 'Home', 'home'], ['shorts', 'Shorts'], ['plus', ''], ['subs', 'Subscriptions'], ['you', 'You', 'channel']].map(([i, label, go]) =>
  `<span class="${go === o.surface ? 'on' : ''}${label ? '' : ' mock-add'}"${go ? ` data-go="${go}"` : ''}>${label === 'You' ? me(o, 24) : ico(i, label ? 24 : 26)}${label && `<i>${label}</i>`}</span>`).join('') + '</div>';

/** The video being watched on the Suggested page: the first one. It is not a card, so it keeps its place. */
function player(v) {
  const len = formatDuration(v?.durationSec) || '10:00';
  return `<div class="mock-player">${v?.thumbUrl ? `<img src="${esc(v.thumbUrl)}" alt="">` : ''}<div class="mock-bar"><i></i></div><div class="mock-ctl"><svg width="24" height="24" viewBox="0 0 24 24"><path d="M7 5v14h4V5zm6 0v14h4V5z"/></svg><span>0:42 / ${esc(len)}</span></div></div>`;
}
function watching(v) {
  if (!v) return '<div class="mock-w"><h2>The video being watched</h2></div>';
  return `<div class="mock-w"><h2>${esc(v.title || '')}</h2><div class="mock-w-row">${vAvatar(v, 40)}<div class="mock-w-by"><b>${channelLine(v)}</b></div><span class="mock-pill mock-sub-btn">Subscribe</span><span class="mock-w-acts"><span class="mock-pill">${ico('like')}Like</span><span class="mock-pill">${ico('share')}Share</span><span class="mock-pill">${ico('save')}Save</span></span></div>` +
    `<div class="mock-w-desc"><b>${esc(v.stats || '')}</b>${v.description ? `<p>${esc(v.description)}</p>` : ''}</div></div>`;
}
function channelHead(o) {
  const c = o.channel || {}, n = o.videos.length + 1;
  return `${c.bannerUrl ? `<img class="mock-banner" src="${esc(c.bannerUrl)}" alt="">` : ''}<div class="mock-ch">${me(o, { desktop: 160, tablet: 160, phone: 72, tv: 150 }[o.device])}<div><h1><span>${esc(c.name || 'Your channel')}</span></h1><p>${c.handle ? `<b>${esc(c.handle)}</b> · ` : ''}${n} video${n === 1 ? '' : 's'}</p><span class="mock-pill mock-sub-btn">Subscribe</span></div></div>` +
    '<div class="mock-tabs"><span>Home</span><span class="on">Videos</span><span>Shorts</span><span>Playlists</span><span>Posts</span></div>' + (o.device === 'tv' ? '' : chips(['Latest', 'Popular', 'Oldest']));
}
function screen(o, ctx) {
  const { device: d, surface: at } = o, watch = at === 'watch', small = d === 'phone';
  const list = withDraft(watch ? o.videos.slice(1) : o.videos, o.draft, at === 'channel' ? 1 : o.slot);
  const style = d === 'tv' ? 'tcard' : d === 'phone' ? 'pcard' : at === 'search' ? 'srow' : watch ? 'ccard' : at === 'channel' ? 'own' : 'rich';
  const feed = cards(list, ctx, style), scroll = (html) => `<div class="mock-scroll">${html}</div>`, busy = o.busy ? '<div class="mock-busy"></div>' : '';
  if (d === 'tv') {
    const rail = '<div class="mock-rail">' + [['search', 'search'], ['home', 'home'], ['shorts'], ['subs'], ['you', 'channel']].map(([i, go]) => `<span class="${go === at ? 'on' : ''}"${go ? ` data-go="${go}"` : ''}>${ico(i, 40)}</span>`).join('') + '</div>';
    if (watch) return busy + player(o.videos[0]) + scroll(`<div class="mock-tv-now"><h2>${esc(o.videos[0]?.title || '')}</h2><p>${o.videos[0] ? [channelLine(o.videos[0]), esc(o.videos[0].stats || '')].filter(Boolean).join(' · ') : ''}</p></div><h4>Suggested</h4>${feed}`);
    return busy + `<div class="mock-body">${rail}${scroll(at === 'channel' ? channelHead(o) + feed : `<div class="mock-tv-top">${at === 'search' ? searchBar(o) : chips(HOME_CHIPS.slice(0, 7))}${logo}</div><h4>${at === 'search' ? 'Results' : 'Recommended'}</h4>${feed}`)}</div>`;
  }
  if (small) {
    const top = '<div class="mock-status"><b>9:41</b><i class="mock-island"></i><svg width="66" height="14" viewBox="0 0 66 14" aria-hidden="true"><path d="M0 9h3v4H0zM5 7h3v6H5zM10 4h3v9h-3zM15 1h3v12h-3zM31 3.200a9 9 0 0 1 6.300 2.600l1.300-1.400a11 11 0 0 0-15.200 0l1.300 1.400A9 9 0 0 1 31 3.200m0 3.900c1.300 0 2.600.5 3.500 1.400l1.400-1.400a7 7 0 0 0-9.800 0l1.400 1.400c.9-.9 2.200-1.400 3.500-1.400M31 13l2-2.300a3 3 0 0 0-4 0zM44 3a2 2 0 0 1 2-2h15a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H46a2 2 0 0 1-2-2zM64 5h1.500v4H64z"/></svg></div>';
    const page = watch ? watching(o.videos[0]) + chips(['All', 'From this channel', 'Related', 'For you']) + feed : at === 'channel' ? channelHead(o) + feed : chips(at === 'search' ? SEARCH_CHIPS : HOME_CHIPS) + feed;
    return top + (watch ? player(o.videos[0]) : appBar(o)) + busy + scroll(page) + (watch ? '' : tabBar(o)) + '<div class="mock-homebar"></div>';
  }
  if (watch) return masthead(o) + busy + scroll(`<div class="mock-watch"><div>${player(o.videos[0])}${watching(o.videos[0])}</div><div>${chips(['All', 'From this channel', 'Related'])}${feed}</div></div>`);
  const page = at === 'channel' ? `<div class="mock-chpage">${channelHead(o)}${feed}</div>` : at === 'search' ? `<div class="mock-results"><div class="mock-filter">${chips(SEARCH_CHIPS)}<span class="mock-fbtn">Filters${ico('filter')}</span></div>${feed}</div>` : chips(HOME_CHIPS) + feed;
  return masthead(o) + busy + `<div class="mock-body">${guide(o)}${miniGuide(o)}${scroll(page)}</div>`;
}
/** How youtube.com arranges itself at a window width, as measured there: videos per row, and the full menu, its icons only, or none. */
function arrange(el, w) {
  const menu = w >= 1313 ? 240 : w >= 792 ? 72 : 0, room = w - menu;
  el.dataset.menu = menu === 240 ? 'full' : menu ? 'icons' : 'none';
  el.style.setProperty('--mock-cols', w >= 1850 ? 4 : w >= 960 ? 3 : 2);
  el.style.setProperty('--mock-head', (room >= 1324 ? 1284 : room >= 1080 ? 1070 : room - 48) + 'px');
  el.classList.toggle('mock-narrow', w < 1000);
}

function normalize(o) {
  const device = DEVICES[o.device] ? o.device : 'desktop';
  const surface = SURFACES[o.surface] ? o.surface : 'home';
  const theme = (o.theme === 'light' && device !== 'tv' ? 'light' : 'dark');   // YouTube on a TV is always dark
  const draft = o.draft ? { ...o.draft, isDraft: true } : null;
  return { ...o, device, surface, theme, draft, videos: o.videos || [], e: effectsOf(o.effects) };
}

const screenWidth = () => window.screen?.availWidth || 1920;
export function renderPreview(host, opts = {}) {
  const id = 'mockf' + (++uid);
  const el = document.createElement('div');
  el.className = 'mock mock-frame';
  let cur = { scale: 'fit', ...opts };
  let lastKey = '';
  let ro = null;
  let raf = 0;

  /** Desktop follows Launchpad's window like a browser window: as wide as the display it is a full 1920 page, and narrower it rearranges as YouTube does. */
  function pageSize(page) {
    const device = el.dataset.device;
    if (!page || (device !== 'desktop' && device !== 'tablet')) return;
    let { w, h } = DEVICES[device];
    const hw = host.clientWidth, hh = host.clientHeight;
    if (device === 'desktop' && cur.scale === 'contain' && hw > 0 && hh > 120) {
      w = Math.round(Math.max(700, Math.min(1920, 1920 * hw / Math.max(600, screenWidth() - 60))));
      h = Math.round(Math.max(500, Math.min(1400, (hh - 2) * w / hw)));
    }
    page.style.width = w + 'px'; page.style.height = h + 'px';
    arrange(page, w);
  }
  function fit() {
    const dev = el.firstElementChild;
    if (!dev) return;
    pageSize(dev.querySelector('.mock-screen'));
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

  // Right-click on a video that is on YouTube (`link`): `onMenu(event, video)`. On Suggested the video being watched is the first one.
  const linkedAt = (target) => {
    const card = target.closest?.('.mock-card'), o = normalize(cur);
    const v = card ? card.dataset.vid && o.videos.find((x) => String(x.id) === card.dataset.vid) : o.surface === 'watch' && target.closest?.('.mock-player, .mock-w, .mock-tv-now') ? o.videos[0] : null;
    return v?.link && typeof cur.onMenu === 'function' ? v : null;
  };
  // the press itself selects the word under the pointer in WebKit, before the menu event
  el.addEventListener('mousedown', (ev) => { if ((ev.button === 2 || (ev.button === 0 && ev.ctrlKey)) && linkedAt(ev.target)) ev.preventDefault(); });
  el.addEventListener('contextmenu', (ev) => {
    const v = linkedAt(ev.target); if (!v) return;
    ev.preventDefault(); if (drag) dragEnd(null, true);   // Ctrl+click on a Mac starts as a grab
    cur.onMenu(ev, v);
  });

  el.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const q = ev.target.querySelector('input').value.trim();
    if (q && !cur.busy) cur.onSearch?.(q);
  });
  el.addEventListener('click', (ev) => { const go = ev.target.closest?.('[data-go]')?.dataset.go; if (go && go !== cur.surface) cur.onSurface?.(go); });

  function render() {
    if (drag) dragEnd(null, true);
    const box = el.querySelector('.mock-search input'), typed = box && box.value !== box.defaultValue ? box.value : null, caret = box && document.activeElement === box ? box.selectionStart : null;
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
    const field = el.querySelector('.mock-search input');
    if (field && typed != null) field.value = typed;
    if (field && caret != null) { field.focus({ preventScroll: true }); field.setSelectionRange(caret, caret); }
    const sc = el.querySelector('.mock-scroll');
    if (sc) {
      if (keep != null) sc.scrollTop = keep;
      else if (o.device === 'tv') {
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
