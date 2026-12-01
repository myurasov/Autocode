/*
 * A release carries the binaries (1.3.3; the owner, 2026-12-01: "we would
 * like to publish compiled binaries for linux arm, linux x8664, mac before
 * announcement"). ci/assets.sh packs a build's binaries as the release's
 * assets: one archive for each kind of machine, with one file inside, and
 * the sums. ci/asset-check.sh checks an archive on a machine of its kind;
 * what it does with a real binary is tested where one exists (the install
 * suite), what it refuses is tested here.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const root = resolve(import.meta.dir, "../..")
const TARGETS = ["linux-arm64", "linux-x64", "darwin-arm64"]
const ARCHIVES = TARGETS.map((t) => `autocode-${t}.tar.gz`).sort()

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true })
})

function run(script: string, args: string[], env: Record<string, string> = {}) {
  const res = spawnSync("bash", [resolve(root, script), ...args], {
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, ...env },
  })
  return { code: res.status, out: res.stdout, err: res.stderr }
}

const sh = (command: string, cwd: string) =>
  spawnSync("bash", ["-c", command], { cwd, encoding: "utf8", timeout: 60_000 })

// A build's folder with a stand-in for each target's binary.
function dist(targets = TARGETS): string {
  const dir = mkdtempSync(join(tmpdir(), "autocode-assets-"))
  dirs.push(dir)
  for (const target of targets) {
    const file = join(dir, `autocode-${target}`)
    writeFileSync(file, `#!/bin/sh\necho "the binary for ${target}"\n`)
    chmodSync(file, 0o700)
    // a build's time, the same in every run of the test
    utimesSync(file, 1_796_000_000, 1_796_000_000)
  }
  return dir
}

// The kind of this machine, as the assets are named.
const HERE =
  process.platform === "darwin"
    ? "darwin-arm64"
    : process.arch === "x64"
      ? "linux-x64"
      : "linux-arm64"
const ELSEWHERE = HERE === "linux-x64" ? "linux-arm64" : "linux-x64"

describe("ci/assets.sh", () => {
  test("packs each target's binary as autocode-<target>.tar.gz with one file, autocode, mode 0755, and writes SHA256SUMS over the three", () => {
    const dir = dist()
    const res = run("ci/assets.sh", [dir])
    expect(res.err).toBe("")
    expect(res.code).toBe(0)
    const assets = join(dir, "assets")
    expect(readdirSync(assets).sort()).toEqual(["SHA256SUMS", ...ARCHIVES])
    for (const target of TARGETS) {
      const list = sh(
        `tar -tvzf autocode-${target}.tar.gz --numeric-owner`,
        assets,
      ).stdout.trim()
      // one file; anybody may run it, whatever the build's file allowed;
      // no user of the build machine
      expect(list.split("\n").length, list).toBe(1)
      expect(list).toMatch(/^-rwxr-xr-x 0\/0 .* autocode$/)
      const out = mkdtempSync(join(tmpdir(), "autocode-unpack-"))
      dirs.push(out)
      expect(
        sh(`tar -xzf ${assets}/autocode-${target}.tar.gz && ./autocode`, out)
          .stdout,
      ).toBe(`the binary for ${target}\n`)
    }
    // the sums: one line for each archive, and they hold
    const sums = readFileSync(join(assets, "SHA256SUMS"), "utf8")
    expect(
      sums
        .trim()
        .split("\n")
        .map((line) => line.replace(/^[0-9a-f]{64} {2}/, "")),
    ).toEqual(ARCHIVES)
    expect(sh("sha256sum -c SHA256SUMS", assets).status).toBe(0)
    // what it says: the assets, to give to the release
    for (const name of ["SHA256SUMS", ...ARCHIVES])
      expect(res.out, name).toContain(name)
  })

  test("the same binaries give the same archives, byte for byte", () => {
    const a = dist()
    const b = dist()
    expect(run("ci/assets.sh", [a]).code).toBe(0)
    expect(run("ci/assets.sh", [b]).code).toBe(0)
    expect(readFileSync(join(a, "assets/SHA256SUMS"), "utf8")).toBe(
      readFileSync(join(b, "assets/SHA256SUMS"), "utf8"),
    )
    // and a second run over the same folder replaces what was there
    expect(run("ci/assets.sh", [a]).code).toBe(0)
    expect(readdirSync(join(a, "assets")).sort()).toEqual([
      "SHA256SUMS",
      ...ARCHIVES,
    ])
  })

  test("refuses a build that lacks a target, names it, and leaves no assets", () => {
    const dir = dist(["linux-arm64", "darwin-arm64"])
    const res = run("ci/assets.sh", [dir])
    expect(res.code).not.toBe(0)
    expect(res.err).toContain(
      `assets: ${dir}/autocode-linux-x64 is missing: build every target ` +
        "with AUTOCODE_TARGETS=all ci/dist.sh",
    )
    expect(readdirSync(dir)).not.toContain("assets")
  })

  test("AUTOCODE_ASSET_TARGETS packs only the targets it names", () => {
    const dir = dist(["linux-arm64"])
    const res = run("ci/assets.sh", [dir], {
      AUTOCODE_ASSET_TARGETS: "linux-arm64",
    })
    expect(res.code).toBe(0)
    expect(readdirSync(join(dir, "assets")).sort()).toEqual([
      "SHA256SUMS",
      "autocode-linux-arm64.tar.gz",
    ])
  })
})

describe("ci/asset-check.sh", () => {
  // The assets of a stand-in build, for this machine's kind and another.
  function assets(): string {
    const dir = dist()
    expect(run("ci/assets.sh", [dir]).code).toBe(0)
    return join(dir, "assets")
  }

  test("without an archive it says how it is used", () => {
    const res = run("ci/asset-check.sh", [])
    expect(res.code).toBe(2)
    expect(res.err).toContain(
      "usage: ci/asset-check.sh <autocode-TARGET.tar.gz>",
    )
  })

  test("an archive for another kind of machine is not run: it says which kind this machine is", () => {
    const res = run("ci/asset-check.sh", [
      join(assets(), `autocode-${ELSEWHERE}.tar.gz`),
    ])
    expect(res.code).toBe(1)
    expect(res.out).toContain(`FAIL  the archive is for this machine (${HERE})`)
    expect(res.out).not.toContain("pass  it starts")
    expect(res.out).toMatch(/asset-check: \d+ passed, [1-9]\d* failed/)
  })

  test("an archive whose sum is not the one in SHA256SUMS beside it fails, and is not unpacked", () => {
    const dir = assets()
    const name = `autocode-${HERE}.tar.gz`
    // another file under the archive's name
    writeFileSync(join(dir, name), readFileSync(join(dir, name)).reverse())
    const res = run("ci/asset-check.sh", [join(dir, name)])
    expect(res.code).toBe(1)
    expect(res.out).toContain("FAIL  its sum is the one in SHA256SUMS")
    expect(res.out).not.toContain("pass  it holds one file")
  })

  test("an archive that holds anything but the one file autocode fails", () => {
    const dir = mkdtempSync(join(tmpdir(), "autocode-two-"))
    dirs.push(dir)
    mkdirSync(join(dir, "in"))
    writeFileSync(join(dir, "in/autocode"), "#!/bin/sh\necho v0.0.0-dev\n")
    writeFileSync(join(dir, "in/extra"), "x")
    const name = `autocode-${HERE}.tar.gz`
    expect(sh(`tar -C in -czf ${name} autocode extra`, dir).status).toBe(0)
    const res = run("ci/asset-check.sh", [join(dir, name)])
    expect(res.code).toBe(1)
    // no SHA256SUMS beside it: said, not failed
    expect(res.out).toContain("skip  no SHA256SUMS beside the archive")
    expect(res.out).toContain("FAIL  it holds one file, autocode")
  })

  test("a binary that says another version than the expected one fails", () => {
    const dir = mkdtempSync(join(tmpdir(), "autocode-version-"))
    dirs.push(dir)
    mkdirSync(join(dir, "in"))
    writeFileSync(join(dir, "in/autocode"), "#!/bin/sh\necho v1.2.3-build4\n")
    chmodSync(join(dir, "in/autocode"), 0o755)
    const name = `autocode-${HERE}.tar.gz`
    expect(sh(`tar -C in -czf ${name} autocode`, dir).status).toBe(0)
    const res = run("ci/asset-check.sh", [join(dir, name)], {
      AUTOCODE_EXPECT_VERSION: "v1.2.3-build5",
    })
    expect(res.code).toBe(1)
    expect(res.out).toContain("pass  it holds one file, autocode")
    expect(res.out).toContain(
      "FAIL  it starts and prints its version (v1.2.3-build5)",
    )
  })
})
