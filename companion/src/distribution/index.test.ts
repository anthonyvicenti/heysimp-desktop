import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash,generateKeyPairSync,sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { openSceneStore } from '../storage/index.ts'
import { openModuleLibrary } from '../library/index.ts'
import { distributor,moduleLink,registryHTTP } from './index.ts'

function rig() {
  const db=openSceneStore(':memory:')
  const library=openModuleLibrary(db)
  const {privateKey,publicKey}=generateKeyPairSync('ed25519')
  const record=(data:object)=>{
    const payload=JSON.stringify(data)
    return {payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64'),keyId:'demo'}
  }
  const bytes=readFileSync('fixtures/modules/example.json')
  const {publisherId,moduleId,edition,title,summary}=JSON.parse(bytes.toString())
  const digest=createHash('sha256').update(bytes).digest('hex')
  const release={version:1,qualifiedId:publisherId+'.'+moduleId,publisherId,edition,digest,hostVersions:[2],size:bytes.length}
  const entry={...release,title,summary,tags:[],changelog:''}
  const index={version:1,sequence:4,expiresAt:100,entries:[entry],revocations:[] as {digest:string;reason:string}[]}
  const calls:string[]=[]
  const port={
    async index(){calls.push('index');return record(index)},
    async release(){calls.push('release');return record(release)},
    async file():Promise<Uint8Array>{calls.push('file');return bytes},
  }
  const client=distributor(library,{origin:'test',port,now:()=>1,keys:new Map([['demo',publicKey.export({type:'spki',format:'pem'}).toString()]])})
  return {client,library,release,entry,calls,index,bytes,port,close:()=>db.close()}
}
test('cold links cannot fetch, substitute editions, or pass extra launch options',()=>{
  const r=rig()
  const url='heysimp://module/example.studio.battlegrounds?version=1.0.0'
  assert.equal(moduleLink(url)?.edition,'1.0.0')
  for (const invalid of [url+'#',url+'\n',url+'&version=1.0.1',url+' --new',url.replace('1.0.0','1.01.0'),'https://example.invalid/']) {
    assert.equal(moduleLink(invalid),undefined)
  }
  assert.deepEqual(r.calls,[])
  r.close()
})
test('exact reviewed bytes install off. Withdrawal at confirmation, stale sequence and signature changes fail',async t=>{
  const r=rig()
  t.after(r.close)
  const {reviewId}=await r.client.load(r.entry)
  r.index.entries=[]
  r.index.sequence++
  await assert.rejects(r.client.confirm(reviewId),/unavailable/)
  r.library.cancel(reviewId)
  assert.deepEqual(r.library.state().installed,[])
  r.index.sequence--
  await assert.rejects(r.client.refresh(),/Stale/)
  r.index.sequence+=2
  r.index.entries=[r.entry]
  const preview=await r.client.load(r.entry)
  await r.client.confirm(preview.reviewId)
  assert.equal(r.library.state().installed[0].origin,'catalog')
  const signed=await r.port.index()
  r.port.index=async()=>({...signed,payload:signed.payload+' '})
  await assert.rejects(r.client.refresh(),/signature/)
  assert.equal(r.client.snapshot().entries.length,1)
})
test('expiry, wrong file, cancellation, compatibility and revocation never become a local fallback',async t=>{
  const r=rig()
  t.after(r.close)
  r.index.expiresAt=1
  await assert.rejects(r.client.refresh(),/expired/)
  r.index.expiresAt=100
  r.entry.hostVersions=[3]
  await assert.rejects(r.client.load(r.entry),/Incompatible/)
  r.index.sequence++
  r.entry.hostVersions=[2]
  r.port.file=async()=>Buffer.alloc(r.bytes.length)
  await assert.rejects(r.client.load(r.entry),/differ/)
  r.port.file=async()=>{r.client.cancel();return r.bytes}
  await assert.rejects(r.client.load(r.entry))
  r.index.sequence++
  r.index.revocations.push({digest:r.release.digest,reason:'Withdrawn'})
  await r.client.refresh()
  assert.throws(()=>r.library.preview(r.bytes),/revoked/)
  assert.equal(r.library.state().review,undefined)
})
test('HTTP streaming caps actual bytes even if the stated length is short',async()=>{
  const port=registryHTTP('https://example.invalid',async()=>new Response(new Uint8Array(262145),{headers:{'content-length':'2'}}))
  await assert.rejects(port.file('a'.repeat(64),new AbortController().signal),/limit/)
})
