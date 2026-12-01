/*
 * The notices of what the autocode binary contains besides Autocode (1.3.3:
 * a release carries the binaries, so copies of other people's code go out
 * with it): the Bun runtime, the packages that the server, the command line
 * and the plugin import, and the web UI's packages.
 *   bun ci/notices.ts > THIRD-PARTY-NOTICES.txt
 * ci/assets.sh puts the file into each archive, beside Autocode's LICENSE.
 *
 * - Bun: its license file is kept in ci/notices/bun-LICENSE.md, for the
 *   version in ci/notices/bun-version. A build with another Bun is refused
 *   until that version's file is there.
 * - The packages: every "dependencies" entry of this repository's own
 *   packages that is not one of them, and what those need in turn, each
 *   with the license its package.json names and its license files.
 * - The web UI: the list that its build writes (3rdpartylicenses.txt),
 *   which ci/dist.sh copies to web/dist/web/.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

const RULE = "=".repeat(80)
const OWN = ["cli", "server", "plugin", "shared"]

interface Found {
  name: string
  version: string
  license: string
  source: string
  dir: string
}

// A package's folder as Node finds it from another package's folder: up
// through the node_modules folders, then Bun's shared one.
function find(name: string, from: string, root: string): string | undefined {
  let dir = realpathSync(from)
  for (;;) {
    const there = join(dir, "node_modules", name)
    if (existsSync(join(there, "package.json"))) return realpathSync(there)
    const up = dirname(dir)
    if (up === dir) break
    dir = up
  }
  const shared = join(root, "node_modules/.bun/node_modules", name)
  return existsSync(join(shared, "package.json"))
    ? realpathSync(shared)
    : undefined
}

function manifest(dir: string): any {
  return JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))
}

function sourceOf(pkg: any): string {
  const repo =
    typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url
  return String(repo ?? pkg.homepage ?? "")
    .replace(/^git\+/, "")
    .replace(/\.git$/, "")
}

// The packages in the binary: what this repository's packages depend on,
// and what those depend on. A peer or an optional one that is not
// installed is not in it; a plain dependency that is not installed stops
// the notices (a tree without its packages would give a list without
// them).
function packages(root: string): Found[] {
  const found = new Map<string, Found>()
  const walk = (dir: string, own: boolean) => {
    const pkg = manifest(dir)
    const needs = {
      ...pkg.dependencies,
      ...pkg.optionalDependencies,
      ...(own ? {} : pkg.peerDependencies),
    }
    for (const [name, range] of Object.entries(needs)) {
      if (String(range).startsWith("workspace:")) continue
      const at = find(name, dir, root)
      if (!at) {
        if (pkg.dependencies?.[name] !== undefined)
          throw new Error(
            `${name}, which ${pkg.name} depends on, is not installed: ` +
              "run bun install",
          )
        continue
      }
      const dep = manifest(at)
      const key = `${dep.name}@${dep.version}`
      if (found.has(key)) continue
      found.set(key, {
        name: dep.name,
        version: dep.version,
        license: String(dep.license ?? "not named"),
        source: sourceOf(dep),
        dir: at,
      })
      walk(at, false)
    }
  }
  for (const own of OWN) walk(join(root, own), true)
  return [...found.values()].sort((a, b) =>
    `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`),
  )
}

function licenseTexts(dir: string): string {
  const files = readdirSync(dir)
    .filter((f) => /^(licen[sc]e|copying|notice)/i.test(f))
    .sort()
  if (!files.length)
    return (
      "(the package has no license file; its package.json names the " +
      "license above)\n"
    )
  return files
    .map((f) => readFileSync(join(dir, f), "utf8").trimEnd())
    .join("\n\n")
    .concat("\n")
}

export function notices(options: {
  root: string
  // the version of the Bun that builds the binary
  bun: string
  // the web UI's 3rdpartylicenses.txt
  web: string
}): string {
  const { root, bun, web } = options
  const kept = readFileSync(join(root, "ci/notices/bun-version"), "utf8").trim()
  if (bun !== kept)
    throw new Error(
      `ci/notices/bun-LICENSE.md is the license file of Bun ${kept}; this ` +
        `build uses Bun ${bun}: put that version's LICENSE.md there, and ` +
        "its number into ci/notices/bun-version",
    )
  if (!existsSync(web))
    throw new Error(
      `${web} is missing: ci/dist.sh copies it from the web UI's build`,
    )
  const section = (title: string) => `${RULE}\n${title}\n${RULE}\n`
  const bunLicense = readFileSync(
    join(root, "ci/notices/bun-LICENSE.md"),
    "utf8",
  )
  const out = [
    "Third-party notices for the autocode binary\n",
    "The autocode binary is Autocode, under the Apache License 2.0 (the " +
      "file LICENSE),\nbuilt into one file with Bun. It contains the Bun " +
      "runtime and the packages below,\neach under its own license.\n",
    "Autocode's source is at https://github.com/myurasov/Autocode, at " +
      "the tag of the release\nthat `autocode --version` names. Its " +
      "DEVELOPMENT.md says how to build the binary,\nalso with a Bun " +
      "that you built yourself.\n",
    section(`The Bun runtime, version ${bun} (https://bun.sh)`),
    `Its license file, LICENSE.md, at the tag bun-v${bun} of ` +
      "https://github.com/oven-sh/bun:\n",
    `${bunLicense.trimEnd()}\n`,
    section("Packages in the server, the command line and the plugin"),
  ]
  for (const p of packages(root))
    out.push(
      `Package: ${p.name} ${p.version}\nLicense: ${p.license}\n` +
        `${p.source ? `Source: ${p.source}\n` : ""}\n${licenseTexts(p.dir)}`,
      `${"-".repeat(80)}\n`,
    )
  out.push(
    section("Packages in the web UI"),
    `${readFileSync(web, "utf8").trimEnd()}\n`,
  )
  return out.join("\n")
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "..")
  process.stdout.write(
    notices({
      root,
      bun: Bun.version,
      web:
        process.env.AUTOCODE_WEB_LICENSES ??
        join(root, "web/dist/web/3rdpartylicenses.txt"),
    }),
  )
}
