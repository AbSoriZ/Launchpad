import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// Compile the browser controller only when building a release. Chrome stays on the user's machine.
export function browserFiles(root){
  const require=createRequire(path.join(root,'package.json'));
  const entry=require.resolve('puppeteer-core');
  const build=require('esbuild').buildSync({entryPoints:[entry],bundle:true,platform:'node',
    format:'cjs',minify:true,write:false,metafile:true,legalComments:'inline',logLevel:'error'});
  const notices=new Map();
  for(const input of Object.keys(build.metafile.inputs)){
    // Puppeteer distributes libraries inside its own package. Their license
    // headers are ordinary comments and esbuild strips them during minification.
    const embedded = input.replaceAll('\\', '/').match(/(?:^|\/)(puppeteer-core\/lib\/third_party\/.+\.js)$/)?.[1];
    if (embedded) {
      const header = fs.readFileSync(path.resolve(input), 'utf8').match(/^\s*\/\*\*([\s\S]*?)\*\//)?.[1].trim();
      if (!header || !/Permission is hereby granted|END OF TERMS AND CONDITIONS/.test(header))
        throw Error('Review embedded library license for ' + embedded);
      notices.set(embedded, header);
    }
    let dir=path.dirname(path.resolve(input));
    while(dir!==path.dirname(dir) && path.basename(dir)!=='node_modules'){
      const pkg=path.join(dir,'package.json');
      if(fs.existsSync(pkg)){
        const {name,version,license}=JSON.parse(fs.readFileSync(pkg,'utf8'));
        if(name && version){
          const key=name+' '+version+' '+license;
          if (!notices.has(key)) {
            let text = fs.readdirSync(dir).filter(f => /^(licen[cs]e|notice|copying)([.-]|$)/i.test(f))
              .sort().map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n').trim();
            // These npm packages ship source headers but omit the full Apache text.
            if (!text && license === 'Apache-2.0' && ['puppeteer-core','@puppeteer/browsers'].includes(name)) {
              const header = fs.readFileSync(path.join(dir,'src',name === 'puppeteer-core' ? 'index.ts' : 'main.ts'),'utf8');
              const credit = header.match(/Copyright [^\r\n]+/)?.[0];
              const apache = fs.readFileSync(path.join(root,'node_modules/webdriver-bidi-protocol/LICENSE'),'utf8');
              const end = 'END OF TERMS AND CONDITIONS';
              if (credit && apache.includes(end)) text = credit + '\n' + apache.slice(0,apache.indexOf(end)+end.length);
            }
            if (!license || !text) throw Error('Review missing third-party license for ' + name);
            notices.set(key,text);
          }
          break;
        }
      }
      dir=path.dirname(dir);
    }
  }
  return [{name:'browser.cjs',data:Buffer.from(build.outputFiles[0].contents)},
    {name:'Third-party-notices.txt',data:Buffer.from([...notices].map(([k,v])=>k+'\n'+v).join('\n\n'))}];
}
