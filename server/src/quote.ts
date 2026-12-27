/*
 * What others wrote goes into a prompt quoted, so no line of it can pass for
 * one of Autocode's own.
 */
export const quote = (text: string) =>
  text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n")
