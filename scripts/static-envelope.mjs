import {createHash,createPrivateKey,createPublicKey,diffieHellman,hkdfSync,createDecipheriv} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
// Dedicated X25519 wrapping key, derived locally in CI. The SSH credential never leaves CI.
export function wrappingKey(sshKey){
  if(!sshKey?.includes('PRIVATE KEY'))throw new Error('Configured SSH key missing.');
  const seed=createHash('sha256').update('static-release-envelope-v1\0').update(sshKey.trim()).digest();
  return createPrivateKey({key:Buffer.concat([Buffer.from('302e020100300506032b656e04220420','hex'),seed]),format:'der',type:'pkcs8'});
}
export function deliveryPublicKey(sshKey){return createPublicKey(wrappingKey(sshKey)).export({format:'der',type:'spki'}).toString('base64');}
export function openEnvelope(envelope,sshKey){
  if(envelope.version!==1)throw new Error('Unsupported envelope.');
  const shared=diffieHellman({privateKey:wrappingKey(sshKey),publicKey:createPublicKey({key:Buffer.from(envelope.ephemeral,'base64'),format:'der',type:'spki'})});
  const key=hkdfSync('sha256',shared,Buffer.from(envelope.salt,'base64'),'static-release-v1',32);
  const cipher=createDecipheriv('aes-256-gcm',key,Buffer.from(envelope.iv,'base64'));
  cipher.setAuthTag(Buffer.from(envelope.tag,'base64'));
  const plaintext=Buffer.concat([cipher.update(Buffer.from(envelope.data,'base64')),cipher.final()]);
  return JSON.parse(gunzipSync(plaintext,{maxOutputLength:8*1024*1024}).toString('utf8'));
}
