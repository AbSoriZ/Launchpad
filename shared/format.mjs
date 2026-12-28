// Formatting helpers shared by the browser UI, the server and the MCP tools.
// Pure functions, no dependencies.

/** Compact numeric labels. */
export function compactNumber(n) {
  if (n == null || !isFinite(n)) return '';
  n = Math.max(0, Math.floor(n));
  const units = [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']];
  for (const [size, suffix] of units) {
    if (n >= size) {
      const v = n / size;
      // One decimal below 10 (1.2K), none above (15K); never round up into the next unit's "10".
      const text = v < 10 ? (Math.floor(v * 10) / 10).toString() : Math.floor(v).toString();
      return text + suffix;
    }
  }
  return String(n);
}

/** ISO date to a relative time. */
export function formatAge(iso, now = Date.now()) {
  if (!iso) return '';
  const t = typeof iso === 'number' ? iso : Date.parse(iso);
  if (!isFinite(t)) return '';
  const s = Math.max(0, (now - t) / 1000);
  const steps = [
    [60, 1, 'second'], [3600, 60, 'minute'], [86400, 3600, 'hour'], [7 * 86400, 86400, 'day'],
    [30 * 86400, 7 * 86400, 'week'], [365 * 86400, 30 * 86400, 'month'], [Infinity, 365 * 86400, 'year'],
  ];
  for (const [limit, unit, name] of steps) {
    if (s < limit) {
      const v = Math.max(1, Math.floor(s / unit));
      return `${v} ${name}${v === 1 ? '' : 's'} ago`;
    }
  }
  return '';
}

/** 754 -> "12:34", 3723 -> "1:02:03". */
export function formatDuration(sec) {
  if (sec == null || !isFinite(sec) || sec < 0) return '';
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const two = (x) => String(x).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** "12:34" | "1:02:03" | "PT12M34S" | 754 -> seconds, or null when it is not a duration. */
export function parseDuration(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number') return isFinite(value) ? value : null;
  const str = String(value).trim();
  const iso = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(str);
  if (iso && str.length > 1) return (+iso[1] || 0) * 86400 + (+iso[2] || 0) * 3600 + (+iso[3] || 0) * 60 + (+iso[4] || 0);
  if (/^\d+(:\d{1,2}){1,2}$/.test(str)) return str.split(':').reduce((acc, part) => acc * 60 + Number(part), 0);
  if (/^\d+$/.test(str)) return Number(str);
  return null;
}

/** Days since an ISO date (at least 1), for views-per-day. */
export function daysSince(iso, now = Date.now()) {
  const t = Date.parse(iso);
  if (!isFinite(t)) return null;
  return Math.max(1, (now - t) / 86400000);
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Shared by project creation, the editor, and thumbnail checks.
export const videoFormats = [
  {id:'wide',label:'Landscape',shape:'Horizontal',ratio:'16:9',width:1920,height:1080,platforms:[]},
  {id:'short',label:'Vertical',shape:'Vertical',ratio:'9:16',width:1080,height:1920,platforms:[]},
  {id:'portrait',label:'Portrait',shape:'Portrait',ratio:'4:5',width:1080,height:1350,platforms:[]},
  {id:'square',label:'Square',shape:'Square',ratio:'1:1',width:1080,height:1080,platforms:[]}
];
export const videoFormat = id => videoFormats.find(f=>f.id===id) || videoFormats[0];
export function formatSelection(input={}) {
  const f=videoFormat(input.videoFormat);
  return {videoFormat:f.id, platforms:[]};
}
export function thumbRatio(t,format) {
  return t?.w>0 && t?.h>0 ? t.w+' / '+t.h : videoFormat(format).ratio.replace(':',' / ');
}
