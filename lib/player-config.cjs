'use strict';
// Accept a data assignment, never execute a project's code in the Node process.
const fs=require('node:fs');
const JSON5=require('./vendor/json5.cjs');
module.exports=function readPlayerConfig(file){
  if(fs.statSync(file).size>1024*1024)throw Error('Player configuration exceeds 1 MiB.');
  const text=fs.readFileSync(file,'utf8');
  const match=/^(?:\s|\/\/[^\r\n]*(?:\r?\n|$)|\/\*[\s\S]*?\*\/)*window\.CANVAS_PLAYER\s*=\s*(\{[\s\S]*\})\s*;?\s*(?:\/\/[^\r\n]*\s*)?$/.exec(text);
  if(!match)throw Error('Expected a static window.CANVAS_PLAYER object.');
  return JSON5.parse(match[1],(key,value)=>{
    if(['__proto__','prototype','constructor'].includes(key))throw Error('Unsupported property in configuration.');
    return value;
  });
};
