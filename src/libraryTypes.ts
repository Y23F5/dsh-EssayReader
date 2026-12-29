export type Version = {
  id: string
  label: string
  paths: string[]
  available: boolean
  pages: number
  page: number
  marks: number
  translated: number
  sessions: number
}
export type Work = {
  id: string
  title: string
  author: string
  current: string
  versions: Version[]
  libraries: string[]
  candidates: string[]
  touched: number
}
export type Catalog = {
  root: string
  libraries: { id: string; name: string; folders: string[] }[]
  works: Work[]
  message?: string
}
export type Action =
  | { kind: 'status' }
  | { kind: 'create'; root: string; name: string }
  | { kind: 'open'; root: string }
  | { kind: 'new'; name: string }
  | { kind: 'rename'; library: string; name: string }
  | { kind: 'membership'; library: string; work: string; include: boolean }
  | { kind: 'folder'; library: string; path: string; include: boolean }
  | { kind: 'scan'; library: string }
  | { kind: 'import'; library: string; paths: string[] }
  | { kind: 'merge'; work: string; into: string }
  | { kind: 'split'; version: string }
  | { kind: 'relink'; version: string; path: string }
  | { kind: 'version'; version: string }
export type Receipt = {
  token: string
  title: string
  libraries: string[]
  versions: number
  marks: number
  translated: number
  sessions: number
  pins: number
}

export type Metadata = {
  title: string
  author: string
  pages: number
  doi?: string
  arxiv?: string
  sample?: string
}
export type Candidate = { token: string; file: string }
export type Listing = { catalog: Catalog; pending?: Candidate[] }
