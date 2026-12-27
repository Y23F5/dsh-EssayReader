import type { PDFDocumentProxy } from 'pdfjs-dist'
import { useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { Paper, Source, Anchor, Change } from './document.ts'
import { ReaderChat } from './dsh/index.tsx'

export function useReferences(paper:Paper, show:()=>void) {
  const [items, set] = useState<Source[]>([])
  const [reveal, jump] = useState<{session:string;turn:number}>()
  const [draft, fill] = useState<{key:string;text:string}>()
  function add(anchors:Anchor[], question='') {
    const next = [...items]
    let serial = Math.max(0,...paper.sources.concat(items).map(s=>Number(s.id.slice(1))))
    for (const {page,text,boxes,image} of anchors) {
      const same = (s:Source)=>s.page===page && s.text===text && JSON.stringify(s.boxes)===JSON.stringify(boxes)
      if (!next.some(same)) next.push(paper.sources.find(same) ?? {id:'R'+(++serial),page,text,boxes,image})
    }
    set(next)
    fill({key:crypto.randomUUID(),text:question})
    show()
  }
  return {items,add,draft,reveal,jump,drop:(id:string)=>set(list=>list.filter(s=>s.id!==id)),
    sent:()=>{set(list=>list.filter(s=>!items.includes(s)));fill(undefined)}}
}

// Resolve crops only for this submission. Stored citations retain PDF coordinates.
async function renderClip(doc:PDFDocumentProxy,source:Anchor) {
  const page = await doc.getPage(source.page)
  const b = source.boxes[0]!
  const size = page.getViewport({scale:1})
  const scale = Math.min(3,1800 / Math.max(size.width*b.w,size.height*b.h))
  const viewport = page.getViewport({scale})
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(viewport.width*b.w)
  canvas.height = Math.ceil(viewport.height*b.h)
  await page.render({canvas,viewport,transform:[1,0,0,1,-viewport.width*b.x,-viewport.height*b.y]}).promise
  return canvas.toDataURL('image/png')
}

export function Discussion({doc,ctx,paper,refs,edit,locate,side,panel}: {
  doc?:PDFDocumentProxy;ctx:Context;paper:Paper;refs:ReturnType<typeof useReferences>
  edit:(change:Change)=>Promise<void>;locate:(source:Source)=>void
  side?:string;panel:(side:'notes'|'chat')=>void
}) {
  const [opened, ready] = useState(false)
  if (!opened && side!=='chat') return null
  if (!opened) ready(true)
  return <aside className="er-aside er-discussion" hidden={side!=='chat'}>
    {refs.items.length>0 && <div className="er-material">
      {refs.items.some(s=>s.image) && <small>发送时将附上框选区域，请选用支持图片的模型。</small>}
      {refs.items.map(s=><div key={s.id}>
        <button onClick={()=>locate(s)} title={s.text}>[{s.id}] 第 {s.page} 页　{s.text}</button>
        <button aria-label={'移除引文 '+s.id} onClick={()=>refs.drop(s.id)}>×</button>
      </div>)}
    </div>}
    <ReaderChat ctx={ctx} reveal={refs.reveal} title={paper.title} sessionId={paper.sessions[0]} sessionIds={paper.sessions}
      onSession={session=>edit({kind:'thread',session})}
      references={refs.items.map(({id,text,page})=>({id,label:'第 '+page+' 页',text}))}
      draft={refs.draft}
      prepare={async()=>{
        const images=[]
        for (const item of refs.items) if (item.image) {
          if (!doc) throw Error('原页正在载入')
          images.push({name:item.id+'.png',url:await renderClip(doc,item)})
        }
        if(refs.items.length) await edit({kind:'sources',items:refs.items})
        return images
      }}
      onSent={refs.sent}
      onCite={id=>{
        const item=paper.sources.find(s=>s.id===id)
        if (item) locate(item)
      }}
      onPin={(session,turn,text,ids)=>{
        if (!paper.pins.some(pin=>pin.session===session && pin.turn===turn && pin.text===text))
          edit({kind:'pin',pin:{id:crypto.randomUUID(),session,turn,text,refs:ids}})
        panel('notes')
      }}/>
  </aside>
}
