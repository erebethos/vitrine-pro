import {readFile,mkdtemp,writeFile,rm,chmod} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {isIP} from 'node:net';
import {connect} from 'node:tls';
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
async function api(module,method,params={},post=false){
 const url=new URL(`https://${server}:2083/execute/${module}/${method}`);
 const encoded=new URLSearchParams(Object.entries(params).map(([k,v])=>[k,String(v)]));
 if(!post)url.search=encoded.toString();
 let r;try{r=await fetch(url,{headers:post?{...headers,'Content-Type':'application/x-www-form-urlencoded'}:headers,method:post?'POST':'GET',body:post?encoded:undefined,redirect:'error',signal:AbortSignal.timeout(60000)});}catch{throw new Error(`Hosting API ${module}/${method}: network failure.`);}
 if(!r.ok)throw new Error(`Hosting API ${module}/${method}: HTTP ${r.status}.`);
 const raw=await r.json();const result=raw.result||raw;
 if(result.status!==1||result.errors?.length)throw new Error(`Hosting API ${module}/${method}: operation not confirmed.`);
 return result.data;
}
function roots(data,found=[]){if(data&&typeof data==='object'){if(data.documentroot)found.push(data.documentroot);for(const v of Object.values(data))if(typeof v==='object')roots(v,found);}return found;}
function findDomain(data,domain){if(data&&typeof data==='object'){if(data.domain===domain&&data.documentroot)return data;for(const value of Object.values(data)){if(typeof value==='object'){const match=findDomain(value,domain);if(match)return match;}}}return null;}
// Configuration only: never print visit counts, raw access logs, IPs or report URLs.
async function privateStatisticsConfiguration(){
 // AWStats listing has no UAPI equivalent; use the documented read-only API 2 operation.
 try{
  const url=new URL(`https://${server}:2083/json-api/cpanel`);
  for(const [key,value]of Object.entries({cpanel_jsonapi_user:user,cpanel_jsonapi_apiversion:'2',cpanel_jsonapi_module:'Stats',cpanel_jsonapi_func:'listawstats'}))url.searchParams.set(key,value);
  const response=await fetch(url,{headers,redirect:'error',signal:AbortSignal.timeout(30000)});
  const result=(await response.json()).cpanelresult;
  if(result?.event?.result!==1||!Array.isArray(result.data))throw new Error('Report listing unavailable.');
  console.log('Authenticated AWStats report listed:',result.data.some(item=>JSON.stringify(item).includes(host)));
 }catch{console.log('Authenticated report list could not be verified.');}
 try{await api('Stats','get_stats_daily',{domain:host});console.log('Authenticated daily statistics API available.');}
 catch{console.log('Daily statistics not yet available through API.');}
}
async function execute(args,input){await new Promise((resolve,reject)=>{const child=spawn('ssh',args,{stdio:['pipe','inherit','inherit'],timeout:180000});child.stdin.on('error',reject);child.stdin.end(input);child.on('error',reject);child.on('close',code=>code===0?resolve():reject(new Error(`Remote deployment failed (${code}).`)));});}
async function local(command,args,extra={}){await new Promise((resolve,reject)=>{const child=spawn(command,args,{stdio:'inherit',env:{...env,...extra},timeout:240000});child.on('error',reject);child.on('close',code=>code===0?resolve():reject(new Error('Certificate client failed.')));});}
async function tlsDays(){return new Promise(resolve=>{let done=false;const finish=value=>{if(!done){done=true;socket.destroy();resolve(value);}};const socket=connect({host,port:443,servername:host,rejectUnauthorized:true},()=>finish((Date.parse(socket.getPeerCertificate().valid_to)-Date.now())/86400000));socket.setTimeout(10000,()=>finish(0));socket.on('error',()=>finish(0));});}
if(env.STATIC_RENEW_ONLY==='true'&&(await tlsDays())>30){console.log('Certificate is valid; no renewal needed.');process.exit(0);}
let temporary,runnerIp,added=false;let directions=new Set();
try{
 let inventory=await api('DomainInfo','domains_data',{format:'list'});
 let domain=findDomain(inventory,host);
 if(!domain){
   await api('SubDomain','addsubdomain',{domain:host.split('.')[0],rootdomain:'jobandjudith.com',dir:host});
   inventory=await api('DomainInfo','domains_data',{format:'list'});domain=findDomain(inventory,host);
 }
 if(!domain||domain.documentroot.replace(/\/$/,'')!==target)throw new Error('Isolated document root not confirmed.');
 await privateStatisticsConfiguration();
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
 if(env.STATIC_RENEW_ONLY!=='true'){
   await execute(args,`PAYLOAD = ${JSON.stringify(JSON.stringify(payload))}\n${remote}`);
   console.log('Isolated static files installed.');
 }
 if((await tlsDays())<30){
   const venv=join(temporary,'certbot');
   await local('python3',['-m','venv',venv]);
   await local(join(venv,'bin','pip'),['install','--quiet','--disable-pip-version-check','certbot==5.11.0']);
   const config=join(temporary,'certificate-config');
   await local(join(venv,'bin','certbot'),['certonly','--non-interactive','--agree-tos','--register-unsafely-without-email','--manual','--preferred-challenges','http','--manual-auth-hook','node scripts/static-certbot-hook.mjs auth','--manual-cleanup-hook','node scripts/static-certbot-hook.mjs cleanup','--config-dir',config,'--work-dir',join(temporary,'certificate-work'),'--logs-dir',join(temporary,'certificate-logs'),'--cert-name','isolated-site','-d',host],{STATIC_SITE_HOST:host,STATIC_SITE_TARGET:target,STATIC_SSH_ARGS:JSON.stringify(args)});
   const folder=join(config,'live','isolated-site');
   const [cert,key,cabundle]=await Promise.all(['cert.pem','privkey.pem','chain.pem'].map(file=>readFile(join(folder,file),'utf8')));
   await api('SSL','install_ssl',{domain:host,cert,key,cabundle},true);
   console.log('Domain certificate installed through the hosting API.');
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
