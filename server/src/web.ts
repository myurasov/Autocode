/*
 * The web UI's request handler, which the server tries before the API: it
 * serves the app's files with safety and cache headers, writes the server's
 * version into the app's page, and leaves API paths to the API.
 */

import { existsSync, statSync } from "node:fs"
import { join, normalize, sep } from "node:path"

/*
 * The web UI's static files: from a folder (development) or embedded in the
 * binary (a map of URL path to file). Any GET outside the API that names no
 * file gets the app's index.html, so the app's own pages load directly.
 */
export interface WebFiles {
  dir?: string
  files?: Record<string, string>
}

// No other site may frame the app (it acts with the signed-in token), and no
// file is type-sniffed.
const SAFETY = {
  "content-security-policy": "frame-ancestors 'none'",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
}

/*
 * The page with the version of the server that serves it, in a tag right
 * before the end of its head (1.3.2; the owner, 2026-11-30: "implement now
 * web ui auto-refresh when new autocode version is available"): the page
 * knows which version's files it runs, compares that with /v1/info, and
 * reloads itself when the server runs another. A page without a head is
 * left as it is.
 */
export const VERSION_TAG = "autocode-version"

export function withVersion(page: string, version: string): string {
  const at = page.indexOf("</head>")
  if (at < 0) return page
  const safe = version
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
  return (
    `${page.slice(0, at)}<meta name="${VERSION_TAG}" content="${safe}">\n` +
    page.slice(at)
  )
}

export function webHandler(
  web: WebFiles | undefined,
  version = "",
): ((req: Request) => Response | Promise<Response> | undefined) | undefined {
  if (!web?.dir && !web?.files) return undefined
  const root = web.dir ? normalize(web.dir) : undefined

  const lookup = (path: string): string | undefined => {
    if (web.files) return web.files[path]
    if (!root) return undefined
    const file = normalize(join(root, path))
    if (
      file !== root &&
      !file.startsWith(root.endsWith(sep) ? root : root + sep)
    )
      return undefined
    try {
      return existsSync(file) && statSync(file).isFile() ? file : undefined
    } catch {
      return undefined
    }
  }

  return (req) => {
    if (req.method !== "GET" && req.method !== "HEAD") return undefined
    let path: string
    try {
      path = decodeURIComponent(new URL(req.url).pathname)
    } catch {
      return undefined
    }
    if (path.startsWith("/v1/") || path === "/v1" || path === "/openapi.json")
      return undefined
    const named = path === "/" ? undefined : lookup(path)
    const file = named ?? lookup("/index.html")
    if (!file) return undefined
    /*
     * The app's page is never cached, whatever path asked for it (the binary's
     * embedded files have other names); its assets have content hashes in their
     * names and are cached for an hour.
     */
    const page = !named || path === "/index.html"
    const cache = page ? "no-cache" : "public, max-age=3600"
    const headers = { "cache-control": cache, ...SAFETY }
    if (!page || !version) return new Response(Bun.file(file), { headers })
    // read at each request: it is small, and a folder's file may change
    return Bun.file(file)
      .text()
      .then(
        (text) =>
          new Response(withVersion(text, version), {
            headers: { "content-type": "text/html;charset=utf-8", ...headers },
          }),
        // a page that cannot be read as text goes as the file it is
        () => new Response(Bun.file(file), { headers }),
      )
  }
}
