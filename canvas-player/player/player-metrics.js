(function (G) {
  'use strict';
  G.RFX_PLAYER_METRICS = function ({button, panel, fps, engine, geometry}) {
    let enabled = false, frame = null, scope = '', samples = [], starts = [], lastUpdate = -Infinity;
    let makeCanvas, order, canvasWrapper, orderWrapper;
    const limit = 60, budget = 1000 / fps;
    function reset() { samples = []; starts = []; scope = ''; lastUpdate = -Infinity; }
    function setEnabled(value) {
      value = !!value;
      if (value === enabled) return;
      enabled = value; reset(); frame = null;
      if (enabled) {
        makeCanvas = engine.makeCanvas;
        canvasWrapper = function (w, h) {
          const canvas = makeCanvas.apply(this, arguments);
          if (frame) { frame.canvases++; frame.pixels += canvas.width * canvas.height; }
          return canvas;
        };
        engine.makeCanvas = canvasWrapper;
        if (geometry && typeof geometry.order === 'function') {
          order = geometry.order;
          orderWrapper = function (pieces) {
            if (!frame) return order.apply(this, arguments);
            const start = performance.now();
            try { return order.apply(this, arguments); }
            finally {
              frame.orderMs += performance.now() - start; frame.orders++;
              if (geometry.backend) frame.modes.add(geometry.backend);
              else for (const piece of pieces) if (piece.occlusion) frame.modes.add(piece.occlusion.comparisonMode || 'visible');
            }
          };
          geometry.order = orderWrapper;
        }
        panel.textContent = 'Performance metrics · waiting for a frame';
      } else {
        if (engine.makeCanvas === canvasWrapper) engine.makeCanvas = makeCanvas;
        if (geometry && geometry.order === orderWrapper) geometry.order = order;
        panel.textContent = '';
      }
      panel.hidden = !enabled;
      button.checked = enabled;
    }
    function beginFrame() {
      if (!enabled) return;
      frame = {start: performance.now(), canvases: 0, pixels: 0, orderMs: 0, orders: 0, modes: new Set()};
    }
    function endFrame({scene, shot, playing}) {
      if (!enabled || !frame) return;
      const now = performance.now(), current = frame, elapsed = now - current.start;
      frame = null;
      const nextScope = scene + ':' + shot + ':' + playing;
      if (scope !== nextScope) { reset(); scope = nextScope; }
      samples.push(elapsed); if (samples.length > limit) samples.shift();
      if (playing) { starts.push(current.start); if (starts.length > limit) starts.shift(); }
      if (now - lastUpdate < 250) return;
      lastUpdate = now;
      const sorted = samples.slice().sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)], p95 = sorted[Math.ceil(sorted.length * .95) - 1];
      const rate = starts.length > 1 ? (starts.length - 1) * 1000 / (starts[starts.length - 1] - starts[0]) : null;
      panel.textContent = String(scene).toUpperCase() + ' · ' + shot + (playing ? ' · Playing' : ' · Paused') +
        '\nDraw FPS: ' + (playing && rate != null ? rate.toFixed(1) : '—') + ' / target ' + fps +
        '\nRender: ' + elapsed.toFixed(1) + ' ms · median ' + median.toFixed(1) + ' · p95 ' + p95.toFixed(1) +
        '\nBudget: ' + budget.toFixed(1) + ' ms · ' + (p95 <= budget ? 'within budget' : 'over budget') +
        '\nCanvas allocations: ' + current.canvases + ' / frame' +
        '\nRGBA allocation estimate: ' + (current.pixels * 4 / 1048576).toFixed(1) + ' MiB / frame' +
        '\nOrdering: ' + current.orderMs.toFixed(1) + ' ms · ' + current.orders + ' calls · ' + (Array.from(current.modes).join(', ') || 'none');
    }
    return {get enabled() { return enabled; }, setEnabled, reset, beginFrame, endFrame};
  };
})(window);