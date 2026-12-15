import { createHash, verify } from 'node:crypto'
import type { RegistryEntry, RegistryIndex, RegistryPort, SignedRecord } from '../contracts/modules.ts'
import type { ModuleLibrary } from '../library/index.ts'
import { compareEditions, compileModule, packByteLimit } from '../packs/index.ts'
import { check, decode, object, publicId } from '../packs/parse.ts'

export interface Link { qualifiedId: string; edition: string }
export function moduleLink(input: string): Link | undefined {
  if (input.length > 256 || input.trim() !== input) return
  const found = /^heysimp:\/\/module\/([a-z0-9.-]+)\?version=([0-9.]+)$/.exec(input)
  if (!found) return
  try {
    const qualifiedId = publicId(found[1], 'module', true)
    compareEditions(found[2], found[2])
    return {qualifiedId, edition:found[2]}
  } catch { return }
}

export interface Registry {
  origin: string
  keys: ReadonlyMap<string, string>
  port: RegistryPort
  now?(): number
}
const hex = /^[0-9a-f]{64}$/
const maximum = 512 * 1024
const label = (value: unknown, limit: number) => typeof value === 'string' && value.length <= limit
function signed(record: SignedRecord, keys: Registry['keys']) {
  const key = keys.get(record?.keyId)
  if (!key || typeof record.payload !== 'string' || Buffer.byteLength(record.payload) > packByteLimit
    || typeof record.signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(record.signature)
    || !verify(null,Buffer.from(record.payload),key,Buffer.from(record.signature,'base64'))) {
    throw Error('Cannot verify this catalog signature.')
  }
  return object(decode(record.payload), 'record')
}
function indexOf(record: SignedRecord, keys: Registry['keys']): RegistryIndex {
  const index = signed(record, keys)
  check(index.version===1 && Number.isSafeInteger(index.sequence) && Number.isSafeInteger(index.expiresAt)
    && Array.isArray(index.entries) && index.entries.length <= 512 &&
    Array.isArray(index.revocations) && index.revocations.length <= 1024,'catalog','Invalid catalog index.')
  const ids = new Set<string>()
  for (const value of index.entries) {
    const item = object(value,'listing')
    const name = publicId(item.qualifiedId,'module',true)
    const id = name + '@' + item.edition
    check(item.version === 1 && name.slice(0,name.lastIndexOf('.')) === item.publisherId
      && typeof item.edition==='string' && !ids.has(id) && Array.isArray(item.hostVersions)
      && item.hostVersions.every(Number.isSafeInteger) && label(item.title,80) && label(item.summary,300)
      && label(item.changelog,1500) && Array.isArray(item.tags) && item.tags.length <= 16
      && item.tags.every(t=>label(t,64)) && typeof item.digest==='string' && hex.test(item.digest)
      && typeof item.size==='number' && Number.isInteger(item.size) && item.size>0 && item.size<=packByteLimit,
    'listing','Invalid listing or duplicate edition.')
    compareEditions(item.edition,item.edition)
    ids.add(id)
  }
  for (const v of index.revocations) {
    check(v && typeof v.digest==='string' && hex.test(v.digest) && label(v.reason,512),'revocation','Invalid digest or reason.')
  }
  return index as unknown as RegistryIndex
}

/** The build supplies a single pinned registry and public verification keys. No startup requests. */
export function distributor(library:ModuleLibrary, options: Registry, changed = () => {}) {
  const { keys,origin,port,now=Date.now }=options
  let active: AbortController | undefined
  let cache: RegistryIndex | undefined
  let checkedAt: number | undefined
  let staged: { reviewId:string; entry:RegistryEntry } | undefined
  const prior=library.registry.read(origin)
  if (prior) {
    try {
      cache=indexOf(prior.signedIndex,keys)
      if (cache.sequence!==prior.sequence) cache=undefined
      else checkedAt=prior.checkedAt
    } catch { /* A rotated key requires an explicit refresh. Keep the durable high-water mark. */ }
  }
  async function operation<T>(work:(signal:AbortSignal)=>Promise<T>) {
    active?.abort()
    const owner=new AbortController()
    active=owner
    const timeout=setTimeout(()=>owner.abort(),15000)
    try {
      const result=await work(owner.signal)
      owner.signal.throwIfAborted()
      return result
    } finally {
      clearTimeout(timeout)
      if(active===owner) active=undefined
    }
  }
  async function refresh(signal:AbortSignal) {
    const record=await port.index(signal)
    signal.throwIfAborted()
    const next=indexOf(record,keys)
    const time=now()
    if(next.expiresAt <= time) throw Error('This catalog has expired. Refresh to check availability.')
    library.registry.save(origin,{sequence:next.sequence,checkedAt:time,signedIndex:record},next.revocations)
    checkedAt=time
    cache=next
    changed()
    return next
  }
  function match(link:Link) {
    const entry=cache?.entries.find(e=>e.qualifiedId===link.qualifiedId && e.edition===link.edition)
    if (!entry || !cache || cache.expiresAt<=now() || library.registry.revoked(entry.digest)) return
    return entry
  }
  function available(entry:RegistryEntry) {
    const current=match(entry)
    return current?.digest===entry.digest && current.size===entry.size && current.hostVersions.includes(2)
  }
  async function load(link:Link,target?:string) {
    if (library.state().review) throw Error('Finish your current review first.')
    return operation(async signal=>{
      await refresh(signal)
      const entry=match(link)
      if (!entry) throw Error('The requested edition is unavailable, withdrawn or revoked.')
      if (!entry.hostVersions.includes(2)) throw Error('Incompatible edition. Choose a version for this desktop.')
      const proof=await port.release(entry.qualifiedId,entry.edition,signal)
      signal.throwIfAborted()
      const release=signed(proof,keys)
      for(const field of ['version','digest','publisherId','qualifiedId','edition','size','hostVersions'] as const) {
        if(JSON.stringify(release[field])!==JSON.stringify(entry[field])) throw Error('The release record changed.')
      }
      const bytes=await port.file(entry.digest,signal)
      signal.throwIfAborted()
      if (bytes.length!==entry.size || createHash('sha256').update(bytes).digest('hex')!==entry.digest) {
        throw Error('The downloaded bytes differ from the reviewed file.')
      }
      const plan=compileModule(bytes)
      if(plan.document.title!==entry.title || plan.document.summary!==entry.summary) throw Error('The listing changed.')
      const review=library.previewVerified(bytes,proof,()=>available(entry),target)
      staged={entry,reviewId:review.reviewId}
      return review
    })
  }
  async function confirm(id:string) {
    const before=staged
    if (!before || before.reviewId!==id) throw Error('Load the verified release again.')
    return operation(async signal=>{
      await refresh(signal)
      signal.throwIfAborted()
      if (staged!==before || !available(before.entry)) throw Error('Release unavailable. Nothing installed.')
      const installed=library.confirm(id)
      staged=undefined
      return installed
    })
  }
  function updates() {
    return library.state().installed.flatMap(copy=>{
      if (copy.origin!=='catalog') return []
      const entry=cache?.entries.filter(e=>e.qualifiedId===copy.qualifiedId && available(e)
        && compareEditions(e.edition,copy.edition)>0).sort((a,b)=>compareEditions(b.edition,a.edition))[0]
      return entry ? [{entry,installationId:copy.installationId}] : []
    })
  }
  return {load, confirm, updates, refresh:()=>operation(refresh), cancel:()=>active?.abort(),
    snapshot:()=>({entries:structuredClone(cache?.entries ?? []),checkedAt,expired:!cache || cache.expiresAt<=now()})}
}

export function registryHTTP(origin:string, request=fetch): RegistryPort {
  const url=new URL(origin)
  if (url.origin!==origin || (url.protocol!=='https:' && !(url.hostname==='127.0.0.1' && url.protocol==='http:'))) {
    throw Error('Invalid registry destination.')
  }
  async function get(path:string,signal:AbortSignal,limit:number) {
    const res=await request(origin+path,{redirect:'error',credentials:'omit',cache:'no-store',signal})
    if(!res.ok || res.redirected || !res.body || Number(res.headers.get('content-length'))>limit) {
      await res.body?.cancel()
      throw Error('Catalog unavailable. Retry or import a local file.')
    }
    const reader=res.body.getReader()
    const out=new Uint8Array(limit)
    let size=0
    try {
      while(true) {
        signal.throwIfAborted()
        const part=await reader.read()
        if(part.done) return out.slice(0,size)
        if(size+part.value.length>limit) throw Error('Download exceeds the size limit.')
        out.set(part.value,size)
        size+=part.value.length
      }
    } finally { await reader.cancel().catch(()=>{}) }
  }
  async function record(path:string, signal:AbortSignal) {
    const bytes=await get(path,signal,maximum)
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)) as SignedRecord
  }
  return {
    index:signal=>record('/v1/index',signal),
    release:(id,edition,signal)=>record('/v1/modules/'+encodeURIComponent(id)+'/releases/'+encodeURIComponent(edition),signal),
    file:(digest,signal)=>get('/v1/files/'+digest,signal,packByteLimit),
  }
}
