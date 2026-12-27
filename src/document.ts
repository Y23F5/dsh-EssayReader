export const route = '/api/essay-reader/'
export type Place = { page: number; offset: number; zoom: number }
export type Paper = {
  id: string
  title: string
  author: string
  pages: number
  touched: number
  place: Place
}
export type Change = { kind: 'position'; place: Place } | { kind: 'title'; title: string }

export function update(paper: Paper, change: Change): Paper {
  switch (change.kind) {
    case 'position': return { ...paper, place: change.place }
    case 'title': return { ...paper, title: change.title }
  }
}
