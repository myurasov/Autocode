/*
 * A link between two servers (1.2.0): the address of another server's
 * agent, and the form of the token the two servers share.
 */

import { AutocodeError } from "./errors.ts"
import { isReservedId, isValidId, RESERVED_PREFIX } from "./ids.ts"

// An agent of another server: the server's ID and the agent's.
export interface Address {
  server: string
  agent: string
}

// SERVER/AGENT, as an agent writes it.
export function addressOf(server: string, agent: string): string {
  return `${server}/${agent}`
}

/*
 * SERVER/AGENT as its parts; nothing for a text without a slash (a local
 * ID, a pattern, owner). No ID may hold a slash, so the one slash splits
 * it. Refused: a malformed one, a pattern after the slash (patterns do not
 * cross servers), and a reserved name on either side (an agent writes to
 * its own server's owner).
 */
export function parseAddress(item: string): Address | undefined {
  const text = item.trim()
  if (!text.includes("/")) return undefined
  const [server = "", agent = "", ...more] = text.split("/")
  const bad = (message: string, code = "bad_address") =>
    new AutocodeError(code, message)
  if (!more.length && isValidId(server) && agent.includes("*"))
    throw bad(
      "a pattern cannot name another server's agents " +
        `(got ${JSON.stringify(item)})`,
      "bad_pattern",
    )
  if (more.length || !isValidId(server) || !isValidId(agent))
    throw bad(
      "an agent of another server is SERVER/AGENT, each an ID of letters, " +
        `digits, -, _, . and : (got ${JSON.stringify(item)})`,
    )
  if (isReservedId(server))
    throw bad(`no server is called ${server}: ${text} is no address`)
  if (agent.startsWith(RESERVED_PREFIX))
    throw bad(`a job's runs are no agent: ${text} is no address`)
  if (isReservedId(agent))
    throw bad(
      `an agent writes to its own server's owner: ${text} is no address`,
    )
  return { server, agent }
}

// The token of a link: one secret, the same on both servers.
export const LINK_TOKEN_PREFIX = "acl_"
const LINK_TOKEN = /^acl_[A-Za-z0-9_-]{43}$/

export function isLinkToken(token: unknown): token is string {
  return typeof token === "string" && LINK_TOKEN.test(token)
}

export function newLinkToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return (
    LINK_TOKEN_PREFIX +
    btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")
  )
}
