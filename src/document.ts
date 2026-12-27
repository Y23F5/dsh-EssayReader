export const route = '/api/essay-reader/'
export type Place = { page: number; offset: number; zoom: number }
export type Box = { x:number; y:number; w:number; h:number }
export type Anchor = { page:number; text:string; boxes:Box[] }
export type Mark = Anchor & { id:string; color:'gold'|'mint'|'rose'|'blue'; note:string; question:boolean }
export type Paper = {
  id: string
  title: string
  author: string
  pages: number
  touched: number
  place: Place
  marks: Mark[]
}
export type Change =
  | { kind:'mark'; value:Mark }
  | { kind:'unmark'; id:string }
  | { kind: 'position'; place: Place } | { kind: 'title'; title: string }

export function update(paper: Paper, change: Change): Paper {
  switch (change.kind) {
    case 'mark': return {...paper, marks:[...paper.marks.filter(m=>m.id!==change.value.id),change.value]}
    case 'unmark': return {...paper, marks:paper.marks.filter(m=>m.id!==change.id)}
    case 'position': return { ...paper, place: change.place }
    case 'title': return { ...paper, title: change.title }
  }
}
