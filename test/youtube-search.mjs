// Preview's YouTube search with faked answers: nothing is ever sent to YouTube.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
const tmp = fs.mkdtempSync(path.join(process.env.LAUNCHPAD_TEST_TMP || os.tmpdir(), 'lp-youtube-'));
process.env.LAUNCHPAD_DATA = tmp;
let mode = 'ok'; const sent = [];
const jpeg = Buffer.from('ffd8ffe000104a46494600010100000100010000ffc0001108000900100301220002110103110 1ffd9'.replace(/\s/g, ''), 'hex');
const id = (n) => 'AAAAAAAAAA' + n;
const FACE = 'https://yt3.ggpht.com/abc-_1=s68-c-k';
const video = (n, extra) => ({ videoRenderer: { videoId: id(n), title: { runs: [{ text: 'Video ' }, { text: String(n) }] }, ownerText: { runs: [{ text: 'Channel' }] }, lengthText: { simpleText: '1:02:03' }, shortViewCountText: { simpleText: '1.2M views' }, publishedTimeText: { simpleText: '2 days ago' }, detailedMetadataSnippets: [{ snippetText: { runs: [{ text: 'About it' }] } }], ownerBadges: [{ metadataBadgeRenderer: { style: 'BADGE_STYLE_TYPE_VERIFIED' } }], channelThumbnailSupportedRenderers: { channelThumbnailWithLinkRenderer: { thumbnail: { thumbnails: [{ url: n === 1 ? FACE : 'http://127.0.0.1/x' }] } } }, ...extra } });
globalThis.fetch = async (url, options = {}) => {
  sent.push({ url: String(url), body: options.body && JSON.parse(options.body) });
  if (mode === 'offline') throw new TypeError('fetch failed');
  if (String(url).startsWith('https://i.ytimg.com/')) return url.includes('hq720') ? new Response('', { status: 404 }) : new Response(jpeg);
  if (url === FACE) return new Response(jpeg);
  if (mode === '429') return new Response('', { status: 429 });
  return Response.json({ contents: mode === 'bot' ? { t: 'Sign in to confirm you’re not a bot' } : mode === 'none' ? [] : [{ channelRenderer: {} }, video(1), { shelf: [video(2, { lengthText: undefined })] }, video(1), { videoRenderer: { videoId: '../../etc' } }] });
};
try {
  const yt = await import('../lib/youtube.mjs');
  const r = await yt.search({ q: '  gta 6   events ', language: 'es', region: 'MX' });
  assert.deepEqual(r.videos.map((v) => v.id), [id(1), id(2)], 'in order, once each, videos only');
  assert.deepEqual(r.videos[0], { id: id(1), title: 'Video 1', channelName: 'Channel', durationSec: 3723, views: '1.2M views', age: '2 days ago', description: 'About it', verified: true, avatar: FACE });
  assert.equal(r.videos[1].avatar, null, 'a picture from any other server is dropped');
  assert.equal(r.videos[1].durationSec, null, 'a live video has no length');
  assert.equal(sent[0].body.query, 'gta 6 events'); assert.deepEqual([sent[0].body.context.client.hl, sent[0].body.context.client.gl], ['es', 'MX']);
  await yt.search({ q: 'GTA 6 events', language: 'es', region: 'MX' }); assert.equal(sent.length, 1, 'the same search within 12 hours sends nothing');
  const [a, b] = await Promise.allSettled([yt.search({ q: 'one' }), yt.search({ q: 'two' })]);
  assert.equal(a.status, 'fulfilled'); assert.equal(b.reason?.status, 409, 'one search at a time');
  for (const [m, status, says] of [['429', 429, /too many/], ['bot', 429, /bot check/], ['none', 404, /no videos/], ['offline', 502, /did not answer/]]) {
    mode = m; const before = sent.length;
    await assert.rejects(yt.search({ q: 'fails ' + m }), (e) => e.status === status && says.test(e.message)); assert.equal(sent.length, before + 1, m + ': never tried again by itself');
  }
  await assert.rejects(yt.search({ q: ' ' }), (e) => e.status === 400);
  console.log('  ok  search: results in order, kept for 12 hours, one at a time, plain errors, no retries');

  mode = 'ok'; const n = sent.length, [f, g] = await Promise.all([yt.cover(id(1)), yt.cover(id(1))]);
  assert.equal(f, g); assert.ok(fs.readFileSync(f).equals(jpeg)); assert.equal(sent.length, n + 2, 'the smaller cover when there is no large one, asked for once');
  assert.throws(() => yt.cover('../../secret'));
  assert.equal(yt.linkOf(id(1)), 'https://youtu.be/' + id(1)); for (const bad of ['', '../../secret', 'AAAAAAAAAA1&x', '-a https://x']) assert.throws(() => yt.linkOf(bad), (e) => e.status === 404, 'only video ids are opened');
  assert.ok(fs.existsSync(await yt.avatar(FACE)));
  for (const bad of ['http://yt3.ggpht.com/a', 'https://yt3.ggpht.com.example.com/a', 'https://yt3.ggpht.com@example.com/a', 'http://127.0.0.1:4477/api/state']) assert.throws(() => yt.avatar(bad), (e) => e.status === 404, bad);
  console.log('  ok  pictures: kept in the cache, only for video ids and the allowed picture servers');
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
