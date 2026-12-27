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
    for (const {page,text,boxes} of anchors) {
      const same = (s:Source)=>s.page===page && s.text===text && JSON.stringify(s.boxes)===JSON.stringify(boxes)
      if (!next.some(same)) next.push(paper.sources.find(same) ?? {id:'R'+(++serial),page,text,boxes})
    }
    set(next)
    fill({key:crypto.randomUUID(),text:question})
    show()
  }
  return {items,add,draft,reveal,jump,drop:(id:string)=>set(list=>list.filter(s=>s.id!==id)),
    sent:()=>{set(list=>list.filter(s=>!items.includes(s)));fill(undefined)}}
}

export function Discussion({ctx,paper,refs,edit,locate,side,panel}: {
  ctx:Context;paper:Paper;refs:ReturnType<typeof useReferences>
  edit:(change:Change)=>Promise<void>;locate:(source:Source)=>void
  side?:string;panel:(side:'notes'|'chat')=>void
}) {
  const [opened, ready] = useState(false)
  if (!opened && side!=='chat') return null
  if (!opened) ready(true)
  return <aside className="er-aside er-discussion" hidden={side!=='chat'}>
    {refs.items.length>0 && <div className="er-material">
      {refs.items.map(s=><div key={s.id}>
        <button onClick={()=>locate(s)} title={s.text}>[{s.id}] 第 {s.page} 页　{s.text}</button>
        <button aria-label={'移除引文 '+s.id} onClick={()=>refs.drop(s.id)}>×</button>
      </div>)}
    </div>}
    <ReaderChat ctx={ctx} reveal={refs.reveal} title={paper.title} sessionId={paper.sessions[0]} sessionIds={paper.sessions}
      onSession={session=>edit({kind:'thread',session})}
      references={refs.items.map(({id,text,page})=>({id,label:'第 '+page+' 页',text}))}
      draft={refs.draft}
      prepare={async()=>{if(refs.items.length) await edit({kind:'sources',items:refs.items})}}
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
