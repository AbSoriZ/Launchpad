// The video's length when none is typed by hand: an estimate from the script.
// Spoken words (narration sections only: not the draft header, "How to read", "# NOT SPOKEN" or cue lines) at a
// speaking rate, plus timed pauses and playback cues.
// Base estimates on finished videos for this profile when available
// (lib/estimate.mjs), otherwise 150 words per minute. Used by the browser, the server and the tests alike.
import { parseScript, outline, NOTE_RE, spokenText, countWords } from './script.mjs';

export const DEFAULT_WPM = 150;
const SECONDS = /~\s*(\d+(?:\.\d+)?)(?:\s*[–-]\s*(\d+(?:\.\d+)?))?\s*(?:s|secs?|seconds)\b/i;
const SILENT = /^\s*(?:(?:\w+\s+){0,2}(?:PLAY|BREAK)|PAUSE|BEAT|SILENCE|HOLD)\b|\bpause\b|^\s*~\s*\d/i;
const PAUSE_RE = /\(([^()]*~\s*\d[^()]*)\)/g;   // a timing in brackets inside a spoken line: (pause ~2 s), not spoken
const secondsIn = (body) => { const m = SECONDS.exec(body); return m ? (m[2] ? (Number(m[1]) + Number(m[2])) / 2 : Number(m[1])) : 0; };

/** The seconds of the no-narration cues in one block of a script, and how many there are. */
function silentSeconds(b) {
  let sec = 0, n = 0;
  if (b.type !== 'para' && b.type !== 'cue') return { sec, n };
  const bodies = [...b.text.matchAll(NOTE_RE)].map((m) => m[1]);
  if (b.type === 'para') for (const m of b.text.matchAll(PAUSE_RE)) bodies.push(m[1]);   // (~2 s) or (pause ~2 s)
  for (const body of bodies) { if (!SILENT.test(body)) continue; const s = secondsIn(body); if (s > 0 && s < 600) { sec += s; n++; } }
  return { sec, n };
}
/**
 * Each narration section of a script with its spoken words, its no-narration seconds and its first spoken line:
 * [{ title, words, playSec, first }]. The parsed outline comes along for callers that need more.
 */
export function scriptSections(text) {
  const doc = parseScript(text), ol = outline(doc);
  const sections = ol.sections.map((s) => {
    let words = 0, playSec = 0, breaks = 0, first = '';
    for (const k of s.blocks) {
      const b = doc.blocks[k], q = silentSeconds(b);
      playSec += q.sec; breaks += q.n;
      if (b.type === 'para') { const said = spokenText(b.text.replace(PAUSE_RE, ' ')); words += countWords(said); if (!first && said) first = said; }
    }
    return { title: s.title, words, playSec, breaks, first };
  });
  return { doc, outline: ol, sections };
}
/** Spoken words and the seconds of the no-narration cues of a script: { words, playSec, breaks }. */
export function scriptTiming(text) {
  const { outline: ol, sections } = scriptSections(text);
  return { words: sections.reduce((t, s) => t + s.words, 0), playSec: Math.round(sections.reduce((t, s) => t + s.playSec, 0)), breaks: sections.reduce((t, s) => t + s.breaks, 0) };
}
export const estimateSeconds = (timing, wpm = DEFAULT_WPM) => Math.round((timing.words / (wpm || DEFAULT_WPM)) * 60 + timing.playSec);

/** The estimate for a script at a rate: { sec, words, playSec, breaks, wpm, basis, videos }, or null without spoken words. */
export function estimateFromScript(text, rate = {}) {
  if (!String(text || '').trim()) return null;
  const t = scriptTiming(text);
  if (!t.words) return null;
  const wpm = Number(rate.wpm) > 0 ? Number(rate.wpm) : DEFAULT_WPM;
  return { sec: estimateSeconds(t, wpm), ...t, wpm, basis: rate.basis === 'channel' ? 'channel' : 'default', videos: rate.videos || 0 };
}

/** The length used everywhere (preview cards, Publish, chapter checks): typed by hand, else the estimate. */
export const durationOf = (p) => p?.durationSec ?? p?.durationEst?.sec ?? null;
/** One line on where the estimate comes from. */
export function estimateBasis(est) {
  if (!est) return '';
  const pace = est.basis === 'channel' ? `your profile's pace, ${est.wpm} words a minute from ${est.videos} finished video${est.videos === 1 ? '' : 's'}` : `${est.wpm} words a minute (default estimate)`;
  return `Estimated from the script: ${est.words.toLocaleString('en-US')} spoken words at ${pace}${est.playSec ? `, plus ${est.playSec} s of breaks and pauses` : ''}.`;
}
