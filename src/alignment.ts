export type Line = { id: string; text: string }
const tokens = (s: string) =>
  s
    .normalize('NFKC')
    .replace(/[−–]/g, '-')
    .match(/\$[^$\n]+\$|\d+(?:\.\d+)?(?:%|‰)?/gu)
    ?.sort() ?? []
export function align(input: Line[], response: Line[]) {
  const wanted = new Set(input.map((s) => s.id))
  const result = new Map<string, string>()
  const conflicts = new Set<string>()
  for (const { id, text } of response) {
    if (!wanted.has(id)) continue
    if (result.has(id)) conflicts.add(id)
    result.set(id, text.trim())
  }
  return input.flatMap(({ id, text }) => {
    const translation = result.get(id)
    if (!translation || conflicts.has(id) || tokens(text).join('|') !== tokens(translation).join('|'))
      return []
    return [{ id, text: translation }]
  })
}
