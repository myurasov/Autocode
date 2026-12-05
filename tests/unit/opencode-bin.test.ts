/*
 * The test rig runs the OpenCode it names (1.4.0). The Docker suites build
 * their OpenCode image from a table of releases and sums
 * (ci/images/opencode/sums.txt); the suite that runs on the machine itself
 * (agents) gets its binary from ci/opencode-bin.sh: the installed OpenCode
 * when it is the version asked for, else the release's archive, checked
 * against the same table and kept in a cache. Before 1.4.0 that suite
 * started the installed OpenCode whatever version the run named.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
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
import { MIN_OPENCODE } from "../../shared/src/version.ts"

const root = resolve(import.meta.dir, "../..")
const linux = process.platform === "linux"
const ASSET =
  process.arch === "arm64"
    ? "opencode-linux-arm64.tar.gz"
    : "opencode-linux-x64-baseline.tar.gz"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true })
})

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "opencode-bin-"))
  dirs.push(dir)
  return dir
}

// A stand-in for an OpenCode binary: it says its version, as OpenCode does.
function fakeOpenCode(file: string, version: string) {
  mkdirSync(resolve(file, ".."), { recursive: true })
  writeFileSync(file, `#!/bin/sh\necho "opencode v${version}"\n`)
  chmodSync(file, 0o755)
}

// A release's archive at the address the script downloads from, and the
// table's line for it.
function release(dir: string, version: string, says = version) {
  const stage = join(dir, "stage", version)
  fakeOpenCode(join(stage, "opencode"), says)
  const at = join(dir, "files", version)
  mkdirSync(at, { recursive: true })
  const made = spawnSync(
    "tar",
    ["-czf", join(at, ASSET), "-C", stage, "opencode"],
    { encoding: "utf8", timeout: 30_000 },
  )
  expect(made.status).toBe(0)
  const sum = createHash("sha256")
    .update(readFileSync(join(at, ASSET)))
    .digest("hex")
  return `${version} ${ASSET} ${sum}\n`
}

function run(dir: string, version: string, sums: string) {
  writeFileSync(join(dir, "sums.txt"), `# a table for the test\n${sums}`)
  return spawnSync("bash", [resolve(root, "ci/opencode-bin.sh"), version], {
    encoding: "utf8",
    timeout: 60_000,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: join(dir, "home"),
      AUTOCODE_CI_CACHE: join(dir, "cache"),
      OPENCODE_SUMS: join(dir, "sums.txt"),
      OPENCODE_FILES: `file://${join(dir, "files")}`,
    },
  })
}

describe("ci/opencode-bin.sh: a binary of the version asked for", () => {
  test("the installed OpenCode is used when it is that version", () => {
    const dir = scratch()
    const installed = join(dir, "home/.opencode/bin/opencode")
    fakeOpenCode(installed, "9.9.1")
    const res = run(dir, "9.9.1", "")
    expect(res.stderr).toBe("")
    expect(res.status).toBe(0)
    expect(res.stdout.trim()).toBe(installed)
    expect(existsSync(join(dir, "cache"))).toBe(false)
  })

  test.skipIf(!linux)(
    "another version is downloaded, checked against the table and kept",
    () => {
      const dir = scratch()
      fakeOpenCode(join(dir, "home/.opencode/bin/opencode"), "9.9.1")
      const res = run(dir, "9.9.2", release(dir, "9.9.2"))
      expect(res.stderr).toBe("")
      expect(res.status).toBe(0)
      const kept = join(dir, "cache/opencode/9.9.2/opencode")
      expect(res.stdout.trim()).toBe(kept)
      const says = spawnSync(kept, ["--version"], { encoding: "utf8" })
      expect(says.stdout.trim()).toBe("opencode v9.9.2")
      // the next time the kept one is used: nothing is downloaded
      rmSync(join(dir, "files"), { recursive: true })
      const again = run(dir, "9.9.2", "")
      expect(again.status).toBe(0)
      expect(again.stdout.trim()).toBe(kept)
    },
  )

  test.skipIf(!linux)("an archive with another sum is refused", () => {
    const dir = scratch()
    release(dir, "9.9.2")
    const res = run(dir, "9.9.2", `9.9.2 ${ASSET} ${"0".repeat(64)}\n`)
    expect(res.status).not.toBe(0)
    expect(res.stdout).toBe("")
    expect(res.stderr).toContain("does not have the sum")
    expect(existsSync(join(dir, "cache/opencode/9.9.2/opencode"))).toBe(false)
  })

  test.skipIf(!linux)("a version the table does not list is refused", () => {
    const dir = scratch()
    const res = run(dir, "9.9.3", release(dir, "9.9.2"))
    expect(res.status).not.toBe(0)
    expect(res.stdout).toBe("")
    expect(res.stderr).toContain(`no sum for OpenCode 9.9.3 (${ASSET})`)
    expect(res.stderr).toContain("sums.txt")
  })

  test.skipIf(!linux)(
    "an archive whose binary says another version is refused",
    () => {
      const dir = scratch()
      const res = run(dir, "9.9.2", release(dir, "9.9.2", "9.9.0"))
      expect(res.status).not.toBe(0)
      expect(res.stdout).toBe("")
      expect(res.stderr).toContain("says it is 9.9.0")
      expect(existsSync(join(dir, "cache/opencode/9.9.2/opencode"))).toBe(false)
    },
  )

  test("no version asked for: how it is called", () => {
    const res = spawnSync("bash", [resolve(root, "ci/opencode-bin.sh")], {
      encoding: "utf8",
      timeout: 30_000,
    })
    expect(res.status).not.toBe(0)
    expect(res.stderr).toContain("ci/opencode-bin.sh VERSION")
  })
})

describe("the rig's OpenCode", () => {
  const table = readFileSync(
    resolve(root, "ci/images/opencode/sums.txt"),
    "utf8",
  )
    .split("\n")
    .filter((line) => line.trim() && !line.startsWith("#"))
    .map((line) => line.split(/\s+/))
  const rig = /OPENCODE_VERSION:-([0-9.]+)\}/.exec(
    readFileSync(resolve(root, "ci/run.sh"), "utf8"),
  )?.[1]

  test("the suites run on OpenCode 2.4.5 unless told otherwise", () => {
    expect(rig).toBe("2.4.5")
    const dockerfile = readFileSync(
      resolve(root, "ci/images/opencode/Dockerfile"),
      "utf8",
    )
    expect(dockerfile).toContain("ARG OPENCODE_VERSION=2.4.5\n")
    for (const image of ["node", "machine"])
      expect(
        readFileSync(resolve(root, `ci/images/${image}/Dockerfile`), "utf8"),
      ).toContain("ARG OPENCODE_IMAGE=localhost/autocode-ci/opencode:2.4.5\n")
  })

  test("the table has both archives of that version and of the minimum", () => {
    for (const version of [rig, MIN_OPENCODE])
      for (const asset of [
        "opencode-linux-arm64.tar.gz",
        "opencode-linux-x64-baseline.tar.gz",
      ]) {
        const lines = table.filter(([v, a]) => v === version && a === asset)
        expect(`${version} ${asset}: ${lines.length}`).toBe(
          `${version} ${asset}: 1`,
        )
        expect(lines[0]?.[2]).toMatch(/^[0-9a-f]{64}$/)
      }
  })

  test("the image takes its sum from the table, the host suite its binary from the script", () => {
    const dockerfile = readFileSync(
      resolve(root, "ci/images/opencode/Dockerfile"),
      "utf8",
    )
    expect(dockerfile).toContain("COPY sums.txt")
    expect(dockerfile).not.toContain("OPENCODE_SHA256")
    const runner = readFileSync(resolve(root, "ci/run.sh"), "utf8")
    expect(runner).toContain('ci/opencode-bin.sh "$opencode_version"')
    expect(runner).toContain('--opencode-version "$opencode_version"')
    expect(runner).toContain('export OPENCODE_VERSION="$opencode_version"')
  })
})
