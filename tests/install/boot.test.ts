/*
 * `autocode install` on a machine that boots systemd: user `ac` (uid 1000) has
 * lingering on.
 */
import { describe, expect, test } from "bun:test"
import { resolve } from "node:path"
import { docker } from "../helpers/docker.ts"
import { until } from "../helpers/wait.ts"

const host = process.env.INSTALL_CONTAINER ?? ""
const asUser = [
  "exec",
  "-u",
  "ac",
  "-e",
  "XDG_RUNTIME_DIR=/run/user/1000",
  "-e",
  "DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus",
  "-w",
  "/home/ac",
  host,
]

async function booted() {
  return until(
    async () => {
      const res = await docker(
        ["exec", host, "systemctl", "is-system-running"],
        10_000,
      )
      const state = res.stdout.trim()
      return state === "running" || state === "degraded" ? state : undefined
    },
    { timeoutMs: 90_000, intervalMs: 500, what: "systemd to finish booting" },
  )
}

async function userManager() {
  await until(
    async () =>
      (
        await docker(
          [...asUser, "systemctl", "--user", "is-system-running"],
          10_000,
        )
      ).stdout.trim() !== "",
    {
      timeoutMs: 60_000,
      intervalMs: 500,
      what: "the user's systemd manager",
    },
  )
}

async function answers(): Promise<any> {
  return until(
    async () => {
      const res = await docker(
        [
          "exec",
          host,
          "curl",
          "-fsS",
          "--max-time",
          "2",
          "http://127.0.0.1:4848/v1/info",
        ],
        10_000,
      )
      return res.code === 0 ? JSON.parse(res.stdout) : undefined
    },
    { timeoutMs: 60_000, intervalMs: 500, what: "the service to answer" },
  )
}

describe("autocode install", () => {
  test("the machine boots systemd and has the autocode binary", async () => {
    expect(["running", "degraded"]).toContain(await booted())
    expect(
      (await docker(["exec", host, "autocode", "--version"], 10_000)).code,
    ).toBe(0)
  })

  test("install starts a user service that answers, keeps its tokens 0600, and comes back at boot", async () => {
    await userManager()
    const res = await docker(
      [...asUser, "autocode", "install", "--listen", "127.0.0.1:4848"],
      120_000,
    )
    expect(res.stderr).toBe("")
    expect(res.code).toBe(0)
    expect(res.stdout).toContain("installed: autocode.service")
    expect(res.stdout).toMatch(
      /server install-host v\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?-dev answers/,
    )
    expect((await answers()).id).toBe("install-host")
    const active = await docker(
      [...asUser, "systemctl", "--user", "is-active", "autocode.service"],
      10_000,
    )
    expect(active.stdout.trim()).toBe("active")
    const mode = await docker(
      ["exec", host, "stat", "-c", "%a", "/home/ac/.autocode/admin.token"],
      10_000,
    )
    expect(mode.stdout.trim()).toBe("600")

    expect((await docker(["restart", "--time=5", host], 120_000)).code).toBe(0)
    await booted()
    expect((await answers()).id).toBe("install-host")
  })

  test("uninstall stops and removes the service, keeps the binary and data", async () => {
    await userManager()
    const res = await docker([...asUser, "autocode", "uninstall"], 60_000)
    expect(res.code).toBe(0)
    const unit = await docker(
      [
        "exec",
        host,
        "test",
        "-e",
        "/home/ac/.config/systemd/user/autocode.service",
      ],
      10_000,
    )
    expect(unit.code, "the unit file is gone").not.toBe(0)
    const binary = await docker(
      [...asUser, "/home/ac/.autocode/bin/autocode", "--version"],
      10_000,
    )
    expect(binary.code, "the installed binary stays").toBe(0)
    const active = await docker(
      [...asUser, "systemctl", "--user", "is-active", "autocode.service"],
      10_000,
    )
    expect(active.stdout.trim()).not.toBe("active")
    const data = await docker(
      ["exec", host, "test", "-f", "/home/ac/.autocode/admin.token"],
      10_000,
    )
    expect(data.code).toBe(0)
    const down = await docker(
      [
        "exec",
        host,
        "curl",
        "-fsS",
        "--max-time",
        "2",
        "http://127.0.0.1:4848/v1/info",
      ],
      10_000,
    )
    expect(down.code).not.toBe(0)
  })
})

/*
 * 1.3.3 (the owner, 2026-12-01: "we would like to publish compiled binaries
 * for linux arm, linux x8664, mac before announcement"): ci/assets.sh packs
 * a build's binaries as a release's assets, and ci/asset-check.sh checks an
 * archive on a machine of its kind. Here with this machine's real binary.
 */
describe("a release's archive", () => {
  test("packed from this machine's binary, it passes ci/asset-check.sh here: the sum, the files, the version, the folder's files left unread, a server that answers, the tokens, the web UI, the command line; no server is left running", async () => {
    await userManager()
    const ci = resolve(import.meta.dir, "../../ci")
    const arch = (
      await docker(["exec", host, "uname", "-m"], 10_000)
    ).stdout.trim()
    const target = arch === "x86_64" ? "linux-x64" : "linux-arm64"
    // /tmp is mounted noexec here: the check's work folder goes elsewhere
    expect(
      (
        await docker(
          [...asUser, "mkdir", "-p", "rel/ci", "rel/dist", "rel/tmp"],
          10_000,
        )
      ).code,
    ).toBe(0)
    // the two scripts, and Autocode's LICENSE, which goes into the archive
    for (const file of ["ci/assets.sh", "ci/asset-check.sh", "LICENSE"])
      expect(
        (
          await docker(
            ["cp", `${ci}/../${file}`, `${host}:/home/ac/rel/${file}`],
            30_000,
          )
        ).code,
        file,
      ).toBe(0)
    const packed = await docker(
      [
        ...asUser,
        "bash",
        "-c",
        // the notices need the build's folders: a stand-in here
        "echo 'the notices' > rel/notices.txt && " +
          `cp /usr/local/bin/autocode rel/dist/autocode-${target} && ` +
          `AUTOCODE_ASSET_TARGETS=${target} AUTOCODE_NOTICES=rel/notices.txt ` +
          "bash rel/ci/assets.sh rel/dist",
      ],
      180_000,
    )
    expect(packed.stderr).toBe("")
    expect(packed.code).toBe(0)
    const said = (
      await docker(["exec", host, "autocode", "--version"], 10_000)
    ).stdout.trim()
    // without it, the check says what is wrong with the folder
    const noexec = await docker(
      [
        ...asUser,
        "bash",
        "rel/ci/asset-check.sh",
        `rel/dist/assets/autocode-${target}.tar.gz`,
      ],
      60_000,
    )
    expect(noexec.code).toBe(1)
    expect(noexec.stdout).toContain(
      "programs may not be run there: set TMPDIR to a folder where they may",
    )
    const checked = await docker(
      [
        ...asUser,
        "bash",
        "-c",
        "TMPDIR=/home/ac/rel/tmp bash rel/ci/asset-check.sh " +
          `rel/dist/assets/autocode-${target}.tar.gz`,
      ],
      240_000,
    )
    expect(checked.stdout).toContain("asset-check: 9 passed, 0 failed")
    for (const line of [
      "pass  its sum is the one in SHA256SUMS",
      `pass  the archive is for this machine (${target})`,
      "pass  it holds the binary, autocode, and its two license files",
      `pass  it starts and prints its version (${said})`,
      "pass  it reads no .env and no bunfig.toml from the folder it is " +
        "run in",
      "pass  autocode serve answers GET /v1/info with that version",
      "pass  the first start saved the owner's tokens 0600",
      "pass  it serves the web UI, and the page carries that version",
      "pass  the command line reaches the server as the owner",
    ])
      expect(checked.stdout, line).toContain(line)
    expect(checked.code).toBe(0)
    // it leaves nothing running ([a]: the pattern does not match the
    // shell that carries it)
    const left = await docker(
      [...asUser, "bash", "-c", "pgrep -u ac -f '[a]utocode serve' || true"],
      10_000,
    )
    expect(left.stdout.trim()).toBe("")
  })
})
