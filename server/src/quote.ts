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
