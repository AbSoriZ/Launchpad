// Estimate speaking pace from other finished videos in a local workspace.
import { place } from './media.mjs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as ws from './workspace.mjs';
import * as scripts from './scripts.mjs';
import { scriptTiming, estimateFromScript, DEFAULT_WPM } from '../shared/duration.mjs';

const TTL = 10 * 60e3;
const rates = new Map(), timings = new Map();
const norm = (p) => path.resolve(String(p)).replace(/\\/g, '/').toLowerCase();
function timingOf(text) {
  const key = crypto.createHash('sha1').update(text).digest('hex');
  if (!timings.has(key)) { if (timings.size > 300) timings.clear(); timings.set(key, scriptTiming(text)); }
  return timings.get(key);
}

export function finalCut(v) {
  return v.finalVideo ? place(v.finalVideo) : null;
}
/** Each finished video of the channel with its measured pace (for the check and the docs). */
export function channelPaces(videoDir) {
  const ch = ws.scanWorkspace().channels.find(c => c.videos.some(v => norm(v.dir) === norm(videoDir)));
  const out = [];
  for (const v of ch?.videos || []) {
    if (!v.scriptFile || norm(v.dir) === norm(videoDir)) continue;
    const cut = finalCut(v), sec = cut ? ws.mp4Duration(cut) : null;
    if (!sec) continue;
    const t = timingOf(ws.readLocalText(v.scriptFile, 4e6)), talk = sec - t.playSec;
    out.push({ video: v.name, script: path.basename(v.scriptFile), cut: path.basename(cut), sec, words: t.words, playSec: t.playSec, wpm: t.words >= 300 && talk >= 60 ? Math.round(t.words / (talk / 60)) : null });
  }
  return out;
}
/** { wpm, basis: 'channel' | 'default', videos } for the channel a video folder belongs to (its own video left out). */
export function channelRate(videoDir) {
  const none = { wpm: DEFAULT_WPM, basis: 'default', videos: 0 };
  if (!videoDir) return none;
  const cacheKey = norm(videoDir);
  const hit = rates.get(cacheKey);
  if (hit && Date.now() - hit.at < TTL) return hit.rate;
  let rate = none;
  try {
    // outside 90-240 words a minute the script is not the one that was voiced (a review, a plan, a translation)
    const paces = channelPaces(videoDir).map((x) => x.wpm).filter((w) => w >= 90 && w <= 240);
    if (paces.length) { paces.sort((a, b) => a - b); const mid = paces.length >> 1; rate = { wpm: Math.round(paces.length % 2 ? paces[mid] : (paces[mid - 1] + paces[mid]) / 2), basis: 'channel', videos: paces.length }; }
  } catch { rate = none; }
  rates.set(cacheKey, { at: Date.now(), rate });
  return rate;
}

/** The project's length estimate from its script (the project's copy, else the file), or null. */
export function durationEstimate(p) {
  let text = p?.script?.text || '';
  if (!text.trim() && p?.source?.videoDir) { try { text = scripts.openScript(p).text || ''; } catch { text = ''; } }
  if (!text.trim()) return null;
  return estimateFromScript(text, channelRate(p?.source?.videoDir));
}
