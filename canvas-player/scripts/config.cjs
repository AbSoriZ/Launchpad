// Reads player.config.js (a browser script: window.CANVAS_PLAYER = {...}) from node. Used by serve.cjs and the tools.
'use strict';
const fs = require('fs'), path = require('path');
exports.load = (appDir) => {
  // Standalone render jobs receive only the JSON written by Launchpad.
  const text=fs.readFileSync(path.join(appDir,'player.config.js'),'utf8').trim();
  const prefix='window.CANVAS_PLAYER = ';
  if(!text.startsWith(prefix))throw Error('Expected a Launchpad render config');
  return JSON.parse(text.slice(prefix.length).replace(/;$/,''));
};
