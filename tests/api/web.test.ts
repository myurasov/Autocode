/*
 * The server serves the web UI's static files, with the app's index for any
 * other page path.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { startServer } from "@autocode/server"
import { VERSION } from "@autocode/shared"
import { FakeClock, PRESET_ADMIN, PRESET_CONSUMER } from "../helpers/server.ts"

const dirs: string[] = []
const stops: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const s of stops.splice(0)) await s()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

async function withWeb(
  web: { dir?: string; files?: Record<string, string> } | undefined,
) {
  const dataDir = mkdtempSync(join(tmpdir(), "autocode-web-data-"))
  dirs.push(dataDir)
  const server = await startServer({
    dataDir,
    id: "web",
    listen: ["127.0.0.1:0"],
    clock: new FakeClock(),
    maintenanceEvery: 0,
    presetTokens: { admin: PRESET_ADMIN, consumer: PRESET_CONSUMER },
    web,
    log: () => {},
  })
  stops.push(() => server.stop())
  return server.url
}

function site(): string {
  const dir = mkdtempSync(join(tmpdir(), "autocode-web-"))
  dirs.push(dir)
  writeFileSync(join(dir, "index.html"), "<html>app</html>")
  mkdirSync(join(dir, "assets"))
  writeFileSync(join(dir, "assets", "main.js"), "console.log(1)")
  return dir
}

describe("web UI files", () => {
  test("/ is the app; files are served with their types; other page paths get the app too", async () => {
    const url = await withWeb({ dir: site() })
    const root = await fetch(`${url}/`)
    expect(root.status).toBe(200)
    expect(root.headers.get("content-type")).toContain("text/html")
    expect(await root.text()).toBe("<html>app</html>")
    const js = await fetch(`${url}/assets/main.js`)
    expect(js.headers.get("content-type")).toContain("javascript")
    expect(await js.text()).toBe("console.log(1)")
    expect(await (await fetch(`${url}/agents`)).text()).toBe("<html>app</html>")
  })

  test("API paths never fall back to the app, and paths cannot leave the folder", async () => {
    const url = await withWeb({ dir: site() })
    const api = await fetch(`${url}/v1/nope`)
    expect(api.status).toBe(404)
    expect(((await api.json()) as any).error.code).toBe("not_found")
    const outside = await fetch(`${url}/..%2f..%2fetc/passwd`)
    expect(await outside.text()).toBe("<html>app</html>")
  })

  test("embedded files (the compiled binary, which renames them: index-hesr7jyr.html) work the same way", async () => {
    const dir = site()
    writeFileSync(join(dir, "index-hesr7jyr.html"), "<html>app</html>")
    writeFileSync(join(dir, "main-0ab12cd3.js"), "console.log(1)")
    const url = await withWeb({
      files: {
        "/index.html": join(dir, "index-hesr7jyr.html"),
        "/assets/main.js": join(dir, "main-0ab12cd3.js"),
      },
    })
    expect(await (await fetch(`${url}/`)).text()).toBe("<html>app</html>")
    const js = await fetch(`${url}/assets/main.js`)
    expect(await js.text()).toBe("console.log(1)")
    expect(js.headers.get("cache-control")).toBe("public, max-age=3600")
    // the app's page is never cached, also when asked for by name
    for (const path of ["/", "/index.html", "/settings"]) {
      const page = await fetch(`${url}${path}`)
      await page.text()
      expect(`${path} ${page.headers.get("cache-control")}`).toBe(
        `${path} no-cache`,
      )
    }
  })

  test("the app cannot be framed by another site (clickjacking), and nothing is type-sniffed", async () => {
    const url = await withWeb({ dir: site() })
    for (const path of ["/", "/settings", "/assets/main.js"]) {
      const res = await fetch(`${url}${path}`)
      await res.text()
      expect(res.headers.get("content-security-policy")).toContain(
        "frame-ancestors 'none'",
      )
      expect(res.headers.get("x-frame-options")).toBe("DENY")
      expect(res.headers.get("x-content-type-options")).toBe("nosniff")
    }
  })

  /*
   * 1.3.2 (the owner, 2026-11-30: "implement now web ui auto-refresh when
   * new autocode version is available, so that i dont have to press page
   * reload in that case and dont forget to do so"): the page knows which
   * version's files it runs, because the server that serves it says so in
   * the page; it compares that with /v1/info and reloads itself.
   */
  test("the app's page says which version served it, in a tag before the end of its head", async () => {
    const dir = site()
    const PAGE =
      "<!doctype html>\n<html>\n<head>\n  <title>Autocode</title>\n" +
      "</head>\n<body><app-root></app-root></body>\n</html>\n"
    writeFileSync(join(dir, "index.html"), PAGE)
    // a file that is not the page keeps every byte, whatever it holds
    writeFileSync(join(dir, "assets", "main.js"), 'const end = "</head>"')
    const TAG = `<meta name="autocode-version" content="${VERSION}">`
    const WITH = PAGE.replace("</head>", `${TAG}\n</head>`)
    expect(WITH).not.toBe(PAGE)
    const url = await withWeb({ dir })
    for (const path of ["/", "/index.html", "/agents", "/settings"]) {
      const page = await fetch(`${url}${path}`)
      expect(page.status, path).toBe(200)
      expect(await page.text(), path).toBe(WITH)
      expect(page.headers.get("content-type"), path).toContain("text/html")
      expect(page.headers.get("cache-control"), path).toBe("no-cache")
      expect(page.headers.get("x-frame-options"), path).toBe("DENY")
      expect(page.headers.get("content-security-policy"), path).toContain(
        "frame-ancestors 'none'",
      )
    }
    const js = await fetch(`${url}/assets/main.js`)
    expect(await js.text()).toBe('const end = "</head>"')
    expect(js.headers.get("content-type")).toContain("javascript")
    // the version in the page is the one the API says
    const info = (await (await fetch(`${url}/v1/info`)).json()) as any
    expect(info.version).toBe(VERSION)
    // a release before the release has a name after the numbers: 1.4.0-alpha1
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+(-[a-z]+\d*)?-(dev|build\d+)$/)
    // asked for its headers only, the page answers the same way
    const head = await fetch(`${url}/`, { method: "HEAD" })
    expect(head.status).toBe(200)
    expect(head.headers.get("content-type")).toContain("text/html")
    expect(await head.text()).toBe("")
  })

  test("the embedded page (the compiled binary) says its version too; a page without a head is served as it is", async () => {
    const dir = site()
    writeFileSync(
      join(dir, "index-hesr7jyr.html"),
      "<html><head><title>a</title></head><body>app</body></html>",
    )
    const url = await withWeb({
      files: { "/index.html": join(dir, "index-hesr7jyr.html") },
    })
    for (const path of ["/", "/inbox"])
      expect(await (await fetch(`${url}${path}`)).text(), path).toBe(
        "<html><head><title>a</title>" +
          `<meta name="autocode-version" content="${VERSION}">\n` +
          "</head><body>app</body></html>",
      )
    const plain = await withWeb({ dir: site() })
    expect(await (await fetch(`${plain}/`)).text()).toBe("<html>app</html>")
  })

  test("without web files, / answers 404 in the API's error shape", async () => {
    const url = await withWeb(undefined)
    expect((await fetch(`${url}/`)).status).toBe(404)
  })
})
