/*
 * What a suite's runner container is told by its Compose file.
 */

export const nodes = (process.env.NODES ?? "").split(",").filter(Boolean)
export const autocodeUrl = process.env.AUTOCODE_URL ?? "http://server:4848"
// A second server, in a topology with two (the links suite).
export const autocodeUrlB = process.env.AUTOCODE_URL_B ?? ""
export const fakeModelUrl =
  process.env.FAKE_MODEL_URL ?? "http://fake-model:9000"
export const probeUrl = process.env.PROBE_URL ?? ""
export const opencodePassword = process.env.OPENCODE_PASSWORD ?? ""
export const adminToken = process.env.AUTOCODE_ADMIN_TOKEN ?? ""
export const consumerToken = process.env.AUTOCODE_CONSUMER_TOKEN ?? ""

// The OpenCode the machines run: ci/run.sh tells the suites (its
// OPENCODE_VERSION; 2.4.5 unless told otherwise, 2.3.0 is the minimum).
export const opencodeVersion = process.env.OPENCODE_VERSION ?? ""
// OpenCode 2.3 words some things in its own way.
export const opencode23 = opencodeVersion.startsWith("2.3.")
// How OpenCode's prompt after a background Subagent's end starts: 2.3.0
// writes <subagent sessionID="..." state="...">, later ones (seen on 2.4.5)
// <background-result kind="subagent" sessionID="..." state="...">. For a
// fake model's `match`, which looks in the request's JSON: there a quote
// is written \".
export const SUBAGENT_RESULT = opencode23
  ? "<subagent sessionID"
  : '<background-result kind=\\"subagent\\" sessionID'

export function opencodeUrl(node: string): string {
  return `http://${node}:4096`
}
