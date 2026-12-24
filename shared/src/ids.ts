/*
 * The ID rules: checks that an ID is valid, and lists the reserved IDs that no
 * agent may register.
 */

import { AutocodeError } from "./errors.ts"

/*
 * IDs of agents, locks, wakes and jobs: 1 to 255 characters from letters,
 * digits, -, _, . and :, not only dots (URLs drop "." and ".." from paths, so
 * such an ID could never be addressed); case-sensitive.
 */
const ID = /^[A-Za-z0-9._:-]{1,255}$/
const DOTS = /^\.+$/

export const RESERVED_IDS = ["owner", "autocode"] as const

export function isValidId(id: string): boolean {
  return typeof id === "string" && ID.test(id) && !DOTS.test(id)
}

export function checkId(id: unknown, what = "ID"): string {
  if (typeof id !== "string" || !isValidId(id))
    throw new AutocodeError(
      "bad_id",
      `${what} must be 1 to 255 characters ` +
        "from letters, digits, -, _, . and :, and not only dots " +
        `(got ${JSON.stringify(id)})`,
    )
  return id
}

/*
 * Whether a prompt's ID is one of Autocode's own (1.6.7): the server makes
 * them as "msg_" and 24 hex digits (delivery.ts, promptId); OpenCode's are
 * longer, with letters of every kind. Looked at on 34,000 prompts of two
 * servers: each of that form was Autocode's, a job run's first prompt too,
 * and no other prompt had it. So a session's messages say whether somebody
 * typed there.
 */
export const isAutocodePrompt = (id: unknown): boolean =>
  typeof id === "string" && /^msg_[0-9a-f]{24}$/.test(id)

/*
 * IDs that start with job: name a job's row of costs (the owner, 2026-11-09:
 * one row per job for the runs no agent started); no agent takes one.
 */
export const RESERVED_PREFIX = "job:"

export function isReservedId(id: string): boolean {
  return (
    (RESERVED_IDS as readonly string[]).includes(id) ||
    id.startsWith(RESERVED_PREFIX)
  )
}
