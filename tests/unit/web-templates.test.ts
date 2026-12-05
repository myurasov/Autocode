/*
 * An @ in the text of a web UI template (the review of 1.4.0). In an
 * Angular template an @ starts a block (@if, @for, @switch...). The Help
 * page said "claude-agent/fable@high" with the @ as it is typed: today's
 * compiler reads that as text, but a stricter one may read "@high" as a
 * block that is not closed, and the page would not build. So an @ that is
 * to be read is written &#64;, as the Help page already did for a
 * session's title ("@kaggle:housing:lead"); the page shows the same.
 */
import { expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"

const app = resolve(import.meta.dir, "../../web/src/app")

// What may follow an @ in a template: Angular's own blocks.
const BLOCKS = [
  "if",
  "else",
  "for",
  "empty",
  "switch",
  "case",
  "default",
  "defer",
  "placeholder",
  "loading",
  "error",
  "let",
]

// Every template's text: the pages' HTML files, and the components' own.
function templates(dir = app): { file: string; text: string }[] {
  const out: { file: string; text: string }[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    const file = relative(app, path)
    if (entry.isDirectory()) out.push(...templates(path))
    else if (/\.html$/.test(entry.name))
      out.push({ file, text: readFileSync(path, "utf8") })
    else if (/\.ts$/.test(entry.name) && !/\.spec\.ts$/.test(entry.name))
      for (const m of readFileSync(path, "utf8").matchAll(
        /\btemplate:\s*`([^`]*)`/g,
      ))
        out.push({ file, text: m[1]! })
  }
  return out.sort((a, b) => (a.file < b.file ? -1 : 1))
}

// Each @ of a template that starts no block, with the words around it.
function bare(text: string): string[] {
  // a comment is not parsed: an @ in it is a word of ours
  const read = text.replace(/<!--[\s\S]*?-->/g, "")
  const out: string[] = []
  for (const m of read.matchAll(/@([A-Za-z]*)/g)) {
    if (BLOCKS.includes(m[1]!)) continue
    const at = m.index
    out.push(read.slice(Math.max(0, at - 20), at + 12).replace(/\s+/g, " "))
  }
  return out
}

test("an @ that a template shows is written &#64;: only Angular's blocks start with an @", () => {
  const all = templates()
  // the pages are found, and their blocks are no finds
  expect(all.length).toBeGreaterThan(20)
  expect(all.some((t) => /@if \(/.test(t.text))).toBe(true)
  expect(
    all.flatMap((t) => bare(t.text).map((found) => `${t.file}: ${found}`)),
  ).toEqual([])
  // the test's own eyes: what it must find, and what it must not
  expect(bare("like claude-agent/fable@high. It")).toEqual([
    "e claude-agent/fable@high. It",
  ])
  expect(bare("after an @ comes")).toEqual(["after an @ comes"])
  expect(
    bare("@if (a) { x } @else if (b) { y } @else { z } <!-- an @ -->"),
  ).toEqual([])
  expect(bare("like claude-agent/fable&#64;high")).toEqual([])
})
