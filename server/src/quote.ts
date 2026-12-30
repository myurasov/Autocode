/*
 * What others wrote goes into a prompt quoted, so no line of it can pass for
 * one of Autocode's own.
 */
export const quote = (text: string) =>
  text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n")

// At most so many characters, the last one "…" when it is cut; never half of
// one that takes two (an emoji).
export const clip = (line: string, most: number) =>
  line.length > most
    ? `${line.slice(0, most - 1).replace(/[\ud800-\udbff]$/, "")}…`
    : line

/*
 * A long text's start and end, `most` characters in all, with a word on what
 * is left out between them (1.8.3: how a run's reply ends counts too). The
 * end begins with a line, where one begins soon.
 */
export function middleOut(text: string, most: number): string {
  if (text.length <= most) return text
  const half = Math.floor((most - 60) / 2)
  const start = clip(text, half)
  let end = text.slice(-half)
  const line = end.indexOf("\n") + 1
  end =
    line && line < 2000
      ? end.slice(line)
      : `…${end.replace(/^[\udc00-\udfff]/, "")}`
  const out = text.length - start.length - end.length
  return `${start}\n\n(${out} characters left out)\n\n${end}`
}
