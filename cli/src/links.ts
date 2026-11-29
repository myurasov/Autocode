/*
 * The owner's commands for links between servers (1.2.0): links, link add,
 * link remove. A link's token is a file on each side, never on the screen.
 */
import { chmodSync, existsSync, rmSync, writeFileSync } from "node:fs"
import {
  ApiError,
  isLinkToken,
  newLinkToken,
  Unreachable,
} from "@autocode/shared"
import { CliError, type Parsed } from "./args.ts"
import { local, table } from "./commands.ts"
import { connect, readTokenFile } from "./connect.ts"

function print(args: Parsed, data: unknown, text: () => string) {
  console.log(
    args.switches.has("json") ? JSON.stringify(data, null, 2) : text(),
  )
}

const ADD = "link add SERVER --link-url URL --link-token-file FILE"

export async function links(args: Parsed): Promise<number> {
  const res = await connect(args).call("GET", "/v1/links")
  print(args, res.links, () =>
    res.links.length
      ? table(
          res.links.map((l: any) => [
            l.server,
            l.url,
            l.state,
            local(l.contact_at) || "—",
            String(l.waiting),
            local(l.retry_at) || "—",
            l.error ?? "",
          ]),
          [
            "SERVER",
            "URL",
            "STATE",
            "LAST CONTACT",
            "WAITING",
            "NEXT TRY",
            "ERROR",
          ],
        )
      : `no links: autocode ${ADD} adds one`,
  )
  return 0
}

export async function link(args: Parsed): Promise<number> {
  const [sub, server, ...more] = args.words
  const url = args.flags["link-url"]
  const file = args.flags["link-token-file"]
  if (sub === "remove" && server && !more.length) {
    const res = await connect(args).call(
      "DELETE",
      `/v1/links/${encodeURIComponent(server)}`,
    )
    print(
      args,
      res,
      () =>
        `removed the link to server ${server}` +
        (res.dropped
          ? `; ${res.dropped} waiting ` +
            `${res.dropped === 1 ? "message was" : "messages were"} dropped`
          : ""),
    )
    return 0
  }
  if (sub !== "add" || !server || more.length || !url || !file)
    throw new CliError(`usage: autocode ${ADD} | link remove SERVER`, 2)
  const c = connect(args)
  // the token both servers share: this file's, or a new one made in it
  const made = !existsSync(file)
  let token: string
  if (made) {
    /*
     * No new token for a server that is linked already: a path typed
     * wrong would give a working link another key. (To change a link's
     * URL the owner names its token file; for a new token the link is
     * removed first.)
     */
    const known = (await c.call("GET", "/v1/links"))?.links
    if (!Array.isArray(known))
      throw new CliError(
        "the server did not answer as an Autocode server does: is --url " +
          "its address?",
        1,
      )
    if (known.some((l: any) => l.server === server))
      throw new CliError(
        `server ${server} is linked already, and the file ${file} is not ` +
          "there. To change the link's URL, name its token file (this " +
          `server keeps a copy in its home: links/${server}.token). For ` +
          `a new token, remove the link first: autocode link remove ${server}`,
        1,
      )
    token = newLinkToken()
    try {
      writeFileSync(file, `${token}\n`, { mode: 0o600, flag: "wx" })
      chmodSync(file, 0o600)
    } catch (err) {
      throw new CliError(
        `cannot make the token file ${file}: ${(err as Error).message}`,
        1,
      )
    }
  } else {
    token = readTokenFile(file)
    if (!isLinkToken(token))
      throw new CliError(
        `the file ${file} holds no link token (acl_ and 43 characters)`,
        1,
      )
  }
  let res: any
  try {
    res = await c.call("POST", "/v1/links", { server, url, token })
  } catch (err) {
    if (!made) throw err
    /*
     * A file made for a link that the server refused is not left behind.
     * When the server was not reached, or its answer was lost on the way
     * (it may have taken the link), the file stays: the same command
     * again reads it.
     */
    const refused =
      err instanceof CliError || (err instanceof ApiError && err.status < 500)
    if (refused) {
      rmSync(file, { force: true })
      throw err
    }
    throw new CliError(
      `${(err as Error).message}\n` +
        `the new token file ${file} is kept: run the command again`,
      err instanceof Unreachable ? 3 : 1,
    )
  }
  const here = made
    ? (await c.call("GET", "/v1/info").catch(() => undefined))?.id
    : undefined
  print(args, res.link, () =>
    made
      ? `linked to server ${server} at ${res.link.url}\n` +
        `a new link token is in ${file} (mode 0600)\n` +
        `copy that file to ${server}'s machine, and there run:\n` +
        `  autocode link add ${here ?? "THIS-SERVER"} --link-url ` +
        "URL-OF-THIS-SERVER --link-token-file FILE"
      : `linked to server ${server} at ${res.link.url}, with the link ` +
        `token in ${file}`,
  )
  return 0
}
