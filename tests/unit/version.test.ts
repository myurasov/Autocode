/*
 * Autocode's version (spec, Stack: Versions): the release plus the build,
 * "<release>-build<n>" for a numbered build and "<release>-dev" for any other
 * (tests, CI); shown to people with a "v". A numbered build's plugin bundle and
 * binary carry its number; ci/build-number.sh hands out each number once.
 */
import { afterAll, describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import {
  MIN_OPENCODE,
  opencodeTooOld,
  pluginSince,
  RELEASE,
  shownVersion,
  VERSION,
  versionOf,
} from "@autocode/shared"
import { compileCli, generate } from "../../cli/build.ts"
import { buildPlugin } from "../../plugin/build.ts"

const root = resolve(import.meta.dir, "../..")
const dirs: string[] = []
async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "autocode-version-"))
  dirs.push(dir)
  return dir
}
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

describe("the version", () => {
  test("is the release plus the build number, or -dev", () => {
    // 1.3.0 (the owner, 2026-11-29: "separate settings into groups ...
    // and prefix each one with server., agent., etc."; "5 1.3.0 with full
    // ci"): every setting's name changes, so the minor number goes up;
    // the build counter keeps counting
    // 1.3.3 (the owner, 2026-12-01: "we would like to publish compiled
    // binaries for linux arm, linux x8664, mac before announcement"): a
    // release carries the binaries, and the docs and Help say so
    // 1.3.2 (the owner, 2026-11-30: "implement now web ui auto-refresh
    // when new autocode version is available"): the page reloads itself
    // 1.4.0-alpha1 (the owner, 2026-12-05: "deploy recovery from such
    // errors now as 1.4.0-rc1 on all machines", then "actually
    // 1.4.0-alpha1"): what 1.4.0 has so far, on his machines before the
    // release
    // 1.4.0 (the owner, 2026-12-05: "ok, now proceed to full 1.4.0, publish
    // release when done"): the Graph tab, the owner's change of an agent's
    // model and effort, the recovery, a job's runs under its row
    // 1.4.1 (the owner, 2026-12-05, of the Graph tab after his look at
    // it: "looks good, release 1.4.1"): the drawing takes the whole width
    // and can be zoomed, the legend stands under the summary, a spend is
    // as wide as its dollars, a tooltip names an agent as MACHINE/ID
    // 1.4.2 (the owner, 2026-12-05: an agent "errored out with "Error:
    // Provider request failed with HTTP 429 ...", but it is not detected";
    // "fold the fix in 1.4.2"): an empty turn that OpenCode starts after a
    // failed one is no recovery
    // 1.4.3 (the owner, 2026-12-05: "address 1, 2, 3, 4, 5, 6, 11, 12, 13
    // (delete) ... release 1.4.3 when done"): nine open points he picked
    // 1.4.4 (the owner, 2026-12-06: "i want model selector to be dropdown
    // list that has all models configured on oc on the machine where an
    // agent lives ..."; then "ok, release 1.4.4"): the model form's lists
    // 1.5.0 (the owner, 2026-12-12: "i want to implement the ability to
    // auto switch the model and/or provider after X retries"; "now
    // impolement, deploy builds as we go to our hosts ..., cut a 1.5.0
    // release with full testing"): the model fallback
    // 1.5.1 (the owner, 2026-12-13: an agent "seems to error out with 403
    // and no recovery attempts"; "fix it, deploy with light tsting so were
    // unblocked, release 1.5.1"): a refused request is retried
    // 1.5.2 (the owner, 2026-12-13, of an alert that an agent's effort
    // was no longer offered: "but im pretty sure max is still offrered
    // for that endpoint"; and "yes" to setting it back): the effort's
    // way back
    // 1.5.3 (the owner, 2026-12-15: "2 yes" to a description that has an
    // agent load the whole guide once, then "now"): the guide is loaded
    // once
    // 1.5.4 (the owner, 2026-12-18, of an agent that stood in the error
    // state after the program that runs its model exited: "lets do
    // retries and if the error persist, switch to another model (add
    // setting for that)"; then "yes now"): a failure OpenCode cannot name
    // is retried
    // 1.6.0 (the owner, 2026-12-19: "implement 2,3,6", and "cant we just
    // allow multiple runs of the same job in parallel?"; then "yes" to
    // the release): what a failure said, a context that is too long, a
    // model's learned window, the fallback's refinements, several runs
    // of one job at a time
    // 1.6.1 (the owner, 2026-12-19: "ok, for now impl busy, 1, 3", then
    // "cut a release"): whether a turn runs, beside an agent's status; a
    // listed window below what the model has taken stays out
    // 1.6.2 (the owner, 2026-12-19: "yes" to an agent's job list with its
    // run limit and running count; 2026-12-20: "now" to the release)
    // 1.6.6 (the owner, 2026-12-23: "give it 1 minute by def,
    // configurable. make sure jobs with time limits set stricktly enforce
    // them.", then "then cut a release", to the finding on a finished
    // run whose session worked on for hours): a run's end is the end of
    // its session's work
    // 1.6.7 (the owner, 2026-12-23: "we should be able to see all
    // information about our jobs.", and "yes" to building and releasing
    // it): an agent reads its job whole, a job changes only in what is
    // named, the owner's edits are not lost
    // 1.6.8 (the owner, 2026-12-23: "message autocode engineer to
    // implement that", of a way to end a run): a run can be cancelled,
    // and one whose session was deleted ends at once
    // 1.6.9 (the owner, 2026-12-24: "Clear it and fix it", of an OpenCode
    // with 320 folders open): the folders of an OpenCode share one poll,
    // and an ended run's session is somebody's once they type there
    // 1.6.10 (the owner, 2026-12-24: "yes" to two alerts): the costs that no
    // cap sees are told of
    // 1.6.11 (the owner, 2026-12-24: "yes" to a warning): the plugin changes
    // on a machine with many open folders only on a yes
    expect(RELEASE).toBe("1.6.11")
    expect(versionOf(RELEASE, "165")).toBe("1.6.11-build165")
    // a name after the numbers, as the alpha had
    expect(versionOf("1.4.0-alpha1", "114")).toBe("1.4.0-alpha1-build114")
    expect(versionOf("0.1.0", "7")).toBe("0.1.0-build7")
    expect(versionOf("0.1.0", "")).toBe("0.1.0-dev")
    expect(versionOf("0.1.0")).toBe("0.1.0-dev")
  })

  test("of an unnumbered build (these tests) is -dev", () => {
    expect(VERSION).toBe(`${RELEASE}-dev`)
  })

  // (1.6.8: five of them had stayed at 1.6.7, and so had bun.lock)
  test("every package file says the release, and so do the lock files and the examples of DEVELOPMENT.md", async () => {
    const root = resolve(import.meta.dir, "../..")
    const read = async (file: string) =>
      JSON.parse(await readFile(join(root, file), "utf8"))
    for (const part of ["", "cli/", "plugin/", "server/", "shared/", "web/"])
      expect((await read(`${part}package.json`)).version, part).toBe(RELEASE)
    const lock = await read("web/package-lock.json")
    expect([lock.version, lock.packages[""].version]).toEqual([
      RELEASE,
      RELEASE,
    ])
    const said = async (file: string, form: RegExp) =>
      [...(await readFile(join(root, file), "utf8")).matchAll(form)].map(
        (m) => m[1],
      )
    const parts = await said(
      "bun.lock",
      /"name": "@autocode\/\w+",\s+"version": "([^"]+)"/g,
    )
    expect(parts).toEqual([RELEASE, RELEASE, RELEASE, RELEASE])
    const examples = await said("DEVELOPMENT.md", /\bv(\d+\.\d+\.\d+)-build/g)
    expect(examples.length).toBeGreaterThan(0)
    expect(new Set(examples)).toEqual(new Set([RELEASE]))
  })

  // The owner, 2026-11-17: "make opencode 2.3 base minumum supported
  // versiobn".
  test("OpenCode's minimum is 2.3.0; only a plain release number below it is too old", () => {
    expect(MIN_OPENCODE).toBe("2.3.0")
    for (const v of ["2.2.0", "v2.2.9", "1.14.33", "2.2.99", "0.9.0"])
      expect(opencodeTooOld(v), v).toBe(true)
    for (const v of [
      "2.3.0",
      "v2.3.0",
      "2.3.1",
      "2.10.0",
      "3.0.0",
      "",
      "local",
      "0.0.0-dev-1304",
      "2.2.0-beta-1",
    ])
      expect(opencodeTooOld(v), v).toBe(false)
  })

  // 1.6.7: a plugin that would delete a session without its look, or that
  // lists models for a session only, is not asked
  test("a plugin's is a release or a later one; one that says none is older", () => {
    for (const version of [
      "1.6.7",
      "1.6.7-build164",
      "1.6.7-dev",
      "1.6.10",
      "1.7.0-alpha1-build200",
      "2.0.0",
    ])
      expect(pluginSince(version, "1.6.7"), version).toBe(true)
    for (const version of [
      "1.6.6-build163",
      "1.5.9",
      "0.9.9",
      "0.1.0",
      "",
      "local",
      null,
      undefined,
    ])
      expect(pluginSince(version, "1.6.7"), String(version)).toBe(false)
  })

  test("is shown with a v; a name or nothing stays as it is", () => {
    expect(shownVersion("0.1.0-build7")).toBe("v0.1.0-build7")
    expect(shownVersion("2.2.0")).toBe("v2.2.0")
    expect(shownVersion("v2.2.0")).toBe("v2.2.0")
    expect(shownVersion("local")).toBe("local")
    expect(shownVersion("")).toBe("")
  })
})

describe("a numbered build", () => {
  // The bundle makes its version as it loads: a numbered build has the number
  // in place of the AUTOCODE_BUILD name, which an unnumbered one keeps (and
  // finds undefined).
  test("bundles the plugin with its number", async () => {
    const bundle = async (build?: string) => {
      const out = await buildPlugin(root, { build, outdir: await scratch() })
      return (await readFile(out, "utf8")).match(/var VERSION = .*/)?.[0]
    }
    expect(await bundle("42")).toBe('var VERSION = versionOf(RELEASE, "42");')
    expect(await bundle()).toContain("AUTOCODE_BUILD")
  })

  test("compiles a binary that says its number", async () => {
    const plugin = resolve(root, "cli/src/generated/plugin.ts")
    if (!existsSync(plugin)) await generate()
    const bin = join(await scratch(), "autocode")
    await compileCli(bin, { build: "43" })
    const run = Bun.spawnSync([bin, "--version"], { timeout: 20_000 })
    expect(run.stdout.toString().trim()).toBe(`v${RELEASE}-build43`)
  }, 120_000)
})

describe("ci/build-number.sh", () => {
  const next = (file: string) =>
    Bun.spawn(["bash", resolve(root, "ci/build-number.sh"), file], {
      stdout: "pipe",
      stderr: "pipe",
    })
  const text = async (proc: ReturnType<typeof next>) => {
    expect(await proc.exited).toBe(0)
    return (await new Response(proc.stdout).text()).trim()
  }

  test("counts up from 1, from the number in the file", async () => {
    const file = join(await scratch(), "build-number")
    expect(await text(next(file))).toBe("1")
    expect(await text(next(file))).toBe("2")
    await writeFile(file, "41\n")
    expect(await text(next(file))).toBe("42")
    expect((await readFile(file, "utf8")).trim()).toBe("42")
  })

  test("never hands out a number twice, even to builds at the same time", async () => {
    const file = join(await scratch(), "build-number")
    const numbers = await Promise.all(
      Array.from({ length: 8 }, () => text(next(file))),
    )
    expect(numbers.map(Number).sort((a, b) => a - b)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8,
    ])
  })

  test("refuses a counter that is not a number", async () => {
    const file = join(await scratch(), "build-number")
    await writeFile(file, "seven\n")
    const proc = next(file)
    expect(await proc.exited).not.toBe(0)
    expect((await readFile(file, "utf8")).trim()).toBe("seven")
  })
})
