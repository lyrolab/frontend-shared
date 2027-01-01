/** A stretch of the original file, with the edits inside it applied. */
export type Range = readonly [start: number, end: number]

export interface Edit {
  start: number
  end: number
  parts: (string | Range)[]
  /** Edits of one unit are kept or dropped together. */
  unit: Unit
}

/** A change that stands by itself, such as one handler. */
export interface Unit {
  at: number
  what: string
  /** Why it is left as it was. */
  refused?: string
  /** The change it is a part of, without which it is not made. */
  within?: Unit
  /** The answers of a handler that its file writes, moved to a fixture or not. */
  answers: Unit[]
}

export const stands = ({ refused, within }: Unit): boolean =>
  refused === undefined && (!within || stands(within))

interface Written {
  text: string
  /** Where each edit ended up in the text. */
  places: { start: number; end: number; unit: Unit; edit: Edit }[]
}

/** Applies the edits of the units that stand. An edit may keep parts of what it replaces. */
export const applyEdits = (source: string, edits: Edit[]): Written => {
  const standing = edits
    .filter(({ unit }) => stands(unit))
    .toSorted((a, b) => a.start - b.start || b.end - a.end)
  const places: Written["places"] = []
  let text = ""

  const write = ([start, end]: Range, outer?: Edit) => {
    let at = start
    for (const edit of standing) {
      if (edit === outer || edit.start < at || edit.end > end) continue
      // An edit of the same stretch comes from outside this one.
      if (outer && edit.start <= outer.start && edit.end >= outer.end) continue
      text += source.slice(at, edit.start)
      const from = text.length
      for (const part of edit.parts)
        if (typeof part === "string") text += part
        else write(part, edit)
      places.push({ start: from, end: text.length, unit: edit.unit, edit })
      at = edit.end
    }
    text += source.slice(at, end)
  }
  write([0, source.length])
  return { text, places }
}

/** The innermost unit at a position of the written text. */
export const unitAt = ({ places }: Written, position: number) =>
  places
    .filter(({ start, end }) => start <= position && position <= end)
    .toSorted((a, b) => a.end - a.start - (b.end - b.start))[0]?.unit

/** Where a position of the written text was before: within an edit, where that edit starts. */
export const placeBefore = ({ places }: Written, position: number) => {
  const around = places.findLast(
    ({ start, end }) => start <= position && position < end,
  )
  if (around) return around.edit.start
  const last = places.findLast(({ end }) => end <= position)
  return last ? last.edit.end + position - last.end : position
}
