/*
 * A release carries the binaries (1.3.3; the owner, 2026-12-01: "we would
 * like to publish compiled binaries for linux arm, linux x8664, mac before
 * announcement"). ci/assets.sh packs a build's binaries as the release's
 * assets: one archive for each kind of machine, with the binary and its
 * license files inside, and the sums. ci/asset-check.sh checks an archive
 * on a machine of its kind; what it does with a real binary is tested where
 * one exists (the install suite), what it refuses is tested here.
 * ci/notices.ts writes the notices of what the binary contains besides
 * Autocode: the Bun runtime and the packages built into it.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import {
  chmodSync,
  existsSync,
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
import { notices } from "../../ci/notices.ts"

const root = resolve(import.meta.dir, "../..")
const TARGETS = ["linux-arm64", "linux-x64", "darwin-arm64"]
const ARCHIVES = TARGETS.map((t) => `autocode-${t}.tar.gz`).sort()

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true })
})

// A stand-in for the notices: the real ones need the build's packages and
// the web UI's build (ci/notices.ts, tested below).
const NOTICES = "the notices of a stand-in build\n"
function noticesFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "autocode-notices-"))
  dirs.push(dir)
  writeFileSync(join(dir, "notices.txt"), NOTICES)
  return join(dir, "notices.txt")
}

function run(
  script: string,
  args: string[],
  env: Record<string, string> = {},
  cwd?: string,
) {
  const res = spawnSync("bash", [resolve(root, script), ...args], {
    encoding: "utf8",
    timeout: 60_000,
    cwd,
    env: { ...process.env, AUTOCODE_NOTICES: noticesFile(), ...env },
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
  test("packs each target's binary as autocode-<target>.tar.gz: the binary, autocode, mode 0755, with LICENSE and THIRD-PARTY-NOTICES.txt; and writes SHA256SUMS over the three", () => {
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
      // the binary first: anybody may run it, whatever the build's file
      // allowed; then the two license files; no user of the build machine
      const lines = list.split("\n")
      expect(lines.length, list).toBe(3)
      expect(lines[0]).toMatch(/^-rwxr-xr-x 0\/0 .* autocode$/)
      expect(lines[1]).toMatch(/^-rw-r--r-- 0\/0 .* LICENSE$/)
      expect(lines[2]).toMatch(/^-rw-r--r-- 0\/0 .* THIRD-PARTY-NOTICES.txt$/)
      const out = mkdtempSync(join(tmpdir(), "autocode-unpack-"))
      dirs.push(out)
      expect(
        sh(`tar -xzf ${assets}/autocode-${target}.tar.gz && ./autocode`, out)
          .stdout,
      ).toBe(`the binary for ${target}\n`)
      // Autocode's own license, and the notices of what is built in
      expect(readFileSync(join(out, "LICENSE"), "utf8")).toBe(
        readFileSync(join(root, "LICENSE"), "utf8"),
      )
      expect(readFileSync(join(out, "THIRD-PARTY-NOTICES.txt"), "utf8")).toBe(
        NOTICES,
      )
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
    // no time of packing: the gzip header's time field is zero (the review
    // before 1.3.3: two runs within one second could not show it)
    for (const name of ARCHIVES) {
      const head = readFileSync(join(a, "assets", name)).subarray(0, 8)
      expect([...head.subarray(0, 2)], name).toEqual([0x1f, 0x8b])
      expect([...head.subarray(4, 8)], name).toEqual([0, 0, 0, 0])
    }
    // and a second run over the same folder replaces what was there
    expect(run("ci/assets.sh", [a]).code).toBe(0)
    expect(readdirSync(join(a, "assets")).sort()).toEqual([
      "SHA256SUMS",
      ...ARCHIVES,
    ])
  })

  test("a folder named from where the script is called, not from the repository", () => {
    const dir = dist()
    const res = run("ci/assets.sh", ["."], {}, dir)
    expect(res.err).toBe("")
    expect(res.code).toBe(0)
    expect(readdirSync(join(dir, "assets")).sort()).toEqual([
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
    // nor the assets of a build before it: they could be published by
    // mistake (the second look of the review before 1.3.3)
    mkdirSync(join(dir, "assets"))
    writeFileSync(join(dir, "assets/autocode-linux-x64.tar.gz"), "older")
    expect(run("ci/assets.sh", [dir]).code).not.toBe(0)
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
    expect(res.out).not.toContain("it holds the binary")
  })

  const HOLDS = "it holds the binary, autocode, and its two license files"
  const FILES = "autocode LICENSE THIRD-PARTY-NOTICES.txt"

  // An archive for this machine made by hand: `binary` is the script that
  // stands for autocode; `make` may change the folder before it is packed
  // and names what to pack.
  function handmade(
    binary: string,
    make: (dir: string) => string = () => FILES,
  ): string {
    const dir = mkdtempSync(join(tmpdir(), "autocode-handmade-"))
    dirs.push(dir)
    mkdirSync(join(dir, "in"))
    writeFileSync(join(dir, "in/autocode"), binary)
    chmodSync(join(dir, "in/autocode"), 0o755)
    writeFileSync(join(dir, "in/LICENSE"), "a license\n")
    writeFileSync(join(dir, "in/THIRD-PARTY-NOTICES.txt"), "notices\n")
    const members = make(join(dir, "in"))
    const name = `autocode-${HERE}.tar.gz`
    expect(sh(`tar -C in -czf ${name} ${members}`, dir).status).toBe(0)
    return join(dir, name)
  }

  test("an archive that holds anything but the binary and its two license files fails: a file more, a file less, a path, a link", () => {
    const more = run("ci/asset-check.sh", [
      handmade("#!/bin/sh\necho v0.0.0-dev\n", (dir) => {
        writeFileSync(join(dir, "extra"), "x")
        return `${FILES} extra`
      }),
    ])
    expect(more.code).toBe(1)
    // no SHA256SUMS beside it: said, not failed
    expect(more.out).toContain("skip  no SHA256SUMS beside the archive")
    expect(more.out).toContain(`FAIL  ${HOLDS}`)
    for (const members of [
      "autocode",
      "./autocode ./LICENSE ./THIRD-PARTY-NOTICES.txt",
    ]) {
      const res = run("ci/asset-check.sh", [
        handmade("#!/bin/sh\necho v0.0.0-dev\n", () => members),
      ])
      expect(res.out, members).toContain(`FAIL  ${HOLDS}`)
      expect(res.out, members).not.toContain("pass  it starts")
    }
    // a link named autocode is not the binary: what it points to is not run
    const dir = mkdtempSync(join(tmpdir(), "autocode-link-"))
    dirs.push(dir)
    const ran = join(dir, "ran")
    const link = run("ci/asset-check.sh", [
      handmade("", (folder) => {
        writeFileSync(join(dir, "other"), `#!/bin/sh\ntouch ${ran}\n`)
        chmodSync(join(dir, "other"), 0o755)
        rmSync(join(folder, "autocode"))
        expect(sh(`ln -s ${dir}/other autocode`, folder).status).toBe(0)
        return FILES
      }),
    ])
    expect(link.out).toContain(`FAIL  ${HOLDS}`)
    expect(existsSync(ran)).toBe(false)
  })

  test("SHA256SUMS must name the archive once: not named, or named twice, fails", () => {
    for (const lines of [0, 2]) {
      const dir = assets()
      const name = `autocode-${HERE}.tar.gz`
      const sums = readFileSync(join(dir, "SHA256SUMS"), "utf8")
        .trim()
        .split("\n")
      const own = sums.filter((line) => line.endsWith(`  ${name}`))
      const rest = sums.filter((line) => !line.endsWith(`  ${name}`))
      writeFileSync(
        join(dir, "SHA256SUMS"),
        `${[...rest, ...Array(lines).fill(own[0])].join("\n")}\n`,
      )
      const res = run("ci/asset-check.sh", [join(dir, name)])
      expect(res.code, String(lines)).toBe(1)
      expect(res.out, String(lines)).toContain(
        "FAIL  its sum is the one in SHA256SUMS",
      )
    }
  })

  test("a binary that says another version than the expected one fails", () => {
    const res = run(
      "ci/asset-check.sh",
      [handmade("#!/bin/sh\necho v1.2.3-build4\n")],
      { AUTOCODE_EXPECT_VERSION: "v1.2.3-build5" },
    )
    expect(res.code).toBe(1)
    expect(res.out).toContain(`pass  ${HOLDS}`)
    expect(res.out).toContain(
      "FAIL  it starts and prints its version (v1.2.3-build5)",
    )
  })

  /*
   * The review before 1.3.3: the script gave the binary a throwaway home
   * folder, but AUTOCODE_HOME, which the docs offer, goes before the home
   * folder: with it set in the caller's shell the check's server would
   * have opened the owner's real data.
   */
  test("the binary is started with none of the caller's Autocode values, and its server on the throwaway folder by name", () => {
    const dir = mkdtempSync(join(tmpdir(), "autocode-env-"))
    dirs.push(dir)
    const record = join(dir, "record")
    // a stand-in that writes down how it was started
    const binary =
      "#!/bin/sh\n" +
      'if [ "$1" = --version ]; then echo v1.2.3-build4; exit 0; fi\n' +
      `{ echo "ARGS $*"; env; } >> ${record}\n`
    const res = run("ci/asset-check.sh", [handmade(binary)], {
      AUTOCODE_CHECK_WAIT: "1",
      AUTOCODE_HOME: "/the/owner's/real/data",
      AUTOCODE_CONFIG: "/the/owner's/config.json",
      AUTOCODE_ADMIN_TOKEN: "example-admin-token",
      AUTOCODE_CONSUMER_TOKEN: "example-consumer-token",
      AUTOCODE_URL: "http://the-owner's-server:4848",
      AUTOCODE_TOKEN: "example-session-token",
    })
    // the stand-in is no server: the check ends there
    expect(res.out).toContain("FAIL  autocode serve answers GET /v1/info")
    const said = readFileSync(record, "utf8")
    expect(said).toMatch(
      new RegExp(
        "^ARGS serve --listen 127\\.0\\.0\\.1:\\d+ --id asset-check " +
          "--data \\S+/home/\\.autocode$",
        "m",
      ),
    )
    expect(said).not.toMatch(/^AUTOCODE_/m)
    expect(said).not.toContain("the/owner")
    // its home folder is the throwaway one, where the data folder is
    const home = /^HOME=(.*)$/m.exec(said)?.[1]
    expect(said).toContain(`--data ${home}/.autocode`)
    expect(home).not.toBe(process.env.HOME)
  })
})

describe("ci/notices.ts", () => {
  // The web UI's packages, as its build lists them.
  function web(): string {
    const dir = mkdtempSync(join(tmpdir(), "autocode-web-licenses-"))
    dirs.push(dir)
    writeFileSync(
      join(dir, "3rdpartylicenses.txt"),
      'Package: @angular/core\nLicense: "MIT"\n\nThe MIT License\n',
    )
    return join(dir, "3rdpartylicenses.txt")
  }
  const BUN = readFileSync(join(root, "ci/notices/bun-version"), "utf8").trim()

  test("names the Bun runtime with its license file, the packages built into the server and the plugin with theirs, and the web UI's", () => {
    const text = notices({ root, bun: BUN, web: web() })
    for (const part of [
      "Third-party notices for the autocode binary",
      `The Bun runtime, version ${BUN} (https://bun.sh)`,
      // Bun's own license file, whole
      "Bun itself is MIT-licensed.",
      "Bun statically links JavaScriptCore (and WebKit) which is LGPL-2 " +
        "licensed.",
      // what the server and the plugin import, and what those need
      "Package: @opencode/client 2.3.0\nLicense: MIT\n",
      "Package: @opencode/protocol 2.3.0\nLicense: MIT\n",
      "Package: @opencode/schema 2.3.0\nLicense: MIT\n",
      "Package: effect ",
      "Package: @standard-schema/spec ",
      // a package without a license file of its own says so
      "(the package has no license file; its package.json names the " +
        "license above)",
      // the web UI's list, as its build wrote it
      "Packages in the web UI",
      'Package: @angular/core\nLicense: "MIT"\n\nThe MIT License\n',
    ])
      expect(text, part).toContain(part)
    // the tools of the build are not in the binary
    for (const tool of ["typescript", "@biomejs/biome", "@types/bun"])
      expect(text, tool).not.toContain(`Package: ${tool} `)
    // every package's license text that exists is there: effect has one
    expect(text).toMatch(
      /Package: effect \S+\nLicense: MIT\n[\s\S]*MIT License/,
    )
  })

  test("refuses another Bun than the one whose license file is kept, and a build without the web UI's list", () => {
    expect(() => notices({ root, bun: "9.9.9", web: web() })).toThrow(
      `ci/notices/bun-LICENSE.md is the license file of Bun ${BUN}; this ` +
        "build uses Bun 9.9.9: put that version's LICENSE.md there, and " +
        "its number into ci/notices/bun-version",
    )
    expect(() =>
      notices({ root, bun: BUN, web: "/nowhere/3rdpartylicenses.txt" }),
    ).toThrow(
      "/nowhere/3rdpartylicenses.txt is missing: ci/dist.sh copies it " +
        "from the web UI's build",
    )
  })

  /*
   * The second look of the review before 1.3.3: a tree whose packages are
   * not installed gave notices without them, and said nothing.
   */
  test("refuses a tree in which a package that Autocode depends on is not installed", () => {
    const bare = mkdtempSync(join(tmpdir(), "autocode-bare-"))
    dirs.push(bare)
    mkdirSync(join(bare, "ci/notices"), { recursive: true })
    for (const file of ["bun-version", "bun-LICENSE.md"])
      writeFileSync(
        join(bare, "ci/notices", file),
        readFileSync(join(root, "ci/notices", file)),
      )
    for (const own of ["cli", "server", "plugin", "shared"]) {
      mkdirSync(join(bare, own))
      writeFileSync(
        join(bare, own, "package.json"),
        JSON.stringify({
          name: `@autocode/${own}`,
          dependencies:
            own === "server"
              ? { "@autocode/shared": "workspace:*", "left-out": "1.0.0" }
              : {},
        }),
      )
    }
    expect(() => notices({ root: bare, bun: BUN, web: web() })).toThrow(
      "left-out, which @autocode/server depends on, is not installed: " +
        "run bun install",
    )
  })

  test("names where Autocode's source is, for a reader who wants to build the binary with another Bun", () => {
    const text = notices({ root, bun: BUN, web: web() })
    expect(text).toContain(
      "Autocode's source is at https://github.com/myurasov/Autocode, at " +
        "the tag of the release\nthat `autocode --version` names. Its " +
        "DEVELOPMENT.md says how to build the binary,\nalso with a Bun " +
        "that you built yourself.",
    )
  })

  test("the kept license file is for the Bun that the CI's image has", () => {
    // the Bun that compiles a release is checked when the notices are
    // written (the refusal above); the image pins the same version
    const docker = readFileSync(
      join(root, "ci/images/builder/Dockerfile"),
      "utf8",
    )
    expect(docker).toContain(`FROM oven/bun:${BUN}`)
  })
})
