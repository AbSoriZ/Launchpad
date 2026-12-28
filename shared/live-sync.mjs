// The client side of the live script: one shared Yjs document per script file, synced with the app over a WebSocket
// on the app's own port (/live). The server keeps the document and writes the .md about a second after changes.
// Used by the page (public/js/script.js) and by the offline test, which is why the libraries come in as `deps`
// (the page passes /vendor/live-yjs.js, Node passes lib/vendor/live-deps.mjs): no bare imports here.
//
// Messages, first a number: 0 Yjs sync (y-protocols/sync), 1 awareness (who is here: name, color, the block one is in
// `here`, the block open in one's box `lock`, an agent's `cursor` and `flash`), 100 a JSON note from the server
// ({t:'hello'|'saved'|'merged'|'held'|'moved'|'reset'|'error', ...}).

export const MSG_SYNC = 0, MSG_AWARENESS = 1, MSG_CONTROL = 100;

/** Colors for people and agents in the editor (readable on the paper in both themes). */
export const LIVE_COLORS = ['#e8590c', '#1c7ed6', '#2f9e44', '#ae3ec9', '#d6336c', '#0c8599', '#f08c00', '#5c7cfa'];

/**
 * Connects `doc` (a Y.Doc) and `awareness` to the server at `url` and keeps them in sync, reconnecting by itself.
 * The server names the document's generation in its first note; a reconnect sends it back, and when the server's
 * document is a new one (the app restarted) it answers {t:'reset'}: the caller must then open a fresh Y.Doc (merging
 * an old copy into a new one would double the text). onStatus gets 'connecting', 'connected', 'offline', 'stopped'.
 */
export function liveProvider(deps, { url, doc, awareness, onControl = () => {}, onStatus = () => {}, WebSocketImpl = globalThis.WebSocket }) {
  const { syncProtocol, awarenessProtocol, encoding, decoding } = deps;
  const p = { status: 'connecting', synced: false, gen: null, ws: null, closed: false, stopped: false };
  let retry = 0, timer = null, resolveSynced;
  p.whenSynced = new Promise((resolve) => { resolveSynced = resolve; });
  const frame = (type, write) => { const e = encoding.createEncoder(); encoding.writeVarUint(e, type); write(e); return encoding.toUint8Array(e); };
  const send = (buf) => { if (p.ws?.readyState === 1) p.ws.send(buf); };
  const setStatus = (s) => { if (p.status !== s) { p.status = s; onStatus(s); } };
  const sendAwareness = (ids) => send(frame(MSG_AWARENESS, (e) => encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(awareness, ids))));
  const onDocUpdate = (update, origin) => { if (origin !== p) send(frame(MSG_SYNC, (e) => syncProtocol.writeUpdate(e, update))); };
  const onAwareness = ({ added, updated, removed }, origin) => { if (origin === 'local') sendAwareness([...added, ...updated, ...removed]); };
  doc.on('update', onDocUpdate);
  awareness.on('update', onAwareness);

  function connect() {
    if (p.closed || p.stopped) return;
    setStatus(p.synced ? 'offline' : 'connecting');
    const ws = new WebSocketImpl(url + (p.gen ? `&gen=${encodeURIComponent(p.gen)}` : ''));
    ws.binaryType = 'arraybuffer';
    p.ws = ws;
    ws.onopen = () => {
      retry = 0;
      ws.send(frame(MSG_SYNC, (e) => syncProtocol.writeSyncStep1(e, doc)));   // "this is what I have"; the server answers with the rest
      if (awareness.getLocalState() !== null) sendAwareness([doc.clientID]);
    };
    ws.onmessage = (ev) => {
      const dec = decoding.createDecoder(new Uint8Array(ev.data));
      const type = decoding.readVarUint(dec);
      if (type === MSG_SYNC) {
        const e = encoding.createEncoder(); encoding.writeVarUint(e, MSG_SYNC);
        const kind = syncProtocol.readSyncMessage(dec, e, doc, p);
        if (encoding.length(e) > 1) ws.send(encoding.toUint8Array(e));
        if (kind === syncProtocol.messageYjsSyncStep2) { setStatus('connected'); if (!p.synced) { p.synced = true; resolveSynced(); } }
      } else if (type === MSG_AWARENESS) {
        awarenessProtocol.applyAwarenessUpdate(awareness, decoding.readVarUint8Array(dec), p);
      } else if (type === MSG_CONTROL) {
        let msg; try { msg = JSON.parse(decoding.readVarString(dec)); } catch { return; }
        if (msg.t === 'hello') p.gen = msg.gen;
        if (msg.t === 'reset' || msg.t === 'moved' || msg.t === 'error') p.stopped = true;
        onControl(msg);
      }
    };
    ws.onclose = () => {
      if (p.ws === ws) p.ws = null;
      // the others' cursors come back with the next connection
      const others = [...awareness.getStates().keys()].filter((id) => id !== doc.clientID);
      if (others.length) awarenessProtocol.removeAwarenessStates(awareness, others, p);
      if (p.closed || p.stopped) return setStatus('stopped');
      setStatus('offline');
      timer = setTimeout(connect, Math.min(4000, 250 * 2 ** retry++));
    };
    ws.onerror = () => { /* onclose follows */ };
  }
  connect();

  /** The document carries on under another address (the file got a new name): reconnects go there. */
  p.setUrl = (next) => { url = next; };
  p.destroy = () => {
    if (p.closed) return;
    p.closed = true; clearTimeout(timer);
    doc.off('update', onDocUpdate); awareness.off('update', onAwareness);
    try { p.ws?.close(); } catch { /* already closed */ }
  };
  return p;
}

/**
 * The undo history of one person: only the changes made with an origin added by addTrackedOrigin (the page adds its
 * own), never what arrives from the others, an agent or the file on disk.
 */
export const createUndoManager = (deps, ytext) => new deps.Y.UndoManager(ytext, { trackedOrigins: new Set(), captureTimeout: 600 });
