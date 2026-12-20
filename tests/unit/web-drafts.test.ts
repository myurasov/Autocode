/*
 * The web UI's text fields and the reload after an upgrade (1.3.2; the
 * owner, 2026-11-30: "implement now web ui auto-refresh when new autocode
 * version is available"). The page reloads itself, but not while a text
 * that is not sent would be lost: a multi-line text box with text, or a
 * single-line field that the templates mark as a draft (data-draft, on the
 * field or on a part of the page around it). The review before 1.3.2
 * found that going by the cursor lost an answer in one's own words, a
 * reason, a note or a check's command. So every single-line text field is
 * one of three things, and a new field makes this test ask which:
 *   draft   it holds a text until that is sent; emptied or gone after
 *   filter  it stands in a toolbar and filters what is shown
 *   keeps   it keeps its value after a send (a form's Agent ID)
 * And the page that the server serves gets the server's version, escaped.
 */
import { expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { withVersion } from "@autocode/server/web"

const app = resolve(import.meta.dir, "../../web/src/app")

// Every template: the pages' HTML files, and the components' own.
function templates(dir = app): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...templates(path))
    else if (/\.html$/.test(entry.name)) out.push(path)
    else if (/\.ts$/.test(entry.name) && !/\.spec\.ts$/.test(entry.name))
      if (/template:\s*`/.test(readFileSync(path, "utf8"))) out.push(path)
  }
  return out.sort()
}

interface Field {
  file: string
  name: string
  marked: boolean
}

// The Inbox's choices of a question: the one field whose kind is computed.
const CHOICE = `[type]="q.multiple ? 'checkbox' : 'radio'"`

// The single-line text fields of a template: each <input> that is no
// checkbox or radio button, by its id or its label.
function fields(path: string): Field[] {
  const text = readFileSync(path, "utf8")
  const out: Field[] = []
  for (const m of text.matchAll(/<input\b([^>]*?)\/?>/gs)) {
    const tag = m[1]!.replace(/\s+/g, " ")
    const type = /\btype="([^"]+)"/.exec(tag)?.[1] ?? "text"
    if (type === "checkbox" || type === "radio") continue
    // a kind that the template decides: only the question's choices, a
    // checkbox or a radio button each (another such field is a text field
    // until this test is told otherwise)
    if (tag.includes(CHOICE)) continue
    const name =
      /\bid="([^"]+)"/.exec(tag)?.[1] ??
      /\baria-label="([^"]+)"/.exec(tag)?.[1] ??
      /\[attr\.aria-label\]="([^"]+)"/.exec(tag)?.[1] ??
      "?"
    out.push({
      file: relative(app, path),
      name,
      marked: /\bdata-draft\b/.test(tag),
    })
  }
  return out
}

/*
 * What each field is. "around": the mark is on a part of the page around
 * the field (checked below), since the field's own component is shared.
 */
const KINDS: Record<string, "draft" | "filter" | "keeps" | "around"> = {
  // Agents: the filter; a description while it is edited; the model and
  // effort typed into the model form (1.4.0), gone once they are set
  "agents/agents-page.html #match": "filter",
  "agents/agents-page.html #Description": "draft",
  "agents/agents-page.html #agent-model": "draft",
  "agents/agents-page.html #agent-effort": "draft",
  "costs/costs-page.html #cost-match": "filter",
  "costs/costs-page.html #cost-days": "filter",
  // Graph (1.4.0): its filter and its days, kept in the address
  "graph/graph-page.html #graph-match": "filter",
  "graph/graph-page.html #graph-days": "filter",
  "history/history-page.html #history-match": "filter",
  // Inbox: an answer in one's own words, a reason, a note
  "inbox/inbox-page.html #inbox-match": "filter",
  "inbox/inbox-page.html #freeLabel(item, qi)": "draft",
  "inbox/inbox-page.html #Reason to reject": "draft",
  "inbox/inbox-page.html #Note": "draft",
  // Jobs: Set empties these five; the host, the model, who gets the
  // result, the time limit and the cap of a run stay
  "jobs/jobs-page.html #job-name": "draft",
  "jobs/jobs-page.html #job-description": "draft",
  "jobs/jobs-page.html #job-model": "keeps",
  "jobs/jobs-page.html #job-variant": "draft",
  "jobs/jobs-page.html #job-agent": "draft",
  "jobs/jobs-page.html #job-trigger": "draft",
  "jobs/jobs-page.html #job-to": "keeps",
  "jobs/jobs-page.html #job-timeout": "keeps",
  "jobs/jobs-page.html #job-run-usd": "keeps",
  // 1.6.0: how many of a job's runs may work at the same time
  "jobs/jobs-page.html #job-max-runs": "keeps",
  "locks/locks-page.html #lock-match": "filter",
  // Messages: the recipient stays after a send
  "messages/messages-page.html #message-from": "filter",
  "messages/messages-page.html #message-to": "filter",
  "messages/messages-page.html #send-to": "keeps",
  "messages/messages-page.html #send-subject": "draft",
  // Settings: the agent of a new value; a rule's pattern in its editor;
  // the lookup is a toolbar's; a value's field is shared (around)
  "settings/agent-values.html #agent-value-id": "draft",
  // the model fallback's form (1.5.0): a row's two models, emptied once
  // the row is sent
  "settings/model-fallback.html #fallback-model": "draft",
  "settings/model-fallback.html #fallback-substitute": "draft",
  // 1.6.0: the effort that every agent gets there, typed by its name
  "settings/model-fallback.html #fallback-always": "draft",
  "settings/rules.html #rule-match": "around",
  "settings/value-input.ts #label()": "around",
  "sign-in/sign-in.html #token": "draft",
  // Wakes: Set empties all but the agent
  "wakes/wakes-page.html #wake-agent": "keeps",
  "wakes/wakes-page.html #wake-name": "draft",
  "wakes/wakes-page.html #wake-trigger": "draft",
  "wakes/wakes-page.html #wake-check": "draft",
  "wakes/wakes-page.html #wake-check-timeout": "draft",
}

test("every single-line text field of the web UI is a draft, a filter or a field that keeps its value", () => {
  const all = templates().flatMap(fields)
  const seen = all.map((f) => `${f.file} #${f.name}`)
  // each field has a name of its own, and is in the list (and no other)
  expect(new Set(seen).size).toBe(seen.length)
  expect(seen.sort()).toEqual(Object.keys(KINDS).sort())
  for (const f of all) {
    const kind = KINDS[`${f.file} #${f.name}`]
    // a draft carries the mark itself; nothing else does
    expect(`${f.file} #${f.name} marked ${f.marked}`).toBe(
      `${f.file} #${f.name} marked ${kind === "draft"}`,
    )
  }
})

/*
 * The shared field of a value (<app-value-input>) is marked by what stands
 * around each of its uses (the second look of the review: the list knew it
 * once, however often it is used). Each use, in its template's order: the
 * tag that opens right before it, or the part of the page it stands in.
 */
test("every use of the shared value field is a draft by the part around it, or keeps its value", () => {
  const read = (file: string) => readFileSync(join(app, file), "utf8")
  const uses = (file: string) =>
    [...read(file).matchAll(/<app-value-input\b/g)].map((m) => m.index!)
  // the opening tag right before a use
  const before = (file: string, at: number) => {
    const text = read(file).slice(0, at)
    return text.slice(text.lastIndexOf("<")).replace(/\s+/g, " ").trim()
  }
  const counted = templates()
    .map((path) => [relative(app, path), uses(relative(app, path)).length])
    .filter(([, n]) => n)
  expect(counted).toEqual([
    ["settings/agent-values.html", 2],
    ["settings/rules.html", 1],
    ["settings/settings-page.html", 1],
  ])
  // a setting's value: a draft while it differs from the saved one
  const [page] = uses("settings/settings-page.html")
  expect(before("settings/settings-page.html", page!)).toBe(
    '<div class="inline-edit" [attr.data-draft]="edited(key) ? \'\' : null" >',
  )
  // an agent's own value while it is changed: a draft; the value of a new
  // one starts with the setting's default and keeps it: not marked
  const [changing, adding] = uses("settings/agent-values.html")
  expect(before("settings/agent-values.html", changing!)).toBe(
    '<div class="inline-edit" data-draft>',
  )
  expect(before("settings/agent-values.html", adding!)).toBe("</label>")
  const values = read("settings/agent-values.html")
  expect(
    values.slice(values.lastIndexOf("<div", adding!), adding!),
  ).not.toContain("data-draft")
  // a rule's values: inside the rule's editor, which is a draft as a whole
  const rules = read("settings/rules.html")
  const [inRule] = uses("settings/rules.html")
  const editor = rules.indexOf('<div class="editor" data-draft>')
  expect(editor).toBeGreaterThan(-1)
  expect(inRule!).toBeGreaterThan(editor)
  // the editor ends where the template goes on with "} @else {"
  expect(rules.indexOf("} @else {", editor)).toBeGreaterThan(inRule!)
  expect(rules.indexOf('id="rule-match"')).toBeGreaterThan(editor)
  expect(rules.indexOf("} @else {", editor)).toBeGreaterThan(
    rules.indexOf('id="rule-match"'),
  )
})

test("a field whose kind the template computes is only the Inbox's choice of a question", () => {
  const computed = templates().flatMap((path) =>
    [...readFileSync(path, "utf8").matchAll(/<input\b([^>]*?)\/?>/gs)]
      .map((m) => m[1]!.replace(/\s+/g, " "))
      .filter((tag) => /\[type\]=|\[attr\.type\]=/.test(tag))
      .map((tag) => [relative(app, path), tag.includes(CHOICE)]),
  )
  expect(computed).toEqual([["inbox/inbox-page.html", true]])
  // and every component's own template is written between backticks,
  // which is how this test finds them
  for (const path of templates())
    if (path.endsWith(".ts"))
      expect(readFileSync(path, "utf8"), path).not.toMatch(/template:\s*['"]/)
})

test("a filter stands in a toolbar; a shared field is marked by the part of the page around it", () => {
  const read = (file: string) => readFileSync(join(app, file), "utf8")
  // each filter's field comes after its template's toolbar opens
  for (const [key, kind] of Object.entries(KINDS)) {
    if (kind !== "filter") continue
    const [file, name] = key.split(" #") as [string, string]
    const text = read(file)
    const at = text.indexOf(`id="${name}"`)
    const bar = text.lastIndexOf('<div class="toolbar">', at)
    expect(at, key).toBeGreaterThan(0)
    expect(bar, key).toBeGreaterThan(-1)
    // and no part of the page was closed and opened in between that
    // could have ended the toolbar: its end, the closing tag at the
    // toolbar's own indentation (a section of the Settings tab holds its
    // toolbar inside it), comes after the field
    const indent = text.slice(text.lastIndexOf("\n", bar) + 1, bar)
    expect(indent.trim(), key).toBe("")
    expect(text.indexOf(`\n${indent}</div>`, bar), key).toBeGreaterThan(at)
  }
  // a rule in its editor: the whole editor is a draft
  expect(read("settings/rules.html")).toContain(
    '<div class="editor" data-draft>',
  )
  // an agent's own value while it is changed
  expect(read("settings/agent-values.html")).toContain(
    '<div class="inline-edit" data-draft>',
  )
  // a setting's value while it differs from the saved one
  expect(read("settings/settings-page.html").replace(/\s+/g, " ")).toContain(
    '<div class="inline-edit" [attr.data-draft]="edited(key) ? \'\' : null" >',
  )
})

test("the page gets the server's version, escaped, before the end of its head", () => {
  const page = "<html><head><title>a</title></head><body></body></html>"
  expect(withVersion(page, "1.3.2-build112")).toBe(
    '<html><head><title>a</title><meta name="autocode-version" ' +
      'content="1.3.2-build112">\n</head><body></body></html>',
  )
  // a version is never markup
  expect(withVersion(page, 'x"><script>alert(1)</script>&')).toContain(
    'content="x&quot;>&lt;script>alert(1)&lt;/script>&amp;">\n</head>',
  )
  // the first end of a head counts; without one the page stays as it is
  expect(withVersion("<p>no head</p>", "1.3.2-dev")).toBe("<p>no head</p>")
  expect(
    withVersion("<head></head><body></head></body>", "1").indexOf("<meta"),
  ).toBe("<head>".length)
})
