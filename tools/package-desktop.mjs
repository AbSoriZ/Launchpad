import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { bundleEntries } from './make-mac-app.mjs';
import { desktopEntries, zip } from './package-app.mjs';

const dist=fileURLToPath(new URL('../dist/',import.meta.url));
fs.mkdirSync(dist,{recursive:true});
const checksums=[];
for(const [target,entries] of [['mac',bundleEntries()],['linux',desktopEntries('linux')],['windows',desktopEntries('win32')]]) {
  const out=path.join(dist,'Launchpad-'+target+'.zip');
  const bytes=zip(entries);
  fs.writeFileSync(out,bytes);
  checksums.push(createHash('sha256').update(bytes).digest('hex')+'  '+path.basename(out));
  console.log(target,entries.length,bytes.length+' bytes');
}
fs.writeFileSync(path.join(dist,'SHA256SUMS.txt'),checksums.join('\n')+'\n');
