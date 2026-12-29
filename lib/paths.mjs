import fs from 'node:fs';
import path from 'node:path';

// Resolve existing ancestors too, so a destination can be checked before creation.
// Do not accept dangling links. Never fold case on case-sensitive platforms.
function real(file) {
  let current=path.resolve(file);
  const rest=[];
  for (;;) {
    if (fs.lstatSync(current,{throwIfNoEntry:false})) return path.join(fs.realpathSync.native(current),...rest);
    const parent=path.dirname(current);
    if(parent===current) throw Error('No accessible parent');
    rest.unshift(path.basename(current)); current=parent;
  }
}
function beneath(root,file,equal) {
  const rel=path.relative(root,file);
  return (equal || rel!=='') && rel!=='..' && !rel.startsWith('..'+path.sep) && !path.isAbsolute(rel);
}
/** macOS keeps a file's extra details in a "._name" twin on drives that are not Mac-formatted: never media. */
export const sidecar = (name) => name.startsWith('._');
export function contains(root,file,equal=false) {
  if(!root || !file) return false;
  try {
    const a=path.resolve(root), b=path.resolve(file);
    if(process.platform==='win32' && b.slice(path.parse(b).root.length).includes(':')) return false;
    return beneath(a,b,equal) && beneath(real(a),real(b),equal);
  } catch { return false; }
}
export function confined(root,file,equal=false) {
  if(!contains(root,file,equal)) throw Object.assign(Error('Path outside the permitted folder.'),{status:403});
  return file;
}
