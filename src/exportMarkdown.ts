import { isTable } from './layout.ts'
import { markParts, type Paper, type Box } from './document.ts'
import type { Sentence } from './sentences.ts'

export const formats = { sentence: '逐句中英', paragraph: '逐段中英', chinese: '中文全文' }
export type Options = {
  format: keyof typeof formats
  visuals: boolean
  formulas: boolean
  references: boolean
  marks: boolean
}
export const defaults: Options = {
  format: 'sentence',
  visuals: true,
  formulas: true,
  references: true,
  marks: false,
}
export type Row = Pick<Sentence, 'key' | 'text' | 'group' | 'kind'>
export type Sheet<T extends Row = Row> = { rows: T[]; unreadable: boolean }
export type Illustration = { kind: 'visual' | 'formula' | 'mark'; key: string; data: string }
export type ExportPage = Sheet & { images: Illustration[] }

const refs =
  /^(?:\d+\.?\s*)?(?:references|bibliography|works cited|参考文献)\s*[:：.]?\s*(?=$|\[\d+\]|\d+\.\s)/i
const section =
  /^(?:abstract|introduction|conclusions?|acknowledg(?:e)?ments?|appendix(?:\s+[A-Z][.: ]*.*)?|supplement(?:ary material)?|摘要|引言|结论|致谢|附录.*)$/i
const caption = /^(?:(?:fig(?:ure)?\.?|table)\s+(?:[A-Z]?\d+|[IVX]+)[.:]|[图表]\s*\d+[.：\s])/i
export function isMath(text: string) {
  return /^(?:\$\$[^$]+\$\$|\$[^$]+\$|\\\[[\s\S]+\\\]|\\\([\s\S]+\\\))$/.test(text.trim())
}

// A continued sentence has the same key on both pages. Keep only its first occurrence.
export function plan<T extends Row>(paper: Paper, pages: Sheet<T>[], options: Options) {
  const translations = new Map(paper.translations.map((t) => [t.key, t]))
  const captures = new Map<number, { id: string; boxes: Box[] }[]>()
  if (options.marks)
    for (const m of paper.marks) {
      for (const [i, part] of markParts(m).entries()) {
        if (!part.image || !part.boxes.length) continue
        const page = captures.get(part.page) ?? []
        page.push({ id: captureKey(m.id, i), boxes: part.boxes })
        captures.set(part.page, page)
      }
    }
  const seen = new Set<string>()
  let reference = false,
    total = 0,
    done = 0,
    unreadable = 0
  const sheets = pages.map((page, index) => {
    if (page.unreadable) unreadable++
    const rows = page.rows.flatMap((row) => {
      if (seen.has(row.key)) return []
      seen.add(row.key)
      const raw = row.text.trim()
      const refTitle = refs.exec(raw)?.[0]
      if (refTitle) reference = true
      else if (reference && /^(?:[A-Z]\.?\s+)?(?:appendix\b|supplement(?:ary)?\b|附录|补充材料)/i.test(raw))
        reference = false
      if (reference && !options.references) return []
      const heading = !reference && (section.test(raw) || row.kind === 'heading')
      const formula = !reference && (row.kind === 'formula' || isMath(raw))
      const figure = !reference && (row.kind === 'caption' || caption.test(raw))
      if ((formula && !options.formulas) || (figure && !options.visuals)) return []
      const record = translations.get(row.key)
      const translation =
        record?.source.text === row.text ? record.personal?.trim() || record.text.trim() : ''
      if (!formula && !reference) {
        total++
        if (translation) done++
      }
      return [{ ...row, heading, formula, figure, reference, refTitle, translation }]
    })
    const number = index + 1
    const marks = options.marks ? paper.marks.filter((m) => m.page === number) : []
    const hiddenReferences = reference && !options.references && !rows.length
    return {
      number,
      rows,
      marks,
      captures: captures.get(number) ?? [],
      unreadable: page.unreadable,
      hiddenReferences,
    }
  })
  return { sheets, done, total, unreadable }
}

function captureKey(id: string, index: number) {
  return index ? id + ':' + index : id
}

// PDF text and annotations are untrusted. Preserve recognized math spans, never raw HTML or embeds.
function prose(value: string) {
  return value
    .replace(/[\u0000-\u001f]+/g, ' ')
    .trim()
    .split(/(\$\$[^$]+\$\$|\$[^$]+\$|\\\[.*?\\\]|\\\(.*?\\\))/g)
    .map((s, i) =>
      i % 2 && !/<[!/?a-z]/i.test(s)
        ? s
        : s
            .replace(/[&<>]/g, (c) => '&#' + c.charCodeAt(0) + ';')
            .replace(/[\\`*_|~[\]]/g, '\\$&')
            .replace(/^([#>+\-]|\d+[.)])(?=\s)/, (m) => m.replace(/.$/, '\\$&')),
    )
    .join('')
}

export function markdown(paper: Paper, pages: ExportPage[], options: Options, pdf: string, assets: string) {
  const layout = plan(paper, pages, options)
  const lines = ['# ' + prose(paper.title)]
  if (paper.author) lines.push(prose(paper.author))
  lines.push(formats[options.format] + ' · 已译 ' + layout.done + ' / ' + layout.total + ' 句')
  for (const sheet of layout.sheets) {
    const { number, rows, marks } = sheet
    const images = pages[number - 1]!.images
    if (sheet.hiddenReferences && !marks.length) continue
    lines.push('## [第 ' + number + ' 页](<' + pdf + '#page=' + number + '>)')
    if (sheet.unreadable) lines.push('本页未提取到文字，请查看原页。')
    function embed(kind: Illustration['kind'], key: string, label: string, page = number) {
      const i = pages[page - 1]?.images.findIndex((img) => img.kind === kind && img.key === key)
      if (i === undefined || i < 0) return false
      lines.push('![' + label + ' · 第 ' + page + ' 页](' + assets + '/' + imageName(page, i) + ')')
      return true
    }
    const placed = new Set<string>()
    let tableKey = ''
    function tableEnd() {
      if (tableKey) embed('visual', tableKey, '原表')
      tableKey = ''
    }
    for (let i = 0; i < rows.length; ) {
      const first = rows[i++]!
      if (i > 1 && first.group !== rows[i - 2]!.group) tableEnd()
      if (first.formula) {
        if (isMath(first.text) || !embed('formula', first.key, '公式')) lines.push(prose(first.text))
        continue
      }
      if (
        first.figure &&
        options.visuals &&
        images.some((img) => img.kind === 'visual' && img.key === first.key)
      ) {
        placed.add(first.key)
        if (isTable(first.text)) tableKey = first.key
        else embed('visual', first.key, '原图')
      }
      const group = [first]
      if (options.format !== 'sentence' || first.reference) {
        while (
          i < rows.length &&
          rows[i]!.group === first.group &&
          !rows[i]!.formula &&
          rows[i]!.reference === first.reference &&
          rows[i]!.heading === first.heading
        )
          group.push(rows[i++]!)
      }
      const source = group.map((r) => prose(r.text)).join(' ')
      const translated = group.map((r) => prose(r.translation) || '〔第 ' + number + ' 页未译〕').join('')
      if (first.reference) {
        if (first.refTitle) lines.push('### 参考文献')
        // PDF text order sometimes combines the heading and the first reference into one row.
        const citation = group
          .map((r) => prose(r.text.trim().slice(r.refTitle?.length ?? 0)))
          .join(' ')
          .trim()
        if (citation) lines.push(citation)
      } else if (first.heading)
        lines.push('### ' + (options.format === 'chinese' ? translated : source + ' · ' + translated))
      else if (options.format === 'chinese') lines.push(translated)
      else lines.push(source, '> ' + translated)
    }
    tableEnd()
    for (const img of images)
      if (img.kind === 'visual' && options.visuals && !placed.has(img.key))
        embed('visual', img.key, '原图表或原页')
    if (marks.length) lines.push('### 批注')
    for (const mark of marks) {
      for (const [i, part] of markParts(mark).entries()) {
        if (part.image && embed('mark', captureKey(mark.id, i), prose(part.text || '批注选区'), part.page))
          continue
        lines.push('> 第 ' + part.page + ' 页 · ' + prose(part.text || '批注选区'))
      }
      if (mark.note) lines.push(mark.note.split(/\r?\n/).map(prose).join('  \n'))
    }
  }
  return lines.join('\n\n') + '\n'
}
export function imageName(page: number, i: number) {
  return 'p' + page + '-' + (i + 1) + '.png'
}
