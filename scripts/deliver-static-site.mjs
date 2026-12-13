import {readFile,mkdtemp,writeFile,rm,chmod} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {isIP} from 'node:net';
import {deliveryPublicKey,openEnvelope} from './static-envelope.mjs';

const env=process.env;
const envelope=await readFile(new URL('../ops/static-release.enc.json',import.meta.url),'utf8').catch(error=>{if(error.code==='ENOENT')return null;throw error;});
if(!envelope){console.log(`DELIVERY_PUBLIC_KEY=${deliveryPublicKey(env.O2_SSH_PRIVATE_KEY)}`);process.exit(0);}
const release=openEnvelope(JSON.parse(envelope),env.O2_SSH_PRIVATE_KEY);
const host=release.hostname;
console.log(`::add-mask::${host}`);
const user=env.O2_SSH_USER;
if(!/^[a-z0-9_]{1,32}$/.test(user||''))throw new Error('Invalid configured account.');
if(!/^[a-z][a-z0-9-]{0,40}\.jobandjudith\.com$/.test(host||'')||/^(portfolio|www|mail|ftp|cpanel|webmail)\./.test(host))throw new Error('An isolated new subdomain is required.');
if(!/^[a-f0-9]{40}$/.test(env.GITHUB_SHA||''))throw new Error('Full release revision required.');
if(!release.files||Object.keys(release.files).length>40||!release.files['index.html'])throw new Error('Invalid static release.');
for(const [path,data]of Object.entries(release.files)){
 if(!/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+$/.test(path)||path.includes('..')||(path.startsWith('.')&&path!=='.htaccess')||typeof data!=='string')throw new Error('Invalid release path.');
}
const server='oliviolet.o2switch.net';
const target=`/home/${user}/${host}`;
const headers={Authorization:`cpanel ${user}:${env.O2_CPANEL_TOKEN}`};
async function api(module,method,params={}){
 const url=new URL(`https://${server}:2083/execute/${module}/${method}`);
 for(const [k,v]of Object.entries(params))url.searchParams.set(k,String(v));
 let r;try{r=await fetch(url,{headers,redirect:'error',signal:AbortSignal.timeout(60000)});}catch{throw new Error(`Hosting API ${module}/${method}: network failure.`);}
 if(!r.ok)throw new Error(`Hosting API ${module}/${method}: HTTP ${r.status}.`);
 const raw=await r.json();const result=raw.result||raw;
 if(result.status!==1||result.errors?.length)throw new Error(`Hosting API ${module}/${method}: operation not confirmed.`);
 return result.data;
}
function roots(data,found=[]){if(data&&typeof data==='object'){if(data.documentroot)found.push(data.documentroot);for(const v of Object.values(data))if(typeof v==='object')roots(v,found);}return found;}
function findDomain(data,domain){if(data&&typeof data==='object'){if(data.domain===domain&&data.documentroot)return data;for(const value of Object.values(data)){if(typeof value==='object'){const match=findDomain(value,domain);if(match)return match;}}}return null;}
async function execute(args,input){await new Promise((resolve,reject)=>{const child=spawn('ssh',args,{stdio:['pipe','inherit','inherit'],timeout:180000});child.stdin.on('error',reject);child.stdin.end(input);child.on('error',reject);child.on('close',code=>code===0?resolve():reject(new Error(`Remote deployment failed (${code}).`)));});}
let temporary,runnerIp,added=false;let directions=new Set();
try{
 let inventory=await api('DomainInfo','domains_data',{format:'list'});
 let domain=findDomain(inventory,host);
 if(!domain){
   await api('SubDomain','addsubdomain',{domain:host.split('.')[0],rootdomain:'jobandjudith.com',dir:host});
   inventory=await api('DomainInfo','domains_data',{format:'list'});domain=findDomain(inventory,host);
 }
 if(!domain||domain.documentroot.replace(/\/$/,'')!==target)throw new Error('Isolated document root not confirmed.');
 const ipResponse=await fetch('https://api4.ipify.org?format=json',{signal:AbortSignal.timeout(20000)});runnerIp=(await ipResponse.json()).ip;
 if(isIP(runnerIp)!==4)throw new Error('Runner IPv4 unavailable.');
 const previous=await api('SshWhitelist','list');
 if(!Array.isArray(previous?.list))throw new Error('SSH whitelist unavailable.');
 directions=new Set(previous.list.filter(x=>x.address===runnerIp&&Number(x.port)===22).map(x=>x.direction));
 if(!directions.has('in')||!directions.has('out')){added=true;await api('SshWhitelist','add',{address:runnerIp,port:22});}
 const confirmed=await api('SshWhitelist','list');
 if(!confirmed?.list?.some(x=>x.address===runnerIp&&Number(x.port)===22&&x.direction==='in'))throw new Error('Temporary SSH access unavailable.');
 temporary=await mkdtemp(join(tmpdir(),'static-delivery-'));await chmod(temporary,0o700);
 const identity=join(temporary,'identity'),knownHosts=join(temporary,'known_hosts');
 await writeFile(identity,`${env.O2_SSH_PRIVATE_KEY.trim()}\n`,{mode:0o600});await writeFile(knownHosts,`${env.O2_SSH_KNOWN_HOSTS.trim()}\n`,{mode:0o600});
 const args=['-i',identity,'-o',`UserKnownHostsFile=${knownHosts}`,'-o','StrictHostKeyChecking=yes','-o','BatchMode=yes','-o','IdentitiesOnly=yes','-o','ConnectTimeout=20',`${user}@${server}`,'python3 -'];
 const remote=await readFile(new URL('./install-static-site.py',import.meta.url),'utf8');
 const payload={...release,target,revision:env.GITHUB_SHA,webroots:roots(inventory)};
 await execute(args,`PAYLOAD = ${JSON.stringify(JSON.stringify(payload))}\n${remote}`);
 console.log('Isolated static files installed.');
 try{await api('SSL','start_autossl_check');console.log('TLS certificate check requested.');}
 catch{
   await execute(args,`import pathlib,re\nroot=pathlib.Path('/usr/local/cpanel/Cpanel/API')\nfor path in root.glob('*.pm'):\n if any(word in path.name.lower() for word in ('encrypt','ssl','acme')):\n  try:\n   text=path.read_text()\n   print('Certificate module:',path.name,'; methods:',','.join(re.findall(r'^sub ([a-zA-Z0-9_]+)',text,re.M)))\n  except OSError: pass\n`);
   throw new Error('Host uses a separate certificate provider.');
 }
 let secure=false;
 for(let attempt=0;attempt<12;attempt++){
   try{const response=await fetch(`https://${host}/`,{redirect:'manual',signal:AbortSignal.timeout(10000)});const body=await response.text();if(response.status===200&&body.includes(release.expectedTitle)){secure=true;break;}}catch{}
   await new Promise(resolve=>setTimeout(resolve,10000));
 }
 if(!secure)throw new Error('Files deployed; TLS or DNS is still pending. Re-run after propagation.');
 await execute(args,`PAYLOAD = ${JSON.stringify(JSON.stringify({...payload,httpsOnly:true}))}\n${remote}`);
 const response=await fetch(`https://${host}/`,{signal:AbortSignal.timeout(20000)});
 if(!response.ok||!(await response.text()).includes(release.expectedTitle))throw new Error('Final HTTPS check failed.');
 console.log('Public HTTPS release verified.');
}finally{
 let cleanupFailed=false;
 if(added&&runnerIp)for(const direction of ['in','out'])if(!directions.has(direction))try{await api('SshWhitelist','remove',{address:runnerIp,port:22,direction});}catch{cleanupFailed=true;console.error('Temporary SSH exception cleanup needs checking.');}
 if(temporary)await rm(temporary,{recursive:true,force:true});
 if(cleanupFailed)throw new Error('SSH cleanup incomplete.');
}
