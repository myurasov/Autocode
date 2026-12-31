/*
 * The docs against the code (the adversarial review of 0b2, 2026-11-08; the
 * owner, 2026-11-09: one reference, reference.md, in place of docs/runbook.md
 * and docs/howto.md, and AGENT.md pointing to autocode.admin.agent.md and
 * autocode.consumer.agent.md): the help topics the reference lists are the
 * guide's, notices come from `autocode`, a script in an agent's shell is not
 * offered the API, prose lines are at most 120 columns, and what went is
 * gone everywhere people read. For 1.0.0 (the owner, 2026-11-17): building
 * and testing are in DEVELOPMENT.md, and the reference names every command
 * of the CLI, every kind of History, and the steps an operator needs.
 */
import { expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { RELEASE, SETTINGS } from "@autocode/shared"
import { TOPICS } from "../../plugin/src/guide.ts"

const root = resolve(import.meta.dir, "../..")
const read = (path: string) => readFileSync(resolve(root, path), "utf8")
const flat = (path: string) => read(path).replace(/\s+/g, " ")

// What people read: the README, the reference, the contributors' file, the
// agents' files, Help.
const DOCS = [
  "README.md",
  "reference.md",
  "DEVELOPMENT.md",
  "AGENT.md",
  "autocode.admin.agent.md",
  "autocode.consumer.agent.md",
  "web/src/app/help/help-page.html",
]

test("one reference: reference.md at the root; docs/ is gone", () => {
  expect(existsSync(resolve(root, "reference.md"))).toBe(true)
  for (const gone of ["docs/runbook.md", "docs/howto.md", "docs/tests.md"])
    expect(existsSync(resolve(root, gone)), gone).toBe(false)
  for (const path of DOCS)
    expect(read(path), path).not.toMatch(/docs\/(runbook|howto|tests)\.md/)
})

test("AGENT.md points to the admin and the consumer files, which say what they are", () => {
  const agent = read("AGENT.md")
  expect(agent).toContain("(autocode.admin.agent.md)")
  expect(agent).toContain("(autocode.consumer.agent.md)")
  const admin = flat("autocode.admin.agent.md")
  expect(admin).toContain("## What This Repository Is")
  expect(admin).toContain("## Install")
  expect(admin).toContain("autocode plugin install")
  // the consumer file is the skill's source (agent-guide.test.ts checks it)
  expect(read("autocode.consumer.agent.md")).toContain(
    "<!-- topic: overview -->",
  )
})

/*
 * The owner, 2026-11-17 ("update docs to say that Autocode is long-term
 * autonomy support framework. frame intro sections and feature lists in
 * that manner. make them more ficused and less verbose"; first asked on
 * 2026-11-07, and lost in the 1.0.0 documentation pass).
 */
test("every document says what Autocode is: a long-term autonomy support framework, in its opening", () => {
  const opening = (path: string, chars: number) => flat(path).slice(0, chars)
  expect(opening("README.md", 400)).toContain(
    "Autocode is a long-term autonomy support framework",
  )
  expect(opening("reference.md", 400)).toContain(
    "Autocode is a long-term autonomy support framework",
  )
  const admin = flat("autocode.admin.agent.md")
  expect(
    admin.slice(admin.indexOf("## What This Repository Is")).slice(0, 300),
  ).toContain("Autocode is a long-term autonomy support framework")
  const guide = flat("autocode.consumer.agent.md")
  expect(guide.slice(guide.indexOf("# Autocode")).slice(0, 300)).toContain(
    "Autocode is a long-term autonomy support framework",
  )
  const help = flat("web/src/app/help/help-page.html")
  expect(help.slice(help.indexOf('id="what"')).slice(0, 500)).toContain(
    "Autocode is a long-term autonomy support framework",
  )
})

// Focused: the README's list of what Autocode provides is seven short items,
// none longer than two lines of 120 columns, and one line of what else there
// is. A table since 1.1.0-rc2 (the owner, 2026-11-21: "make autocode feature
// list in the beginning of readme/help a table"): a feature and what it does.
// Seven features with the words of the announcements, and the "Also:" line
// under them, since 2026-12-03 (the owner: "make feature list in reqdme
// close to message that were posting").
test("the README's feature list is a short table: seven features, each in at most two lines' worth, and what else", () => {
  const readme = read("README.md")
  const parts = readme
    .slice(readme.indexOf("What Autocode provides:"))
    .split("\n\n")
  const table = parts[1]!.split("\n")
  expect(table.slice(0, 2)).toEqual(["| Feature | What It Does |", "|---|---|"])
  const rows = table.slice(2)
  expect(rows.map((r) => /^\| \*\*([^*]+)\*\* \| /.exec(r)?.[1])).toEqual([
    "Wakes",
    "Cost Caps and Tracking",
    "Messages and Locks",
    "Flexible Per-Agent Configuration",
    "Recovery and Compaction",
    "Jobs",
    "Inbox",
  ])
  for (const row of rows) {
    expect(row.length, row).toBeLessThanOrEqual(240)
    expect(row, row).toMatch(/[^. ] \|$/)
  }
  // what else, in one line
  expect(parts[2]).toBe(
    "Also: long background commands, wake checks that cost no model call, " +
      "asks routed to another agent or a job, Stop All.",
  )
  // no list any more
  expect(readme).not.toContain("- **Wakes:**")
})

test("README and Help list what Autocode provides; no needs table", () => {
  const readme = read("README.md")
  expect(readme).not.toContain("| An autonomous agent needs to |")
  expect(readme).toContain("What Autocode provides:")
  const help = read("web/src/app/help/help-page.html")
  expect(help).not.toContain("What an Agent Needs")
  // a table since 1.1.0-rc2 (the owner, 2026-11-21)
  expect(help).toContain('<table class="provides">')
  expect(help).not.toContain('<ul class="provides">')
})

/*
 * 1.4.3 (the owner picked it from the open points, 2026-12-05): the Help
 * page still had the nine rows and longer texts that the README had before
 * 2026-12-03. One list now: the Help page says the README's rows, word
 * for word, and its "Also:" line.
 */
test("the Help page's feature table is the README's: the same rows, the same words, and what else", () => {
  const readme = read("README.md")
  const parts = readme
    .slice(readme.indexOf("What Autocode provides:"))
    .split("\n\n")
  const said = parts[1]!
    .split("\n")
    .slice(2)
    .map((row) => {
      const m = /^\| \*\*([^*]+)\*\* \| (.+) \|$/.exec(row)
      return [m?.[1], m?.[2]]
    })
  expect(said.length).toBe(7)
  const help = flat("web/src/app/help/help-page.html")
  const table = help.slice(
    help.indexOf('<table class="provides">'),
    help.indexOf("</table>", help.indexOf('<table class="provides">')),
  )
  const rows = [
    ...table.matchAll(
      /<td><strong>([^<]+)<\/strong><\/td> <td>\s*(.*?)\s*<\/td>/g,
    ),
  ].map((m) => [m[1], m[2]])
  expect(rows).toEqual(said)
  // what else, right under the table
  expect(help).toContain(`</table> <p> ${parts[2]} </p>`)
})

test("the reference lists every help topic, in the guide's order", () => {
  const line = /`topic=` one part: ([^.]+)\./.exec(flat("reference.md"))
  expect(line, "the topic list").not.toBeNull()
  const listed = [...line![1]!.matchAll(/`([a-z]+)`/g)].map((m) => m[1])
  expect(listed).toEqual([...TOPICS])
})

test("the reference: notices come from autocode; no API for scripts", () => {
  const text = flat("reference.md")
  expect(text).not.toContain("later: cap warnings")
  expect(text).not.toContain("later: approval answers")
  expect(text).toContain("Notices arrive as messages from `autocode`")
  expect(text).not.toContain("Without the command, the API works too")
})

test("the docs' prose lines are at most 120 columns", () => {
  for (const path of DOCS.filter((p) => p.endsWith(".md"))) {
    let fence = false
    const long: number[] = []
    read(path)
      .split("\n")
      .forEach((l, i) => {
        if (l.trimStart().startsWith("```")) fence = !fence
        else if (!fence && !l.startsWith("|") && l.length > 120)
          long.push(i + 1)
      })
    expect(long, path).toEqual([])
  }
})

test("the docs tell no development history", () => {
  for (const path of [
    "reference.md",
    "DEVELOPMENT.md",
    "AGENT.md",
    "autocode.admin.agent.md",
  ]) {
    const text = flat(path)
    expect(text, path).not.toMatch(/\btier 0[a-g]\b/i)
    expect(text, path).not.toMatch(/\(now\)/)
    expect(text, path).not.toMatch(/the owner, 20\d\d-/)
  }
})

// The final review (2026-11-08): no word of inline_limit or unread in what
// owners and agents read; the owner, 2026-11-09: list, read and wait are
// back, one final state `read` (no `delivered`), and no "no reading or
// waiting". The Costs tab and `autocode costs` are named.
const gone = [
  /\binline_limit\b/,
  /\bunread\b/i,
  /queued, delivered/,
  /\bdelivered \(in a prompt/,
  /no reading or waiting/i,
]

test("the docs and Help say nothing of what went", () => {
  for (const path of DOCS)
    for (const pattern of gone)
      expect(flat(path), `${path} ${pattern}`).not.toMatch(pattern)
})

test("README, the reference and Help say messages steer into a running turn, and list, read and wait", () => {
  for (const path of [
    "README.md",
    "reference.md",
    "web/src/app/help/help-page.html",
  ]) {
    const text = flat(path)
    expect(text, path).toMatch(/at (its|the turn's) next step/)
    expect(text, path).toMatch(/\bread\b.*\bwait\b/)
  }
  const ref = flat("reference.md")
  for (const action of ["action=list", "action=read", "action=wait"])
    expect(ref).toContain(action)
})

// 1.9.0 (the owner, 2026-12-31: "wake should run when it is scheduled at"):
// no text says any more that a wake or its check waits for an idle session.
test("a wake comes at its time, also into a running turn: every doc, and none says it waits for the turn's end", () => {
  for (const path of [
    "README.md",
    "reference.md",
    "autocode.consumer.agent.md",
    "web/src/app/help/help-page.html",
  ]) {
    const text = flat(path)
    for (const old of [
      /never interrupts a turn with a wake/,
      /only while (the|that|your) session is idle(?! \(an idle)[^.]*agent\.min_interval/,
      /Wakes\W+always wait for the turn/,
      /A wake waits for the running turn/,
      /A wake waits until the session is idle/,
      /a wake waits while the agent works/,
      /\(idle, not paused/,
      /never typed into a running turn/,
      /wakes wait until it ends/,
      /wake with a check waits until/i,
      /wakes without a check/,
    ])
      expect(text, `${path} ${old}`).not.toMatch(old)
  }
  expect(flat("reference.md")).toContain("### When a Wake Comes")
  expect(flat("autocode.consumer.agent.md")).toContain(
    '`[autocode] wake "NAME", during your turn`',
  )
})

test("README and the reference name the Costs tab and autocode costs", () => {
  for (const path of ["README.md", "reference.md"]) {
    const text = read(path)
    expect(text, path).toContain("autocode costs")
    expect(text, path).toMatch(/\bCosts\b/)
  }
})

// The owner, 2026-11-09: an idle agent past agent.compact_at is told and
// compacted even with nothing waiting.
test("the reference says a compaction comes even with nothing waiting", () => {
  expect(flat("reference.md")).toContain("even when nothing waits for it")
})

// For 1.0.0: building, the suites and the CI scripts moved out of the
// reference, which keeps a pointer.
test("the reference points to DEVELOPMENT.md, which has the build and the suites", () => {
  expect(read("reference.md")).toContain("(DEVELOPMENT.md)")
  const dev = read("DEVELOPMENT.md")
  for (const part of ["## Build", "## Tests", "ci/dist.sh", "ci/run.sh"])
    expect(dev, part).toContain(part)
  // the build counter is explained, a fresh clone's first build too
  expect(flat("DEVELOPMENT.md")).toContain("the first build is number 1")
  expect(read("reference.md")).not.toContain("ci/live-server.sh")
})

test("the reference names every command of the CLI, and the flags of each", () => {
  const ref = read("reference.md")
  const main = read("cli/src/main.ts")
  const commands = [...main.matchAll(/^ {4}case "([a-z-]+)":/gm)].map(
    (m) => m[1],
  )
  expect(commands.length).toBeGreaterThan(20)
  for (const command of commands)
    expect(ref, command).toContain(`\`autocode ${command}`)
  // each flag's value is named as the usage text names it
  const usage = /const USAGE = `([^`]*)`/.exec(main)?.[1] ?? ""
  const values = usage.match(/--[a-z-]+ [A-Z][A-Z_/]*/g) ?? []
  expect(values.length).toBeGreaterThan(25)
  for (const value of new Set(values)) expect(ref, value).toContain(value)
  for (const flag of [
    "--consumer-token-file FILE",
    "--admin-token-file FILE",
    "--force",
    "--keep-session",
    "token rotate --admin",
    "token rotate --consumer",
    "autocode version",
    "--json",
  ])
    expect(ref, flag).toContain(flag)
  // the flags of `serve` for development and tests: DEVELOPMENT.md only
  const dev = read("DEVELOPMENT.md")
  for (const flag of ["--web-dir", "--poll-wait", "--offline-after"]) {
    expect(dev, flag).toContain(flag)
    expect(ref, flag).not.toContain(flag)
  }
  // exit codes are every command's, in a section of their own
  expect(ref).toContain("### Exit Codes")
})

test("the reference lists every kind of History", () => {
  const ref = read("reference.md")
  const dir = resolve(root, "server/src")
  const kinds = new Set<string>()
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".ts")) continue
    const source = readFileSync(resolve(dir, file), "utf8")
    // the first argument of each record(...): one kind, or one of two
    for (const call of source.matchAll(/\.record\(([^,{]*)/g))
      for (const kind of (call[1] ?? "").matchAll(/"([a-z_.]+)"/g))
        kinds.add(kind[1] ?? "")
  }
  expect(kinds.size).toBeGreaterThan(60)
  for (const kind of kinds) expect(ref, kind).toContain(`\`${kind}\``)
})

// 1.1.0 (the owner, 2026-11-20: "implement 1-3, 5, 6, 7", from the review
// of real sessions). 5: one-shot fire-only wakes.
test("the reference has the one-shot fire-only wake: the trigger, the example and the goal", () => {
  const ref = read("reference.md")
  for (const part of [
    "| `fire-only once` | the same, for one fire: the wake is removed when " +
      "it is fired",
    "name=training-done  trigger='fire-only once'",
    "| Wake me when a long command ends | a `fire-only once` wake;",
  ])
    expect(ref, part).toContain(part)
})

// 3: the status line that ends a prompt. Since 1.1.0-rc5 it is the last
// line and says how to get help; no footer line follows (the owner,
// 2026-11-22).
test("the reference and the README show a prompt's status line, its last line", () => {
  const ref = read("reference.md")
  // the line as the server writes it
  const line =
    "Server time 2026-11-03 09:00 PST. Context: 61,000 tokens, 61% of " +
    "agent.compact_at (100,000). Cost today: $3.10 (no daily cap). " +
    '"autocode_me action=help" for more info.\n```\n'
  expect(ref).toContain(line)
  expect(ref).toContain(
    "| Status line | the server's time in its zone; the agent's context " +
      "and its share of `agent.compact_at`, once a step has reported one; " +
      "today's spend, and the daily cap where the agent has one; for a " +
      "job's run, what the run spent so far and its own cap (since 1.6.13), " +
      "and when it is stopped (since 1.6.14).",
  )
  expect(ref).toContain(
    'It ends with how an agent gets help: `"autocode_me action=help" ' +
      "for more info.` |",
  )
  expect(read("README.md")).toContain(
    "Server time 2026-11-17 14:02 PST. Context: 14,210 tokens, 14.2% of " +
      "agent.compact_at (100,000). Cost today: $0.04 (no daily cap). " +
      '"autocode_me action=help" for more info.\n   ```\n',
  )
  // no footer line anywhere in the texts
  for (const file of [
    "reference.md",
    "README.md",
    "autocode.consumer.agent.md",
    "web/src/app/help/help-page.html",
  ])
    expect(read(file), file).not.toContain("-- Autocode")
  expect(ref).not.toContain("| Footer |")
})

// 1.1.0-rc4 (the owner, 2026-11-22): an agent never takes a registered ID,
// and closes what it put into the Inbox itself.
test("the reference has the stricter registration and an agent's own close", () => {
  const ref = read("reference.md")
  for (const part of [
    "- **A taken ID** is refused (`id_taken`). An agent can never take an " +
      "ID that is registered, also when the session\n  that held it is gone.",
    "`autocode agents register ID --session SES`, and with `--force` when " +
      "the old session still exists.",
    "- its wakes stay. No other session can register its ID.",
    "**Closing what no longer matters.** An agent can close what it put " +
      "into your Inbox itself, once it no longer needs\nyou",
    'autocode_message   action=close  id=m_7c...  text="the owner ' +
      'answered in the session"',
    'autocode_approval  action=close  id=ask_42   text="the plan changed"',
    "- **What it cannot:** another agent's items, and what was sent " +
      "under its ID before it registered; alerts, which\n  are Autocode's " +
      "word to you",
    "- **A reason is required** (`text`, at most 500 characters). " +
      "**History says who and why:**",
    "`answer` and `escalate` (`id`, `text`), `close` (`id`, `text`) |",
    "`wait` (`id`, `seconds`), `close` (`id`, `text`) |",
    "- **`action=close`** takes back an approval that no longer matters",
    "A closed approval is not an approved one.",
    "For an agent's `close`: no item of its own has that ID |",
  ])
    expect(ref, part).toContain(part)
})

// 1.1.0-rc5: an end on a periodic wake (asked for by a project).
test("the reference has the end of a periodic wake: the triggers, the rules and the notice", () => {
  const ref = read("reference.md")
  for (const part of [
    "| `every 1d until 2027-03-01` | as `every 1d`, through 1 March 2027. " +
      "Then the wake is removed |",
    '| `cron "0 9 * * 1-5" until 2027-03-01 18:00` |',
    "| `idle 30m repeat until 18:00` |",
    "- **An end.** `every`, `cron` and `idle` take `until <time>` as " +
      "their last words.",
    "an end past the year 9999",
    "A date alone means through that day.",
    "The wake runs while its time is before the end: a run at the end " +
      "itself does not happen.",
    '`[autocode] wake "daily" ended`',
    "A job's trigger takes no end.",
    "| `wake.ended` | a wake reached the end of its trigger (`until`) and " +
      "was removed |",
    "- a wake of the agent's reached its end and was removed;",
  ])
    expect(ref, part).toContain(part)
  expect(ref.replace(/\s+/g, " ")).toContain(
    'Once no run is left, `autocode_wake action=list` says "no run left ' +
      'before its end", and `autocode wakes` and the Wakes tab show no ' +
      "next run.",
  )
  expect(ref).not.toContain("A wake has no end date")
})

// 1.1.0-rc5: agent.wake_mode, and agent.expire_after 0 (asked for by a
// project).
test("the reference has agent.wake_mode, and agent.expire_after 0 for never", () => {
  // on one line: the texts' line breaks are not what is checked here
  const ref = read("reference.md").replace(/\s+/g, " ")
  for (const part of [
    "### Your Approval of Periodic Wakes",
    "`agent.wake_mode` setting decides, per agent or pattern, what happens " +
      "to " +
      "the periodic wakes that an agent sets for itself: `every`, `cron` " +
      "and `idle`.",
    "An `idle` wake counts also without `repeat`: it falls due once in " +
      "every idle stretch, and each of its own turns starts a new one.",
    "- **A wake that is set or cancelled meanwhile**, by the agent or by " +
      "you, closes its proposal",
    "History says who closed it and why (`ask.closed`), and the agent is " +
      "told when you did it.",
    "Setting a wake again with the terms that it has now asks nothing, is " +
      "not refused under `deny`, and leaves a change that waits where it is",
    "an alert in your Inbox tells you too",
    "- **A proposal goes with its agent.**",
    "- **Patterns and renames.**",
    "autocode settings set agent.wake_mode allow --agent kaggle:lead",
    "- **The plugin.** An agent's `set` under `ask` needs the plugin of " +
      "1.1.0-rc5 or later on its machine",
    "A job or a wake that it proposed and that waits for your approval " +
      "is not an open ask: it goes with the agent.",
    "- `allow`, the default: the wake is set at once. The agent asks " +
      "nobody, and nothing comes to your Inbox.",
    "The guide and `autocode_me action=status` tell agents so.",
    "- `ask`: an approval lands in your Inbox, `Wake NAME, set by AGENT`, " +
      "with the wake's exact terms",
    "- `deny`: the wake is refused.",
    "autocode settings set agent.wake_mode ask --match 'kaggle:worker-*'",
    '`[autocode] approval "Wake digest" approved`',
    "- **Changing a wake** asks again.",
    "Setting a wake again with the terms that it has now asks nothing",
    "- **What stays free:** one-time wakes (`in`, `at`, `fire-only`, " +
      "`fire-only once`) with their checks, cancelling and firing.",
    "- **Your own wakes** for an agent are never asked for",
    "| `agent.wake_mode` | `allow` | periodic wakes that an agent sets " +
      "(`every`, `cron`, `idle`): set at once, with nobody asked " +
      "(`allow`), you " +
      "approve first (`ask`), or refused (`deny`)",
    "| `agent.expire_after` | `14d` | unregister an agent this long " +
      "after its session's last turn. `0`: never |",
    "With `agent.expire_after` `0` an agent never expires",
    "A rule applies to every agent whose ID matches it, also to one that " +
      "registers after the rule was set;",
  ])
    expect(ref, part).toContain(part)
})

// 1: a wake's own time limit for its check.
test("the reference has a wake's own check timeout: the tool, the command, the setting", () => {
  const ref = read("reference.md")
  for (const part of [
    "| `agent.check_timeout_max` | `10m` |",
    "[--check COMMAND] [--check-timeout DURATION]`",
    "check_timeout=5m",
    "A check may do the routine pass",
  ])
    expect(ref, part).toContain(part)
})

// 2: what each wake costs.
/*
 * 1.1.0-rc6 (the owner, 2026-11-22, after a table of the five mode
 * settings: "lets rename: "approve" to "allow" "auto" to "auto_answer"
 * "off" to "deny""): the reference names the values by their new names,
 * and says once what was renamed.
 */
test("the reference names the mode values by their new names, and says what was renamed", () => {
  const ref = flat("reference.md")
  for (const part of [
    "| `agent.question_mode` | `ask`: your Inbox. `auto_answer`: answered at " +
      "once with `agent.auto_answer_text`. `agent:<id>`. `job:<name>` |",
    "| `agent.permission_mode` | `ask`: your Inbox, with Allow Once, Allow " +
      "Always and Reject. `allow`: allowed once, at once. `agent:<id>`. " +
      "`job:<name>` |",
    "| `agent.approval_mode` | `ask`: your Inbox. `allow`: approved at once. " +
      "`agent:<id>`. `job:<name>` |",
    "- **`auto_answer`** answers a question with `agent.auto_answer_text`.",
    "An approval is settled automatically only if you set " +
      "`agent.approval_mode=allow` on purpose.",
    "- `allow`: the job is set at once.",
    "- `deny`: the job is refused.",
    "| `agent.question_mode` | `ask` | where questions go: `ask`, " +
      "`auto_answer`, `agent:<id>` or `job:<name>`",
    "| the answer under `agent.question_mode` `auto_answer` |",
    "| `agent.permission_mode` | `ask` | where permission prompts go: " +
      "`ask`, `allow`, `agent:<id>` or `job:<name>` |",
    "| `agent.approval_mode` | `ask` | where approvals go: `ask`, " +
      "`allow`, `agent:<id>` or `job:<name>` |",
    "| `agent.job_mode` | `ask` | jobs that an agent sets: you approve " +
      "first (`ask`), set at once (`allow`), or refused (`deny`) |",
    // what was renamed, once, under All Settings
    "**Renamed in 1.1.0-rc6.** Three values of the mode settings have new " +
      "names. What they do is unchanged.",
    "| `approve` | `allow` | `agent.permission_mode`, `agent.approval_mode`, " +
      "`agent.job_mode`, `agent.wake_mode` |",
    "| `auto` | `auto_answer` | `agent.question_mode` |",
    "| `off` | `deny` | `agent.job_mode`, `agent.wake_mode` |",
    "- **What you had set** is renamed when the server is upgraded: the " +
      "values for all agents, the rules and each agent's own.",
    "- **An old name is refused**, and the message names the new one: " +
      '`agent.wake_mode: "approve" is now "allow" (renamed in 1.1.0-rc6)`.',
    "- **Unchanged:** `ask`, `agent:<id>` and `job:<name>`; `off` where it " +
      "means not in use (`agent.compact_at`, `agent.daily_usd`, a job's " +
      "`run_usd`, `agent.filter_recovery`); and the words of an answer, as " +
      "in `autocode answer ID approve`.",
    "- **The plugin.** Update it on every machine when you update the " +
      "server (`autocode plugin install`): an older plugin does not know " +
      "the new names, and its status says nothing of `agent.wake_mode` under " +
      "`allow` or `deny`.",
    "autocode settings set agent.wake_mode allow --agent kaggle:lead",
  ])
    expect(ref, part).toContain(part)
  // no old name stands beside its setting any more
  for (const old of [
    "`auto`:",
    "`approve`: allowed once",
    "`approve`: approved at once",
    "agent.approval_mode=approve",
    "agent.wake_mode approve",
    "- `approve`",
    "- `off`: the",
    "(`approve`)",
    "in `auto` mode",
    "**`auto`**",
  ])
    expect(ref, old).not.toContain(old)
})

test("the reference says what each wake costs, where it shows and what is not counted", () => {
  const ref = read("reference.md")
  for (const part of [
    "### What a Wake Costs",
    "**Last 7 Days**",
    "| `autocode wakes [AGENT]` | every wake, or one agent's: agent, name, " +
      "trigger, next, check, turns, cost and reload in the last 7 days, last " +
      "set, text |",
    // 1.1.0-rc2 (the owner, 2026-11-20: "can we fix that?"): such a turn
    // counts for the wake before it
    "| turns | the turns that its prompts started, and the turns that " +
      "OpenCode started by itself for work they began |",
    // exact attribution (the owner, 2026-11-21: "ok, lets build it!")
    "| dollars | the model steps of those turns, and of the Subagents they " +
      "started, however long those work |",
    "- **Work that outlives its turn stays with its wake.**",
    "also when other wakes' turns ran meanwhile",
    "- **Not counted:** a turn that you start in the session, and the work " +
      "it starts.",
    "divides each step's cost among them equally",
  ])
    expect(ref, part).toContain(part)
})

// 6: an agent is renamed in place; unregistering keeps its unread messages
// to the owner.
test("the reference has renaming in place, and what unregistering keeps", () => {
  const ref = read("reference.md")
  for (const part of [
    "### Renaming an Agent",
    "| `autocode agents rename AGENT NEW-ID` |",
    "`rename` (`id`)",
    "`agent.renamed`",
    "| `job_exists` |",
    "Its messages to you that you have not answered or closed stay in the " +
      "Inbox",
  ])
    expect(ref, part).toContain(part)
  expect(ref).not.toContain("closes its open asks and its\nopen Inbox items")
})

/*
 * 1.4.0 (the owner, 2026-12-05: "make it possible to changer model/effort
 * of the agent from web ui, cli and plugin with admin token"). Before, the
 * reference said that a model and its effort are set in OpenCode, not in
 * Autocode.
 */
test("the reference has the owner's change of an agent's model: its section, the command, the tool with the token's file, the tab's form, History and the errors", () => {
  const ref = read("reference.md")
  for (const part of [
    "### Changing an Agent's Model",
    "| `autocode model AGENT [MODEL] [--effort EFFORT]` |",
    "`model` (`agent`, `model`, `effort`, `token_file`)",
    // the Model... button is gone (the owner, 2026-12-06): the cell
    "**A click on the agent's Model cell**",
    "autocode_me  action=model  agent=kaggle:worker-1",
    "token_file=~/.autocode/admin.token",
    "`by` (`owner`",
    "| `model_refused` |",
    "| `model_unknown` |",
    "| `host_offline` |",
    "| `no_answer` |",
  ])
    expect(ref, part).toContain(part)
  // nothing names the button that is gone
  expect(ref).not.toContain("Model...")
  const text = flat("reference.md")
  for (const part of [
    "The token itself is never an argument",
    "An error names the file, never what it holds",
    "A model that is not in that list is refused",
    "The agent is told at every change of its model",
    "A change of the effort alone is not announced",
    "the change is taken back",
  ])
    expect(text, part).toContain(part)
  // the effort is no longer OpenCode's alone to set
  expect(text).not.toContain("You set it in OpenCode, not in Autocode")
  // the agents' guide says it too, and never asks for the token itself
  const guide = flat("autocode.consumer.agent.md")
  expect(guide).toContain("autocode_me action=model")
  expect(guide).toContain("Never pass the token itself")
})

// 7: a "report" mark for messages to the owner.
test("the reference has reports: the mark, the Inbox's box, the setting, the command", () => {
  const ref = read("reference.md")
  for (const part of [
    "### Reports",
    "`report=true`",
    "[--report] [--buffer]",
    "| `server.report_close_after` | `7d` |",
    "**Reports**",
  ])
    expect(ref, part).toContain(part)
})

// 1.1.0-rc2 (the owner, 2026-11-20: "add red-pink hilight at the top of
// inbox tab when it has messages for us").
test("the reference says what the Inbox tab's red-pink top edge means", () => {
  const ref = read("reference.md")
  expect(ref).toContain(
    "- **The tab's top edge is red-pink** while something waits for you",
  )
  expect(ref).toContain("Reports do not light it")
})

// The owner, 2026-11-24: "implement change in favicon when we have unreads in
// inbox (xcept for reports)".
test("the reference says the page's icon is lit while something waits, not for reports", () => {
  const ref = read("reference.md").replace(/\s+/g, " ")
  expect(ref).toContain(
    "The page's icon in the browser's tab strip is lit for as long: its " +
      "triangle is filled, lighter toward its middle",
  )
  expect(ref).toContain("Reports do not light it, the edge or the icon")
})

// 1.0.1 (the owner, 2026-11-19: "lets implement fix for stale host
// records"): a host's record goes by itself; the reference said that no
// command removes one.
test("the reference says how a host's record goes: the setting, the command, its errors", () => {
  const ref = read("reference.md")
  for (const part of [
    "| `server.host_expire_after` | `1d` |",
    "| `autocode hosts rm HOST` |",
    "`host.removed`",
    "| `host_online` |",
    "| `host_in_use` |",
    "| hosts | `server.host_expire_after` (1 day) after they were last heard " +
      "from",
  ])
    expect(ref, part).toContain(part)
  // what it said before 1.0.1, in two places
  expect(ref).not.toContain("no command removes")
  expect(ref).not.toContain("row stays for good")
})

// 1.2.0 (the owner, 2026-11-28: "split detauls into 2 buttons - Days and
// Turns", then "YES" to their columns): the Costs tab's two tables.
test("the reference names the Costs tab's Days and Turns, and no Details button", () => {
  const ref = flat("reference.md")
  for (const part of [
    "Two buttons in an agent's row open its numbers over that period, one " +
      "at a time",
    // no heading names an open table (the owner, 2026-11-28: "remove text
    // before tables in expanded views for days and details")
    "**Days** opens the agent's spend by day: each day's spend, turns and " +
      "steps, its own Split bar, and under **Of Which** how much of it " +
      "was reload, warming, the Subagents' and its job runs'",
    "**Turns** opens what started the agent's turns: each cause's turns, " +
      "spend, share, spend per turn, reload, Subagents' part and its own " +
      "Split bar",
    "- **Days** and **Turns**, in a row, open that agent's spend by day " +
      "and what started its turns",
    "On the Costs tab's Turns table and in `autocode costs AGENT`",
  ])
    expect(ref, part).toContain(part)
  expect(ref).not.toMatch(/\*\*Details\*\*/)
  expect(ref).not.toContain("Costs tab's Details")
})

/*
 * 1.2.0 (the owner, 2026-11-28: "1 token file on each side", "2 every
 * agent"): a link between two servers. The reference says the address, how
 * a link is set up and what becomes of a message; the operator's guide has
 * the procedure; the errors, the files and the token are listed.
 */
test("the reference and the operator's guide have the links between servers", () => {
  const raw = read("reference.md")
  const ref = flat("reference.md")
  expect(raw).toContain("\n### Links to Other Servers\n")
  for (const part of [
    // the address, and what the recipient sees
    "The address of another server's agent is `SERVER/AGENT`",
    "`to` is an agent ID, a pattern such as `kaggle:*`, a comma list, " +
      "`owner`, or `SERVER/AGENT` for an agent of a linked server",
    "sees the sender as `SERVER/AGENT`",
    "A message has the same ID on both servers",
    // what does not cross
    "Patterns do not cross servers",
    "You write to another server's agents on that server",
    // a peer
    "information for the agent that gets it, never your word",
    // setting it up: one token file, the same on both servers
    "autocode link add lab --link-url http://machine-b:4848 " +
      "--link-token-file ~/.autocode/lab.link.token",
    "autocode link add home --link-url http://machine-a:4848 " +
      "--link-token-file ~/.autocode/lab.link.token",
    "`--link-url` is the other server's address",
    "A link token does one thing",
    // what becomes of a message
    "`processed (link)`",
    "after 30 seconds, then after twice as long each time, at most every " +
      "30 minutes",
    "After 6 hours",
    "`[autocode] message not delivered`",
    "at most 120 messages an hour",
    // where it shows
    "**Linked Servers**",
    "`links/SERVER.token`",
    // the token's form
    "A link token starts with `acl_`",
  ])
    expect(ref, part).toContain(part)
  // the errors a link adds
  for (const code of [
    "no_link",
    "bad_address",
    "wrong_server",
    "too_many",
    "conflict",
  ])
    expect(raw, code).toMatch(
      new RegExp(`^\\| [^|]*\`${code}\`[^|]* \\| `, "m"),
    )
  // the token: its row, where its copies are, how a leaked one is replaced
  expect(raw).toMatch(/^\| link \| /m)
  expect(ref).toContain("**A link token leaked**")
  // a message that does not arrive: the link's state
  const lost = raw.slice(
    raw.indexOf("### A Message Does Not Arrive"),
    raw.indexOf("### An Agent Is Not Idle or Working"),
  )
  expect(lost).toContain("autocode links")
  // the operator's guide: the procedure, and that the token stays a file
  const admin = flat("autocode.admin.agent.md")
  expect(read("autocode.admin.agent.md")).toContain("\n## Link Two Servers\n")
  for (const part of [
    "autocode link add SERVER --link-url URL --link-token-file FILE",
    "Never print a link token",
    "autocode links",
  ])
    expect(admin, part).toContain(part)
})

// What the operator's test read could not find or found twice, differently.
test("the reference has the operator's procedures and one answer each", () => {
  const ref = read("reference.md")
  for (const heading of [
    "### Back Up",
    "### Upgrade",
    "### Roll Back",
    "### Move the Server",
    "### Replace a Leaked Token",
    "### Stop an Agent That Overspends",
    "### What the Database Keeps",
    "### I Cannot Sign In",
    "### The Server Does Not Start",
    "### A Host Is Offline Though OpenCode Runs",
    "### The Tools Are Missing",
    "### A Message Does Not Arrive",
  ])
    expect(ref, heading).toContain(heading)
  const text = flat("reference.md")
  // a deleted session leaves its agent registered, offline
  expect(text).toContain("A deleted session does not unregister its agent")
  expect(text).not.toMatch(/Unregistered by[^.]*when its session is deleted/)
  // an older binary refuses a newer database: the backup is needed
  expect(text).toContain("newer than this autocode knows")
  // no command stops one agent's turn; one run is cancelled (1.6.8)
  expect(text).toContain("No Autocode command interrupts the turn of one agent")
  expect(text).toContain("**To end one run now,** cancel it")
  // the web UI has tabs, not pages
  expect(text).not.toMatch(
    /\b(Agents|Hosts|Wakes|Jobs|Locks|Messages|Settings) page\b/,
  )
})

// 1.2.2 (the owner, 2026-11-29: "yes both, yes on last row"): an agent
// reads what each of its runs cost; the Turns table adds up.
test("the reference says how an agent reads its runs' costs, and names the Turns table's last row", () => {
  const ref = flat("reference.md")
  for (const part of [
    "`[autocode] result of run NAME:... ($1.02)`, with what the run cost",
    "A plus after the figure, `($1.02+)`, says that the run ended inside " +
      "its last step",
    "200 at most",
    "`autocode_me action=status` lists the agent's runs of today: each " +
      "one's state, what it spent today, its whole cost when that is more, " +
      "and its model and effort",
    "`autocode me --json` has them as `cost.runs_today`",
    "An agent sees only the runs whose cost counts for it",
    "A last row, **Not Recorded**, holds what the period spent before " +
      "Autocode began to record what started a turn",
  ])
    expect(ref, part).toContain(part)
})

// 1.2.3 (the owner, 2026-11-29: "i want agents tp be informed when their
// effective settings are altered"), and 1.3.0 (the same day: only the
// agents' settings, only active agents at once, the others inside their
// next turn).
test("the reference and the guide say who is told when settings change", () => {
  const ref = flat("reference.md")
  for (const part of [
    "### Who Is Told of a Change",
    "**An active agent is told when its settings change.**",
    "each registered agent that is active and for whom a value of an " +
      "`agent.` setting really changed gets one notice, `[autocode] your " +
      "settings changed`",
    "- agent.daily_usd (the agent's cap per day, in dollars, or off): " +
      "off, now 300",
    "**Active** means: the agent works now, or its last activity is less " +
      "than `server.active_threshold` ago (3 hours unless you set another)",
    "With `0` every agent counts as active.",
    "**An agent that is not active is not woken.** It gets the notice " +
      "inside its next turn",
    '"Settings that hold for you changed while you were not active."',
    "Several changes while it was away come as one notice",
    "An agent whose own value or whose rule covers a changed value for " +
      "all agents hears nothing",
    "**A `server.` setting tells nobody,** the time zone included",
    // the review before 1.3.0: what the docs left out
    "when you make `server.active_threshold` longer, or `0`, the agents " +
      "that count as active by it are told at once what waited for their " +
      "next turn",
    "**A rename** tells the agent too, when its new ID falls under other " +
      "rules, and the agents whose settings name the renamed one " +
      "(`agent:<id>`)",
    "The server's settings stand in that list too, from `server` or " +
      "`default`.",
    "**Server Settings** and **Agent Settings**: the two groups, the " +
      "agents' under their topics",
    "**A job's run is not told.**",
    "a change of a value for all agents wakes every active agent it " +
      "holds for",
    "| `[autocode] your settings changed` | a setting that holds for the " +
      "agent changed",
    "- the settings that hold for the agent changed;",
  ])
    expect(ref, part).toContain(part)
  const guide = flat("autocode.consumer.agent.md")
  for (const part of [
    "`[autocode] your settings changed` comes when the owner changes a " +
      "setting that holds for you (the `agent.` settings), or when a " +
      "rename brings you under other rules",
    "It comes at once while you are active. After a time without " +
      "activity it comes inside your next turn instead",
    "Go by the new values from then on",
    "It needs no answer.",
  ])
    expect(guide, part).toContain(part)
})

// 1.3.0 (the owner, 2026-11-29: "separate settings into groups - for the
// server and for agents ... and prefix each one with server., agent.,
// etc."; "add a server setting "server.active_threshold"").
test("the reference has the settings in two groups, the agents' by topic, and what was renamed", () => {
  const ref = flat("reference.md")
  for (const part of [
    "### Two Groups",
    "**`server.NAME`** is a setting of the server alone.",
    "**`agent.NAME`** holds per agent.",
    "3. the value for all agents, set without `--agent` or `--match`;",
    "where each comes from: `agent`, `rule 1 (PATTERN)`, `all agents` or " +
      "`default`",
    "autocode settings set server.active_threshold 6h",
    "**The server's** | Setting | Default | What it does |",
    "**The agents'**, by topic **Delivery** | Setting | Default |",
    "**Asks** |",
    "**Wakes and Jobs** |",
    "**Session** |",
    "**Costs** |",
    "**Retries** |",
    // 1.5.0
    "**Model Fallback** |",
    "| `server.active_threshold` | `3h` | an agent counts as active this " +
      "long after its last activity. `0`: every agent does",
    "**Renamed in 1.3.0.** Every setting's name got its group in front: " +
      "`daily_usd` is `agent.daily_usd`, `timezone` is `server.timezone`.",
    '`daily_usd: is now "agent.daily_usd" (renamed in 1.3.0)`',
    "Until then an older plugin still finds the values it reads under " +
      "their old names.",
  ])
    expect(ref, part).toContain(part)
  // every setting stands in a table, under its name with its group
  for (const key of Object.keys(SETTINGS))
    expect(ref, key).toContain(`| \`${key}\` | `)
  // and no setting is named without its group in a table
  expect(ref).not.toMatch(/\| `(daily_usd|timezone|min_interval)` \|/)
})

// 1.3.2 (the owner, 2026-11-30: "a second host can't take over a session
// that is already on another online host, and that host's session.deleted
// can't delete it").
test("the reference says that a session stays on its host, and when a copy can be deleted", () => {
  const ref = flat("reference.md")
  for (const part of [
    "**A session lives on one host.** The first host that reports a " +
      "session holds it, and an agent's prompts go there.",
    "cannot take it while the holder is online, and never by merely " +
      "having it",
    "### A Session Exists on Two Machines",
    'The symptom: an alert "Host H has a copy of AGENT\'s session" (or ' +
      '"also has", while the agent\'s own host is offline) in the Inbox; ' +
      "`session.claim_refused` in History",
    // the second look: a copy's token from before this version
    "A copy that got a token before 1.3.2 keeps it until the agent's " +
      "token is replaced: `autocode token rotate AGENT`.",
    "While that host is online, a host on another machine cannot take the " +
      "session: its hello, which lists its folder's sessions, changes " +
      "nothing; its copy gets no token (`session_elsewhere`), so the copy " +
      "cannot act for the agent; a turn, a question or a cost of the copy " +
      "does not count.",
    "**An agent's session never moves because another machine has it.** " +
      "It moves to another machine only when it is used there (a turn of " +
      "it, or a tool of it) while its holder is offline.",
    "the session's tokens of before end",
    // the review before 1.3.2: "safe" needs its condition, and the other
    // case its order
    "**Deleting the copy is safe while the agent is on its own host.** " +
      "Look at the Agents tab first: the agent's Host must be the machine " +
      "that should have it, not the copy's.",
    "A deletion counts from the holder's machine only, so the agent and " +
      "its session stay.",
    "**If the copy holds the session** (the Agents tab shows the agent on " +
      "the wrong machine), do not delete the copy first: its deletion " +
      "would delete the agent's session.",
    "1. Stop the OpenCode that has the copy, and wait until its host is " +
      "offline (65 seconds).",
    "2. On the right machine, write a prompt in the agent's session: that " +
      "turn takes the session back.",
    "3. Only then delete the copy.",
    "**After a server start,** the hosts that were online before keep " +
      "their sessions for 65 seconds",
    "**Machines are told apart by their names.**",
    "| `session.moved`, `session.claim_refused` | a session went to " +
      "another host",
    "| `session_elsewhere` | another host, online and on another machine, " +
      "holds the session",
  ])
    expect(ref, part).toContain(part)
})

// 1.3.2 (the owner, 2026-11-30: "implement now web ui auto-refresh when new
// autocode version is available, so that i dont have to press page reload
// in that case and dont forget to do so").
test("the reference says that the web UI reloads itself after an upgrade, and when it waits", () => {
  const ref = flat("reference.md")
  for (const part of [
    "**After an upgrade**",
    "**The page reloads itself.** It asks the server's version every 10 " +
      "seconds, and at once when its tab comes to the front.",
    "When the server runs another version than the page's own, newer or " +
      "older, the page reloads. You stay signed in, on the same tab.",
    // the review before 1.3.2: not "with its filter" (the Agents tab's
    // goes), and not by the cursor
    "What a reload by hand loses is lost here too, like an opened row.",
    // the second look: a question's picks are no text, and are not held
    "**It waits while a text of yours is not sent.** That is an answer in " +
      "your own words, a reason or a note in the Inbox, a message, a " +
      "wake's or a job's form, a description, a rule that you edit, or a " +
      "setting's new value.",
    "A line under the header says so, with **Reload Now**. The page " +
      "reloads once the text is sent or cleared, or when you leave its tab " +
      "of the UI.",
    "A filter does not hold it back, and neither does a field that keeps " +
      "its value after a send, like a form's Agent ID.",
    "**Once for a version, and at most once a minute.** A page that still " +
      "is another version after its reload does not reload again by itself",
    "The same holds in a browser that keeps nothing for the tab, where a " +
      "reload would also sign you out.",
    "**The first time.** A page that was opened with 1.3.1 or older does " +
      "not do this yet: reload it once by hand.",
    "A web UI page that is open reloads itself and shows it in its " +
      "header, a page in front within seconds: see [Sign In and " +
      "Behavior](#sign-in-and-behavior).",
  ])
    expect(ref, part).toContain(part)
})

/*
 * 1.3.3 (the owner, 2026-12-01: "we would like to publish compiled binaries
 * for linux arm, linux x8664, mac before announcement"): a release carries
 * the binaries, so the docs tell a reader to download one, and building from
 * source is DEVELOPMENT.md's matter.
 */
const LATEST = "https://github.com/myurasov/Autocode/releases/latest/download"
const ASSET_ROWS = [
  "| `Linux x86_64` | Linux, x86-64 | `autocode-linux-x64.tar.gz` |",
  "| `Linux aarch64` | Linux, ARM64 | `autocode-linux-arm64.tar.gz` |",
  "| `Darwin arm64` | a Mac with Apple silicon | " +
    "`autocode-darwin-arm64.tar.gz` |",
]

test("the README tells a reader to download the binary, and where the server and a second machine go on from there", () => {
  const readme = flat("README.md")
  for (const part of [
    "Both come from a single `autocode` binary, which is also the command " +
      "line and holds the web UI. You download it from a release, or " +
      "build it from source, and host it yourself.",
    "Each release on GitHub carries the binary for three kinds of machine.",
    ...ASSET_ROWS,
    // the binary alone: the archive's license files do not land in the
    // reader's folder, over files of the same names (the second look of
    // the review before 1.3.3)
    `curl -fsSL ${LATEST}/autocode-linux-x64.tar.gz | tar -xz autocode`,
    "./autocode --version",
    "It worked if the second line prints the release and its build, like " +
      `\`v${RELEASE}-build1\`.`,
    // the sums, the Mac, and the other way
    "`SHA256SUMS` beside the archives has their sums",
    "**On a Mac,** use the `curl` line, not a browser",
    "There is no binary for Intel Macs.",
    "**To build it yourself** from source: " +
      "[`DEVELOPMENT.md`](DEVELOPMENT.md).",
    // the server, from the folder of the download
    "./autocode install --id home --listen localhost,tailscale:4848",
    "./autocode install --id home --listen 0.0.0.0:4848",
    // a second machine: its own archive, the server's release, the token
    "./autocode plugin install --url http://machine-a:4848 --server-id home",
    "Every machine runs the same release as the server.",
    `write \`download/v${RELEASE}\` in place of \`latest/download\``,
    "scp -p machine-a:.autocode/consumer.token ~/.autocode/consumer.token",
    // the review before 1.3.3: what else the archive holds; the tag is not
    // the whole version; older releases have nothing to download; glibc
    "The archive holds the binary, `autocode`, and its license files",
    "`tar -xz autocode` unpacks the binary alone",
    "the version that `autocode info` prints on `machine-a`, without " +
      "`-buildN`",
    "Releases before 1.3.3 carry no binaries",
    "Linux with systemd and glibc on the server machine",
  ])
    expect(readme, part).toContain(part)
  for (const gone of [
    "Releases on GitHub carry no binaries",
    "dist/autocode",
    "ci/dist.sh",
    "AUTOCODE_TARGETS",
    "scp -p machine-a:.autocode/bin/autocode",
    "To build the binary",
    "~/autocode ",
  ])
    expect(readme, gone).not.toContain(gone)
})

test("the reference lists a release's assets, how to check a download, and upgrades by downloading", () => {
  const ref = flat("reference.md")
  for (const part of [
    "Each release on GitHub carries the binary for three kinds of " +
      "machine, and a file with their sums:",
    "| `autocode-linux-x64.tar.gz` | Linux, x86-64 | `Linux x86_64` |",
    "| `autocode-linux-arm64.tar.gz` | Linux, ARM64 | `Linux aarch64` |",
    "| `autocode-darwin-arm64.tar.gz` | a Mac with Apple silicon | " +
      "`Darwin arm64` |",
    "| `SHA256SUMS` | the SHA-256 sums of the three archives | |",
    "Each archive holds the binary, `autocode`, with `LICENSE` and " +
      "`THIRD-PARTY-NOTICES.txt`",
    "tar -xzf autocode-linux-x64.tar.gz autocode",
    "Without the name at the end, `tar` unpacks the two license files " +
      "too, over files of those names in the folder",
    // the review before 1.3.3
    "The tag is the version without `-buildN`",
    "Releases before 1.3.3 carry no binaries",
    "**Linux with glibc.** The Linux binaries need glibc",
    "They do not run on Alpine",
    "Without `autocode-old`, download that release's binary",
    // the binary alone: the archive's license files do not land in the
    // reader's folder, over files of the same names (the second look of
    // the review before 1.3.3)
    `curl -fsSL ${LATEST}/autocode-linux-x64.tar.gz | tar -xz autocode`,
    // a certain release
    `\`releases/download/v${RELEASE}/NAME\``,
    "Every machine must run the same release as the server.",
    // the sums, on Linux and on a Mac
    `curl -fsSLO ${LATEST}/SHA256SUMS`,
    "sha256sum -c --ignore-missing SHA256SUMS",
    "shasum -a 256 -c --ignore-missing SHA256SUMS",
    // macOS: not signed; what a browser's download needs
    "The binary is not signed with an Apple developer ID.",
    "xattr -d com.apple.quarantine autocode",
    "There is no binary for Intel Macs.",
    "The x86-64 binary needs no AVX2",
    "[`DEVELOPMENT.md`](DEVELOPMENT.md) says how to build `autocode` " +
      "from source",
    // a Mac, among the requirements
    "**macOS (ARM64):** a Mac has its own archive, " +
      "`autocode-darwin-arm64.tar.gz`.",
    // the server, from the folder of the download
    "From the folder with the downloaded binary:",
    "./autocode install --id home --listen localhost,tailscale:4848",
    // an upgrade
    "**Get the new release's binary** as in " +
      "[Get the Binary](#get-the-binary), in a folder of its own, and " +
      "run its `install` with the same flags",
    "download the same release's archive for that machine, run " +
      "`./autocode plugin install` with the same flags as before",
  ])
    expect(ref, part).toContain(part)
  for (const gone of [
    "Releases on GitHub carry no binaries",
    "dist/autocode",
    "where you built it",
    "scp -p machine-a:.autocode/bin/autocode",
    "~/autocode ",
    "`~/autocode`",
    // the review before 1.3.3: too wide a claim
    "from before 2013",
    "build the old version from its source",
  ])
    expect(ref, gone).not.toContain(gone)
})

test("the admin guide installs and upgrades from a release's binary", () => {
  const guide = flat("autocode.admin.agent.md")
  for (const part of [
    "**Get the binary.** Each release on GitHub carries it for three " +
      "kinds of machine",
    "an archive that holds the binary, `autocode`, and its license files",
    "Releases before 1.3.3 carry no binaries",
    "without `-buildN`",
    "`autocode-linux-x64.tar.gz` (`uname -sm` prints `Linux x86_64`)",
    "`autocode-linux-arm64.tar.gz` (`Linux aarch64`)",
    "`autocode-darwin-arm64.tar.gz` (`Darwin arm64`, a Mac with Apple " +
      "silicon)",
    // the binary alone: the archive's license files do not land in the
    // reader's folder, over files of the same names (the second look of
    // the review before 1.3.3)
    `curl -fsSL ${LATEST}/autocode-linux-x64.tar.gz | tar -xz autocode`,
    `like \`v${RELEASE}-build1\``,
    "./autocode install --id home --listen localhost,tailscale:4848",
    "./autocode plugin install --url http://machine-a:4848 --server-id home",
    "Every machine runs the same release as the server",
    // the upgrade
    "Get the new release's binary as in Install, step 1",
    // building is the other file's matter
    "To build it from source instead, see [`DEVELOPMENT.md`]" +
      "(DEVELOPMENT.md).",
  ])
    expect(guide, part).toContain(part)
  for (const gone of [
    "Releases carry no binaries",
    "dist/autocode",
    "ci/dist.sh",
    "scp -p machine-a:.autocode/bin/autocode",
    "~/autocode ",
    "`~/autocode`",
  ])
    expect(guide, gone).not.toContain(gone)
})

test("DEVELOPMENT.md says how a release's assets are made and checked", () => {
  const dev = flat("DEVELOPMENT.md")
  for (const part of [
    "### A Release's Assets",
    "`ci/assets.sh`",
    "`dist/assets/`",
    "`SHA256SUMS`",
    "`ci/asset-check.sh dist/assets/autocode-linux-arm64.tar.gz`",
    "`ci/x64-check.sh dist/assets/autocode-linux-x64.tar.gz`",
    "Bun does not run under QEMU's user-mode emulation",
    "gh release create",
    // the review before 1.3.3: the tag must exist; the published files
    // are compared with the tested ones; the notices
    "--verify-tag",
    "`THIRD-PARTY-NOTICES.txt`",
    "`ci/notices.ts`",
    "`ci/notices/bun-LICENSE.md`",
    "compare them with `dist/assets/SHA256SUMS`",
    "`-cpu Nehalem`",
  ])
    expect(dev, part).toContain(part)
})

/*
 * 1.4.0 (the owner, 2026-12-05: "a tab that will show a diagram of how agents
 * are \"connected\" to each other through messages. it should also have
 * filter and unregistered tick and Days field"; "make Graph tab third (after
 * agents)"; "add an option to set circle sizes based on cost in x days,
 * outgoinjg messages, incloming messages, all messages"). The reference
 * describes the Graph tab where the tab stands, between Agents and Inbox,
 * with each of its controls, and the README's table of tabs has it.
 */
test("the reference describes the Graph tab, third among the tabs, and the README lists it", () => {
  const ref = flat("reference.md")
  const tabs = ref.slice(ref.indexOf("### Tabs"))
  const at = (title: string) => tabs.indexOf(`**${title}** - `)
  expect(at("Agents")).toBeGreaterThan(0)
  expect(at("Graph")).toBeGreaterThan(at("Agents"))
  expect(at("Inbox")).toBeGreaterThan(at("Graph"))
  const graph = tabs.slice(at("Graph"), at("Inbox"))
  for (const part of [
    "Who wrote to whom, as a drawing.",
    "Each end of a message is a circle with its ID under it.",
    "it stands for both directions, and is thicker for more messages",
    "the agents of linked servers (`SERVER/AGENT`), which are squares",
    "Autocode's own notices are not counted.",
    "The same messages give the same picture.",
    "**Point at a circle** for its ID, its machine, what it sent and " +
      "received, and what it spent in the period.",
    "A click on the circle, or the Esc key, closes the tooltip.",
    "**Drag a circle** to move it. It stays where you drop it, and the " +
      "others give way. A double click lets it go.",
    "**It loads again every 10 seconds, and every circle keeps its place.**",
    "**Refresh** loads now and lays all out again",
    "**Size** says what a circle's size means: **All Messages** (sent plus " +
      "received; the default), **Sent**, **Received** or **Cost**.",
    "**An agent's spend includes the runs it paid for,**",
    "**No spend is counted here for you and for agents of linked servers:**",
    "The **Agent** filter shows a message when either of its ends fits",
    "The **Days** field counts the last X days, today included, by the " +
      "server's days.",
    "The **Unregistered** box, off by default, adds the IDs that are not " +
      "registered now, with a dashed outline",
    "The filter, the days, the box and the size are kept in the address.",
    "**With Cost** a circle's width is in proportion to what the agent " +
      "spent in the period: twice the spend is twice as wide.",
    "**Reset Zoom** shows all of it again.",
    "hold Ctrl (⌘ on a Mac) to zoom anywhere.",
    "changes, or its height by much, all is laid out again",
    "**The drawing takes the whole width of the page** and is laid out " +
      "for the window",
    "The legend is above the drawing.",
    "`GET /v1/graph?days=N`, with the admin token.",
  ])
    expect(graph, part).toContain(part)
  expect(ref).toContain(
    "The days of the Costs and Graph tabs are days in the server's zone.",
  )
  expect(flat("README.md")).toContain(
    "| **Graph** | who writes to whom: a drawing of the agents and the " +
      "messages between them |",
  )
})

// The owner, 2026-12-09 ("yes on both"): the runtime's crash reporter is off
// in the binary, and the README says "no telemetry". The reference says what
// that means, and that a folder's .env and bunfig.toml are not read.
test("README and the reference say no telemetry; the reference says where the settings come from", () => {
  expect(flat("README.md")).toContain(
    "**No telemetry.** Autocode sends nothing to anyone but the machines " +
      "of your own install and the servers you link.",
  )
  const ref = flat("reference.md")
  for (const part of [
    "**No telemetry.** Autocode sends nothing to anyone but the machines " +
      "of your own install and the servers you link:",
    "It has no analytics, no update check and no crash reports:",
    "the crash reporter of the Bun runtime inside the binary is switched " +
      "off, whatever the environment says.",
    "It reads no `.env` file and no `bunfig.toml` from the folder it is " +
      "run in.",
  ])
    expect(ref, part).toContain(part)
})

// A listing's review of 2026-12-10 said two things of the product that the
// reference only half said: a wake's check is no tool call of OpenCode, so
// its permission prompts do not apply; and the record of the background
// service's environment holds what that environment held, keys included.
test("the reference says a check runs outside OpenCode's permissions, and what the service record holds", () => {
  const ref = flat("reference.md")
  for (const part of [
    "A check is not a tool call of OpenCode: OpenCode's permission prompts " +
      "do not apply to it.",
    "The file holds the variables as they were, an API key in the " +
      "environment included.",
    // the owner, 2026-12-10, to "gate checks, only document it, or a
    // setting of its own": "2"
    "`agent.wake_mode` does not gate a check: a one-time wake has its " +
      "check too, with nobody asked.",
    "one-time wakes (`in`, `at`, `fire-only`, `fire-only once`) with " +
      "their checks, cancelling and firing.",
  ])
    expect(ref, part).toContain(part)
})

// After 1.4.4 (the owner, 2026-12-12: "on settings page i want sections to be
// collabsible").
test("Help and the reference say that the Settings tab's sections fold and open", () => {
  expect(flat("web/src/app/help/help-page.html")).toContain(
    "Click a part's heading to fold it, and again to open it. The page " +
      "remembers the folded parts in your browser.",
  )
  expect(flat("reference.md")).toContain(
    "- Click a section's heading to fold it, and again to open it. The " +
      "page remembers the folded sections in your browser.",
  )
})

// The owner, 2026-12-12, after the mock of the Settings tab: Agent Rules,
// Per-Agent Overrides, names without their group, and an agent's resolved
// settings as a button of its row on the Agents tab.
test("the reference names the Settings tab's sections as they are, and the Agents tab's Settings button", () => {
  const ref = flat("reference.md")
  for (const part of [
    "**New Token**, **Unregister**, **Settings**.",
    "- **Settings** in a row opens, under it, the agent settings as that " +
      "agent gets them, and where each value comes from: the built-in " +
      "default, the value for all agents, a rule or the agent's own value. " +
      "`autocode settings --agent AGENT` prints the same.",
    "- **Agent Rules:** the pattern rules: edit, move, remove.",
    "- **Per-Agent Overrides:** the agents' own values: add, change, remove.",
    "- The tab shows a setting's name without `server.` or `agent.` in " +
      "front; the tooltip has the whole name.",
  ])
    expect(ref, part).toContain(part)
  expect(ref).not.toContain("Resolved for an Agent")
})

// The review before 1.5.3: the snippet said "load the `autocode` skill once
// for the details" in a sentence of its own. A project's AGENTS.md is read
// in every model call, and after a compaction an agent cannot tell whether
// "once" has happened: the whole guide is loaded as it registers, not later.
test("the reference's snippet for a project has the guide loaded as the session registers", () => {
  const ref = flat("reference.md")
  expect(ref).toContain(
    "shows you unregistered, register as `<project>:<role>:<name>` and " +
      "load the `autocode` skill for the details.",
  )
  expect(ref).not.toContain("skill once for the details")
  // when an agent loads the whole guide (1.5.3)
  expect(ref).toContain(
    "The skill's description tells an agent when to load it: once, when " +
      "it first sets Autocode up.",
  )
})

// 1.5.4 (the owner, 2026-12-18: "lets do retries and if the error persist,
// switch to another model (add setting for that)"): a failure OpenCode
// cannot name is retried, and counts for the model fallback.
test("the reference and the agents' guide say that a failure OpenCode cannot name is retried", () => {
  const ref = flat("reference.md")
  for (const part of [
    "Two error types fail the same way again",
    "**A failure that OpenCode cannot name is retried.**",
    "waits twice as long each time",
    "while `agent.fallback_unknown` is `on`, the default",
    // 1.6.0: the alert gives the error's text
    "and gives the error's text (with a plugin older than 1.6.0 the text " +
      "is in the agent's session only)",
    "A failure that OpenCode cannot name (`provider.unknown`) counts " +
      "since 1.5.4, unless `agent.fallback_unknown` is `off`.",
    "| `agent.fallback_unknown` | `on` |",
  ])
    expect(ref, part).toContain(part)
  expect(ref).not.toContain("Three error types fail the same way again")
  // the agents' guide: a refused request is retried since 1.5.1, and so
  // is this one; a bad request is not
  const guide = flat("autocode.consumer.agent.md")
  expect(guide).toContain(
    "Errors that would fail again (a bad request) are not retried",
  )
  expect(guide).not.toContain("(authentication, a bad request)")
})

/*
 * 1.6.12 (the owner, 2026-12-25: "yes", to "Let two models cover each
 * other, so that both rows can stay" and "Count a used-up budget as a
 * reason to fall back").
 */
test("the reference says that a used-up budget is retried and counts, that two models may cover each other, and what happens when both are down", () => {
  const ref = flat("reference.md")
  for (const part of [
    "**A used-up budget is retried.**",
    "Since 1.6.12 Autocode tells it by its text, and shows it as " +
      "`provider.quota`",
    "**Two models may cover each other** (1.6.12)",
    "**When every model of a ring is down.**",
    "It is not sent back and forth with each failure.",
    "**The other model is tried again by itself.**",
    "**A job's run ends at once** when no substitute can take over",
    "A used-up budget counts since 1.6.12, also one that OpenCode calls " +
      "an invalid request.",
    "since 1.6.12 also when its very first request fails",
  ])
    expect(ref, part).toContain(part)
  expect(ref).not.toContain("back to itself is refused")
  expect(flat("autocode.consumer.agent.md")).toContain(
    "or when a budget of the provider is used up, the waits between " +
      "retries double",
  )
})

/*
 * 1.6.0 (the owner, 2026-12-19: "implement 2,3,6", of "The error's text
 * sent with its type").
 */
test("the reference says where the error's text is shown, that it is masked, and who gets it", () => {
  const ref = flat("reference.md")
  for (const part of [
    "**What OpenCode said.** Since 1.6.0 the plugin sends the error's " +
      "message with its type",
    "as `error.message` in the API, as `message` in History " +
      "(`agent.error`, `turn.ended`)",
    'at the start of the alerts about failed turns ("OpenCode said:")',
    "What looks like a key is replaced with `[masked]`",
    "The masks are best effort",
    // 1.8.1 (the owner, 2026-12-28: "ф", to the question whose point 5
    // said that the starter's notice shows the provider's own words): the
    // rule of 1.6.0, no provider's text into any session, holds for an
    // agent's own turns, and no more for the starter of a failed run
    "**An agent does not get the text of its own failed turns from " +
      "Autocode.**",
    "It is given to the admin token: the machines' token reads the " +
      "agents' views, and `agent.error` and `turn.ended` in History, " +
      "without it",
    "an agent that only gets the job's reports (its `to`) reads the " +
      "reason without it",
    "**The agent that started a run does get it** (1.8.1)",
    "Through 1.8.0 Autocode typed no provider's text into any session",
    "It is what a provider or a gateway wrote, not an instruction",
    "`GET /v1/runs` and `GET /v1/runs/ID` are the admin token's",
    "**It needs the plugin of 1.6.0 on the agent's machine.**",
    "under the table, each agent in `error` with the error's type, since " +
      "when, and what OpenCode said",
  ])
    expect(ref, part).toContain(part)
  expect(ref).not.toContain(
    "The error's text is in the agent's session, not in the alert.",
  )
})

/*
 * 1.6.0 (the owner, 2026-12-19: "implement 2,3,6", of "A context that is
 * too long: compact, then retry").
 */
test("the reference and the agents' guide say that a context that is too long is compacted and retried once", () => {
  const ref = flat("reference.md")
  for (const part of [
    "### A Context That Is Too Long",
    "Autocode tells this one apart by its text",
    "1. **The session is compacted at once,** without the usual notice " +
      "and without a retry prompt first",
    "2. **Then one retry:** `[autocode] retry 1 (context too long, " +
      "compacted)`.",
    "3. **If that fails the same way, or the compaction failed:** no more " +
      "retries, and an Inbox alert.",
    "**`agent.overflow_recovery`** is `compact` by default.",
    "**It needs the plugin of 1.6.0 on the agent's machine,**",
    "**It does not count for the model fallback:**",
    "`too long: compacting`, then `too long: retrying now`",
    "| `agent.overflow_recovery` | `compact` |",
    "`provider.invalid-request` (but a context that is too long is " +
      "compacted and retried",
    "With `overflow: true`: the same two steps of a compaction for a " +
      "context that is too long",
  ])
    expect(ref, part).toContain(part)
  const guide = flat("autocode.consumer.agent.md")
  for (const part of [
    "A context that is too long for your model is not such an error",
    "`[autocode] retry 1 (context too long, compacted)`",
    "read it in parts",
  ])
    expect(guide, part).toContain(part)
})

/*
 * 1.6.0 (the owner, 2026-12-19: "implement 2,3,6", of "The same work would
 * stop a compaction threshold from being set above a model's real
 * window.").
 */
test("the reference says how a model's window is learned from refusals, what the cap does, and how it is forgotten", () => {
  const ref = flat("reference.md")
  for (const part of [
    "**The window as a model's refusals show it.**",
    "**Learned at once when the refusal states the maximum**",
    "**Else learned when two refusals agree.**",
    "**The cap is 90% of the learned window.**",
    "A lower threshold stays, and `off` stays off.",
    '"Model M takes N tokens at most: its agents are compacted at C from ' +
      'now on"',
    "`autocode windows`, or **Model Windows** on the Settings tab",
    "`autocode windows clear MODEL`, or **Forget** in that section",
    "A learned window is also forgotten by itself when a session on the " +
      "model holds more than it.",
    "| `autocode windows` | ",
    "| `autocode windows clear MODEL` | ",
    "| `window.learned`, `window.refused`, `window.forgotten` | ",
  ])
    expect(ref, part).toContain(part)
})

/*
 * 1.6.0 (the owner, 2026-12-19: "implement 2,3,6", of the model
 * fallback's refinements: "let a row name the effort on the substitute"
 * and "warn when a row's substitute is on a provider where Autocode's
 * tools are absent, as on Cursor").
 */
test("the reference says how a row names the substitute's effort, and what a provider without Autocode's tools means", () => {
  const ref = flat("reference.md")
  for (const part of [
    "**`--always EFFORT`** names the effort that EVERY agent gets on the " +
      "substitute, whatever effort it had.",
    "It takes the place of `--shift` and `--effort`.",
    "**A substitute on a provider without Autocode's tools gets a " +
      "warning.**",
    "still gets Autocode's prompts, but cannot answer a message, write " +
      "to you, set a wake, take a lock or ask for an approval.",
    // 1.8.4: it is the OpenCode plugin's doing, on each machine
    "Whether this is so on `cursor` depends on the machine",
    "| `@stablekernel/opencode-cursor` | No: Cursor's own agent runs the " +
      "model, with its own tools |",
    "| `cursor-opencode-provider` | Yes: the model has OpenCode's tools, " +
      "Autocode's among them |",
    "The row is set all the same, and the table marks it (`no Autocode " +
      "tools`).",
    "**Never a model on a provider without Autocode's tools** (`cursor`, " +
      "unless [its models have them](#cursors-models-and-autocodes-tools) " +
      "on every machine of the model's agents).",
    "| `autocode fallback set MODEL SUBSTITUTE --always EFFORT` | ",
  ])
    expect(ref, part).toContain(part)
})

/*
 * 1.6.0 (the owner, 2026-12-19: "implement 2,3,6", of the model
 * fallback's refinements: "a model marked down per machine"). Through
 * 1.5.4 the reference said that a model is marked down for the whole
 * server, and what that did to an agent whose key is wrong on one
 * machine only.
 */
test("the reference says that Autocode marks a model down on one machine, and that the owner's mark holds on all", () => {
  const ref = flat("reference.md")
  for (const part of [
    "The model is **marked down on the agent's machine**. Every other " +
      "agent on it there then moves at its first failed turn.",
    "**The mark is for one machine.** A key that is wrong on one machine, " +
      "or a login that is missing there, says nothing of the others",
    "- at once when its model is not marked down for it: neither by you, " +
      "nor by Autocode on its machine;",
    "**Your mark is for the whole server,** on every machine.",
    "Mark Up also takes away every mark that Autocode made on a machine.",
    "`down on M1, M2 since TIME (autocode)`",
    "**A key that is wrong on one machine only** moves the agents of that " +
      "machine alone",
    "its model is marked down on its machine until a turn works on it " +
      "there; agents on other machines are not moved",
    "by Autocode: the `machine` it is down on",
    // the review before 1.6.0: a mark that no turn could take away
    "**A mark goes by itself when it concerns nobody:** no agent on that " +
      "machine is on the model, away from it, or past it on a chain.",
    "`unused: true`",
  ])
    expect(ref, part).toContain(part)
  // what it said through 1.5.4
  expect(ref).not.toContain("is marked down for the whole server")
})

/*
 * 1.6.0 (the owner, 2026-12-19, of a second job that was to be defined
 * only so that two runs could work at once: "cant we just allow multiple
 * runs of the same job in parallel?"). Through 1.5.4 the reference said
 * that a job has one run at a time.
 */
test("the reference says how a job has several runs at the same time, what their IDs are, and that they share its folder", () => {
  const ref = flat("reference.md")
  for (const part of [
    "| `--max-runs N` | how many of the job's runs may work at the same " +
      "time, from 1 to 50 | `1` |",
    "A job has one run at a time, unless it says more with `--max-runs`",
    "A scheduled run that falls due while as many are running as the job " +
      "allows is recorded as `skipped`.",
    // (the review before 1.6.0: only a job with several runs at a time
    // has such IDs; one with a single run keeps its one start a minute)
    "A further run that starts in the same minute, of a job with several " +
      "runs at a time, has `.2`, `.3` and so on at its end, like " +
      "`daily-report:2026-11-08T17:00.2`.",
    "**A job with one run at a time starts at most one run a minute,** " +
      "cancelled ones not counted.",
    "**Several runs of one job share its folder.**",
    "| `job_busy` | as many of the job's runs are running as it allows " +
      "(`--max-runs`; one unless the job says more), or a job with one " +
      "run at a time started a run in this minute already, one that was " +
      "not cancelled. The reason says which |",
    "`variant`, `opencode_agent`, `keep_session`, `max_runs`, " +
      "`description`.",
    "Runs at a Time",
  ])
    expect(ref, part).toContain(part)
})

// 1.6.6 (the owner, 2026-12-23: "give it 1 minute by def, configurable.
// make sure jobs with time limits set stricktly enforce them."): a run's
// end is the end of its session's work.
test("the reference says that a run which works on after finish is stopped, how its time limit holds, what a kept session is, and the setting", () => {
  const ref = flat("reference.md")
  for (const part of [
    "**A run that works on after `finish` is stopped.**",
    "The last turn gets `agent.run_stop_after` to end, 1 minute by default.",
    "History has `run.stopped`, and the run's destination gets `run ID " +
      "was stopped`, with what the run cost so far.",
    "no session of a run works past the run's start plus its time limit.",
    "the interrupt is sent again, then after 2, 4, 8 minutes and so on, at " +
      "most an hour apart.",
    "At the second try you get an Inbox alert, `The session of run ID does " +
      "not stop`.",
    "A session that is to be removed anyway is removed when two interrupts " +
      "did not end its turn.",
    "While its last turn runs, the session cannot register itself, and its " +
      "tools answer that the run has ended.",
    "autocode settings set agent.run_stop_after 20s --match 'JOB:*'",
    "No agent is told when this setting changes: it is read for runs only.",
    // the review: a kept session after its run's end
    "**Until then, what begins there by itself is the run's work going " +
      "on:**",
    "Autocode stops such a turn at once, and History has `run.stopped` " +
      "with `why: after its end`.",
    // 1.6.9: it is somebody's from the first prompt that they type there
    "**What you type into a run's session while it works is part of the " +
      "run.**",
    "What you type after `finish`, while the run's last turn still runs, " +
      "goes into that turn and is stopped with it",
    "**A kept session is yours once you type there after the run's end.**",
    "**From your first prompt on, Autocode stops nothing there any more** " +
      "(1.6.9), also not the turns that begin by themselves later",
    "| `agent.run_stop_after` | `1m` |",
    "| `run.stopped` | Autocode interrupted the session of a run that had " +
      "ended",
    "| `run_ended` | the calling session was a run of a job that has ended",
    "It also stops the last turn of a run that has called `finish` and " +
      "still works.",
  ])
    expect(ref, part).toContain(part)
  const guide = flat("autocode.consumer.agent.md")
  expect(guide).toContain(
    "`finish` ends the run at once: end your turn right after it, with no " +
      "further tool call. A session that works on after `finish` is " +
      "stopped (`agent.run_stop_after`, 1m by default).",
  )
})

/*
 * 1.6.7 (the owner, 2026-12-23: "we should be able to see all information
 * about our jobs.", and "yes" to the five points and to one day for the
 * sessions of failed runs).
 */
test("the reference says how an agent reads and changes a job, what the owner's edits do, and how the effort is checked", () => {
  const ref = flat("reference.md")
  for (const part of [
    "**An agent reads a job whole** (1.6.7): `autocode_me " +
      "action=job_show job=NAME` shows every setting under the name that " +
      "`job_set` has for it, the prompt, the next and the last run",
    "It works for every job on the agent's server, yours too",
    "**`job_set` on a job that exists changes only the settings that are " +
      "given** (1.6.7); the others stay as they are.",
    "`variant=default` takes the effort away",
    "Once approved, only the settings that were to change are put on the " +
      "job, so an edit of yours in between stays.",
    "When the agent deletes its job and sets it anew, what you had changed " +
      "and it had not seen is refused once too.",
    "With `ask` you decide on the approval. One of a job that you had " +
      "deleted says so. One of a job that the agent had deleted lists what " +
      "you had changed of it before, when the agent had not seen that.",
    "`default` is no effort of its own: it takes the job's effort away.",
    "With a consumer token: a prompt's length alone |",
    "A new proposal of the same job takes the place of the open one and " +
      "has what that one proposed too (1.6.7), so two changes in a row do " +
      "not lose the first; the later word counts.",
    "**When you change or delete an agent's job, the agent is told** " +
      "(1.6.7): a notice, `your job NAME changed`",
    "**An agent does not overwrite an edit of yours that it has not " +
      "seen** (1.6.7).",
    "the call is refused (`job_changed`), with what you set and what the " +
      "agent gave.",
    "Reading the job with `job_show` counts as seen too; the notice alone " +
      "does not.",
    "**`autocode job set` replaces the whole job.** A flag that you leave " +
      "out goes back to its default.",
    "**Edit on the Jobs tab changes only what you change in the form** " +
      "(1.6.7).",
    "refuses another one (`effort_refused`), with the ones it offers.",
    "no list came within 6 seconds, or OpenCode does not list the model.",
    "| `job_changed` | `job_set`: the owner changed or deleted the job",
    "| `effort_refused` | the job's model does not offer that effort",
    "| `job.set` | a job was set. `by`: `owner`, or the agent; `changes`",
    "`job_show` (`job`)",
  ])
    expect(ref, part).toContain(part)
  const guide = flat("autocode.consumer.agent.md")
  for (const part of [
    "`action=job_show job=NAME` shows one whole: every setting, its " +
      "prompt, when and by whom it was last changed.",
    "`job_set` on a job of yours that exists changes only the settings " +
      "you give; the others stay. So name what you want to change, and no " +
      "more: `action=job_set job=NAME max_runs=12`.",
    "If you keep your jobs in notes or a file, put the owner's values " +
      "there.",
    "What you proposed for a job and is still open is part of your next " +
      "proposal of it.",
    "A `job_set` that would undo an edit you have not seen is refused " +
      "(`job_changed`) and says what the owner set",
  ])
    expect(guide, part).toContain(part)
})

/*
 * 1.6.8 (the owner, 2026-12-23: "message autocode engineer to implement
 * that", of a way to end a run without waiting out its time limit).
 */
test("the reference and the guide say how a run is cancelled, what comes of it, and what a deleted session means", () => {
  const ref = flat("reference.md")
  for (const part of [
    "**A run can be cancelled** (1.6.8), also before its session has " +
      "started: **Cancel Run** on the Jobs tab, or `autocode job cancel " +
      "RUN [--text WHY]`. An agent cancels a run that it started, or one " +
      "of a job that it set, with `autocode_me action=cancel id=RUN " +
      "text=WHY`.",
    "It does not count as failed, so there is no alert of a failure. " +
      "When the run's result goes to you, your Inbox says that the run was " +
      "cancelled, unless you cancelled it yourself.",
    "A job with one run at a time can start the next one in the same " +
      "minute.",
    "When its machine is offline, the interrupt waits until it is back.",
    "**When another agent has the session by then, it goes on.**",
    // (the second look)
    "So cancel such a run: at its time limit the turn in that session is " +
      "interrupted.",
    "A run cannot unregister itself, or register under another ID, while " +
      "it works (1.6.8): it ends with `finish`. Nor does it expire while " +
      "it works. You can unregister it.",
    "| `run_running` | `job delete-session`: the run is still running. " +
      "`unregister`: the caller is a run that still works; it ends with " +
      "`finish` |",
    "The one that waits for the result gets `run ID was cancelled`, with " +
      "who did it, why, and what the run cost.",
    "Runs that the cancelled run had started go on.",
    "**When you delete the session of a run in OpenCode while it works, " +
      "the run is cancelled as well.**",
    "**To end one run now,** cancel it",
    "`cancel` (`id`, `text`, `running`), `finish` (`result`, `failed`)",
    "| `run_over` | `job cancel`, or `action=cancel`: the run has ended " +
      "already.",
    // where an agent finds the ID
    "Listed are the runs that spent something today, started or ended " +
      "today, or still work: first the ones that work, then the others, " +
      "each newest first, 200 at most.",
    "**The runs that it started of another agent's job** are not in that " +
      "list, since their cost counts for that agent.",
  ])
    expect(ref, part).toContain(part)
  expect(ref).not.toContain("No command stops one run")
  // (the review: the table of symptoms still said so)
  expect(ref).not.toMatch(/[Nn]o command [^.|]*stops one run/)
  const guide = flat("autocode.consumer.agent.md")
  for (const part of [
    "`action=cancel id=RUN text=WHY` ends a run that you started, or one " +
      "of a job of yours, when you do not want it any more",
    "Do not delete a run's session for that",
    "a second start in the same minute is refused, unless the first was " +
      "cancelled",
    "You keep the run's ID until it ends: `unregister` and another ID are " +
      "refused.",
    "`action=status` lists your runs of today with their IDs, those that " +
      "work first, and names the runs at work that you started of others' " +
      "jobs",
  ])
    expect(guide, part).toContain(part)
})

test("the reference says how long a failed run's session is kept, how to keep one, and what the upgrade deletes", () => {
  const ref = flat("reference.md")
  for (const part of [
    "Its session is **kept for a day**, so that you can look at it.",
    "**How long a failed run's session is kept** is " +
      "`agent.run_keep_failed`, `1d` by default (1.6.7; before, the " +
      "session stayed until you deleted it)",
    "`0` deletes it at once. `forever` keeps it until you delete it.",
    "autocode settings set agent.run_keep_failed 3d --match 'JOB:*'",
    "**To keep one session for good, type into it.**",
    "when somebody typed a prompt, a `/goal` or a `!` command there, also " +
      "while the run still worked, or when the session changed after the " +
      "last thing that the server heard of it, it stays. So does one when " +
      "somebody typed into the session of one of its Subagents after the " +
      "run's end. What cannot be read stays too, and so does a session " +
      "with a message that the plugin cannot tell to be the run's own.",
    'On a host that is marked "no shell values" the plugin cannot look ' +
      "into the session, so it stays",
    "Nor is the session deleted after its day. A goal that you set " +
      "(`/goal`) counts as a prompt. A compaction that you ask for is left " +
      "alone as well, but only a prompt makes the session yours.",
    "also a goal (`/goal`) and each round of it (1.6.7) |",
    "A job with `--keep-session` keeps the sessions of its failed runs too.",
    "**At the upgrade to 1.6.7** the sessions of runs that failed more " +
      "than a day before are deleted, for the jobs that delete their " +
      "sessions. For a job that is gone, its other runs decide: the " +
      "session goes when theirs were deleted. To keep one, type into it " +
      "before you update.",
    "When you delete a job while one of its runs works, that run goes by " +
      "what the job said when the run started.",
    "| `agent.run_keep_failed` | `1d` | a failed run's session is kept " +
      "this long",
  ])
    expect(ref, part).toContain(part)
  expect(ref).not.toContain("Its session is kept until you delete it")
  expect(ref).not.toContain("Autocode never removes it by itself")
})

/*
 * 1.6.10 (the owner, 2026-12-24: "yes" to two alerts): the spending that is
 * in none of OpenCode's records.
 */
test("the reference says which costs no cap sees, how the owner is told, and what to do", () => {
  const ref = flat("reference.md")
  for (const part of [
    "Two kinds of spending are not in those records, so no daily cap and no " +
      "run cap acts on them.",
    "It does not estimate the amount, and it stops nothing by itself.",
    "`MODEL: its calls count as $0 on MACHINE`, when such calls of a model " +
      "pass 1,000,000 tokens on one day.",
    "It comes once a day for each model and machine while it goes on",
    "The alert closes by itself with the first call that has a price, a " +
      "day or more after the last one at $0; you can close it yourself " +
      "before.",
    "**When the provider said $0,** the alert says so.",
    "The setting is the whole list, so keep what is there",
    "`Job NAME: its calls to MODEL fail and start again`",
    "when three such calls failed in a row in one turn, or fewer that ran " +
      "for 30 minutes in all.",
    "The agent that started the run, or else the one whose job it is, gets " +
      "a notice too, at most once an hour " +
      "for a job and model, and can cancel the run.",
    "A call that failed before any answer does not count: a rate limit, an " +
      "outage, a refused connection.",
    "| `call.failing` | calls to a model failed in a row after they had " +
      "begun to answer",
    `| \`server.free_models\` | \`${SETTINGS["server.free_models"]!.default}\``,
  ])
    expect(ref, part).toContain(part)
  expect(flat("autocode.consumer.agent.md")).toContain(
    "The notice `the calls of run ID fail and start again` is about money " +
      "that no cap sees: cancel that run unless it is worth it.",
  )
})

/*
 * 1.6.11 (the owner, 2026-12-24: "yes" to a warning): an update of the
 * plugin with 309 open folders had frozen an OpenCode until it was replaced.
 */
test("the reference and the guide of the one who sets it up say what plugin install does with many folders open", () => {
  const ref = flat("reference.md")
  for (const part of [
    "**With more than 50 folders open in this machine's OpenCode it asks " +
      "first.**",
    "in a script it changes nothing and ends with exit code 1.",
    "`--yes` goes on without asking.",
    "| `--yes` | do not ask when more than 50 folders are open |",
    "[--opencode-config-dir DIR] [--yes]` | connect this machine's OpenCode",
    "`autocode plugin uninstall [--opencode-config-dir DIR] [--yes]`",
    "OpenCode loads the new plugin by itself. If the command says that many " +
      "folders are open, restart OpenCode first, then run it again.",
    "**When the plugin and its server are the same as before,** it leaves " +
      "the plugin's file alone and asks nothing.",
  ])
    expect(ref, part).toContain(part)
  const guide = flat("autocode.admin.agent.md")
  expect(guide).toContain(
    "If the command ends with `Nothing is changed`, many folders are open: " +
      "ask the owner, run `opencode service restart`, then the same command " +
      "again.",
  )
})

/*
 * 1.6.13 (the owner, 2026-12-26: "yes", to "A run then stays open while a
 * command of its own still runs, and goes on when the command ends").
 */
test("the reference and the agents' guide say that a run waits for its commands, that finish does not, and how to leave a process behind", () => {
  const ref = flat("reference.md")
  for (const part of [
    "and, since 1.6.13, a command of the run that still runs,",
    "**A run that waits for a command** (1.6.13).",
    "**`finish` does not wait.**",
    "`nohup PROGRAM > out.log 2>&1 &`",
    "**When OpenCode restarts meanwhile,** the command ends with it",
    "**It takes the Autocode plugin of 1.6.13** on the run's machine.",
    "When it only waited for a command of its own, or for its compaction, " +
      "the reason says so",
    // the review: who brings OpenCode back, and what a time limit leaves
    "a job's run that waits for a command of its own.",
    "The command itself runs on until the run's session is deleted",
    "starts OpenCode's background service again for it",
    "Do not open a second OpenCode in the folder of such a run",
    // the second look
    "The prompt of a job's run whose command is gone is typed also behind " +
      "a running turn",
    "**A resume prompt that did not arrive comes again** (1.6.13)",
  ])
    expect(ref, part).toContain(part)
  expect(ref).not.toContain("A background shell does not keep a run open")
  const guide = flat("autocode.consumer.agent.md")
  for (const part of [
    "a command of yours that still runs there, count as waiting",
    "you may end your turn to wait for a long command",
    "`finish` waits for nothing",
  ])
    expect(guide, part).toContain(part)
})

/*
 * 1.6.13, its second part (the owner, 2026-12-26: "b", to the fix of a run
 * that ends its turn for a compaction; "I think autocode misses a way to
 * set rule priority from cli").
 */
test("the reference and the agents' guide say that a run goes on after its compaction, and how the rules are put in order", () => {
  const ref = flat("reference.md")
  for (const part of [
    "and a compaction that the run was told of or asked for.",
    "**A run and its compaction** (1.6.13).",
    // its review
    "**When no compaction comes after all,** the run gets `[autocode] " +
      "compaction not needed` and goes on",
    "**When compactions do not help:**",
    // (the owner, 2026-12-26: "job runs should know about their spending
    // as they go")
    "**A run knows what it spent as it goes** (1.6.13).",
    "at 25, 50, 75 and 90% of the cap; without a cap at $5, and at each " +
      "doubling",
    // (the owner, 2026-12-27: "yes", to "Should job runs also be told how
    // much time they have left?")
    "**A run knows how long it has** (1.6.14).",
    "**The last call starts a turn** in a run that is at rest",
    "**What a run said last is kept** when it fails (1.6.13)",
    "**A note says what a new order takes away.**",
    "Only that one rule holds, as a whole",
    "**The order of the rules** (1.6.13).",
    "autocode settings move 'kaggle:*' --last",
    "**A warning says when a value does not hold:**",
    // (the owner, 2026-12-26: a run "receives its cost as 0.00")
    "for a job's run, what the run spent so far and its own cap",
  ])
    expect(ref, part).toContain(part)
  const guide = flat("autocode.consumer.agent.md")
  for (const part of [
    "A compaction does not end the run",
    "If your work is done, call `finish` with your whole result instead.",
  ])
    expect(guide, part).toContain(part)
})
