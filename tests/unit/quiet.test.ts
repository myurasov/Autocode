/*
 * What the binary sends, and what it reads by itself (the owner, 2026-12-09,
 * to "Should the Mac binary switch off Bun's crash reporter, and should the
 * README say "no telemetry"?": "yes on both").
 *
 * The binary holds the Bun runtime. Compiled as Bun compiles by default, it
 * read the .env and the bunfig.toml of whatever folder it was run in: a
 * folder's AUTOCODE_URL sent the command line, with its token, to another
 * server, and a preload ran inside autocode. And the runtime reports a crash
 * of itself to its makers on a Mac: at the crash it runs
 * `curl -fsSL https://bun.report/...`.
 *
 * The lab programs here are compiled with the build's own flags
 * (compileArgs). The crash tests switch reporting ON in the environment, as
 * a Mac has it by default, and put a stand-in curl alone on the PATH: it
 * writes down how it was called, and no real curl can be found, so nothing
 * is ever sent. They run on a Mac too (ci/mac-check.sh).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { compileArgs } from "../../cli/build.ts"

const root = resolve(import.meta.dir, "../..")
const lab = resolve(import.meta.dir, "../helpers/lab")
let dir: string

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "autocode-quiet-"))
})
afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

// Compiles a lab program the way the binary is compiled. Its name says what
// it is: a Mac keeps a crash file under the program's name.
function compiled(name: string): string {
  const out = join(dir, `autocode-lab-${name}`)
  const res = spawnSync(
    process.execPath,
    compileArgs(join(lab, `${name}.ts`), out),
    { cwd: root, encoding: "utf8", timeout: 120_000 },
  )
  if (res.status !== 0) throw new Error(`compile ${name}: ${res.stderr}`)
  return out
}

// Runs a program that faults, with reporting on and the stand-in curl alone
// on the PATH; what the stand-in was called with ("" when it was not).
async function curlCalls(program: string, name: string): Promise<string> {
  const bin = join(dir, `bin-${name}`)
  const log = join(dir, `curl-${name}.log`)
  mkdirSync(bin)
  writeFileSync(
    join(bin, "curl"),
    '#!/bin/sh\necho "curl $*" >> "$LAB_CURL_LOG"\n',
  )
  chmodSync(join(bin, "curl"), 0o755)
  const res = spawnSync("/bin/sh", ["-c", 'ulimit -c 0; exec "$0"', program], {
    cwd: dir,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      PATH: bin,
      HOME: dir,
      BUN_ENABLE_CRASH_REPORTING: "1",
      LAB_CURL_LOG: log,
    },
  })
  // the program did fault, and the runtime's handler took it
  expect(res.status === 0 ? "ended well" : "faulted").toBe("faulted")
  expect(res.stderr).toContain("Bun has crashed")
  // the report is sent by a child that outlives the program for a moment
  for (let i = 0; i < 30 && !existsSync(log); i++) await Bun.sleep(100)
  return existsSync(log) ? readFileSync(log, "utf8") : ""
}

describe("the compiled binary", () => {
  test("reads no .env and no bunfig.toml from the folder it is run in", () => {
    const folder = join(dir, "a-project")
    mkdirSync(folder)
    writeFileSync(join(folder, ".env"), "LAB_FROM_DOTENV=the-folder\n")
    writeFileSync(join(folder, "bunfig.toml"), 'preload = ["./pre.ts"]\n')
    writeFileSync(join(folder, "pre.ts"), 'console.log("PRELOAD RAN")\n')
    const res = spawnSync(compiled("folder"), [], {
      cwd: folder,
      encoding: "utf8",
      timeout: 60_000,
      env: { PATH: process.env.PATH ?? "", HOME: dir },
    })
    expect([res.status, res.stdout]).toEqual([0, "LAB nothing\n"])
  })

  test("a crash of the runtime is reported to nobody: the binary's first module switches the runtime's reporter off, whatever the environment says", async () => {
    // the same fault without that module: the runtime calls curl
    const control = await curlCalls(compiled("fault"), "control")
    expect(control).toContain("curl -fsSL https://bun.report/")
    expect(await curlCalls(compiled("fault-quiet"), "quiet")).toBe("")
  }, 180_000)

  test("the first thing the command imports is that module", () => {
    const main = readFileSync(resolve(root, "cli/src/main.ts"), "utf8")
    expect(/^import .*$/m.exec(main)?.[0]).toBe('import "./quiet.ts"')
  })
})
