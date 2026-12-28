// Browser-equivalent login using only the temporary test profile.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
export function testClient(env){
  const port=env.LAUNCHPAD_PORT,dir=path.join(env.LAUNCHPAD_DATA,'.access');
  if(!port||+port===4477)throw Error('Tests need a separate port');
  const base='http://127.0.0.1:'+port;
  function launch(){
    fs.mkdirSync(dir,{recursive:true});
    const token=crypto.randomBytes(32).toString('hex');
    const digest=crypto.createHash('sha256').update(port+':'+token).digest('hex');
    fs.writeFileSync(path.join(dir,'ticket-'+digest),String(Date.now()+60000),{flag:'wx',mode:0o600});
    return base+'/launch/'+token;
  }
  let cookie;
  async function request(url,options={}){
    if(new URL(url).origin!==base)throw Error('Not the test server');
    if(!cookie){
      const response=await fetch(launch(),{redirect:'manual'});
      if(response.status!==303)throw Error('Test sign-in failed');
      cookie=response.headers.get('set-cookie').split(';')[0];
    }
    return fetch(url,{...options,headers:{...options.headers,cookie},redirect:'error'});
  }
  return {launch,request};
}
