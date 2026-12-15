import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { NativeImage } from 'electron'
import { compileModule } from '../packs/index.ts'
import { initialEvidence, observe } from '../activities/evidence.ts'
import { cropImage, ollamaVision, parseReading } from './index.ts'
const plan=compileModule(readFileSync('fixtures/modules/example.json'))
const reader=plan.document.recipe.reader
const frame={runId:'a',sourceId:'s',generation:1,atMs:1,sequence:1}
const cards=[
  {name:'Oak',center:0.85,confidence:1},
  {name:'Oak',center:0.05,confidence:0.99},
  {name:'Elm',center:0.33,confidence:0.47},
]
const recruit={facts:plan.document.examples[0].steps[0].facts,confidence:{phase:1,hp:1,armor:1,players:1},
  rows:{warband:cards,hand:[]}}
function reply() {
  return {status:200,bytes:new TextEncoder().encode(JSON.stringify({done:true,
    message:{role:'assistant',content:JSON.stringify(recruit)}}))}
}
test('phase precedes position. An empty hand, unseen shop, uncertain center and duplicate stay distinct',()=>{
  const data=parseReading(frame,reader,JSON.stringify(recruit))
  assert.deepEqual(data.rows,{warband:['Oak',null,'Oak'],hand:[]})
  assert.equal(data.positions.warband[0].center,0.05)
  assert.equal(data.positions.warband[2].center,0.85)
  assert.throws(()=>parseReading(frame,reader,JSON.stringify({...recruit,rows:{warband:[{name:'Oak',center:0.5,confidence:1,golden:true}]}})))
  const last=observe(plan,initialEvidence(frame),data,1)
  const combat={...recruit,facts:{...recruit.facts,phase:'combat'},rows:{opponent:cards}}
  const next=parseReading({...frame,sequence:2},reader,JSON.stringify(combat),new Set(['Elm']))
  assert.deepEqual(next.rows,{opponent:[null,null,null]})
  assert.deepEqual(observe(plan,last.state,next,2).state.lastRows.warband.rows,data.rows)
  assert.throws(()=>parseReading(frame,reader,JSON.stringify({...combat,rows:recruit.rows})))
  assert.throws(()=>parseReading(frame,reader,JSON.stringify({...recruit,confidence:{hp:0.7}})))
  assert.throws(()=>parseReading(frame,reader,JSON.stringify({...recruit,rows:{warband:[cards[1],cards[1]]}})))
})
test('no unapproved image upload, foreign or repeated frame. Clear crops and ignore a late provider',async()=>{
  let allowed=false,calls=0
  let done!:()=>void
  const deferred=new Promise<void>(resolve=>{done=resolve})
  const model=ollamaVision({source:frame,model:'local',allowed:()=>allowed,transport:async req=>{
    calls++
    assert.equal(req.path,'/api/chat')
    assert.equal(JSON.parse(String(req.body)).messages[0].images[0],'AQID')
    await deferred
    return reply()
  }})
  const crop=()=>Uint8Array.from([1,2,3])
  const abort=new AbortController()
  const image=crop()
  await assert.rejects(model.read(frame,image,reader,abort.signal))
  assert.deepEqual([...image],[0,0,0])
  allowed=true
  await assert.rejects(model.read({...frame,sourceId:'other'},crop(),reader,abort.signal))
  assert.equal(calls,0)
  const late=model.read({...frame,sequence:2},crop(),reader,abort.signal)
  abort.abort()
  done()
  await assert.rejects(late)
  const signal=new AbortController().signal
  await assert.rejects(model.read({...frame,sequence:2},crop(),reader,signal))
  const good=await model.read({...frame,sequence:3},crop(),reader,signal)
  assert.deepEqual(good.rows?.warband,['Oak',null,'Oak'])
  assert.equal(calls,2)
})
test('crop percentages stay inside the user-selected image before any analysis',()=>{
  const image={
    isEmpty:()=>false,getSize:()=>({width:100,height:50}),
    crop(area:unknown) {
      assert.deepEqual(area,{x:10,y:5,width:70,height:25})
      return {getSize:()=>({width:70,height:25}),toJPEG:()=>Buffer.of(255)}
    },
  } as unknown as NativeImage
  assert.equal(cropImage(image,{top:10,bottom:60,left:10,right:80}).length,1)
  assert.throws(()=>cropImage(image,{top:-10,bottom:60,left:10,right:80}))
})
test('vision prompt omits phase instructions for modules that do not declare a phase field',async()=>{
  const cooking=compileModule(readFileSync('examples/cooking/cooking.heymod')).document.recipe.reader
  let capturedPrompt=''
  const model=ollamaVision({source:frame,model:'local',allowed:()=>true,transport:async req=>{
    capturedPrompt=JSON.parse(String(req.body)).messages[0].content
    return {status:200,bytes:new TextEncoder().encode(JSON.stringify({done:true,
      message:{role:'assistant',content:JSON.stringify({facts:{step:1,technique:'whisking'},confidence:{step:1,technique:1},rows:{}})}}))}
  }})
  await model.read(frame,Uint8Array.from([1,2,3]),cooking,new AbortController().signal)
  assert.doesNotMatch(capturedPrompt,/Read phase first/)
})
