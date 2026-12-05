/*
 * Setup for the spike checks: the OpenCode the run names (ci/run.sh's
 * OPENCODE_VERSION) runs and loads the spike probe plugin with the workspace
 * folder.
 */
import { expect, test } from "bun:test"
import { nodes, opencodeVersion, probeUrl } from "../helpers/env.ts"
import { OpenCode } from "../helpers/opencode.ts"
import { fetchJson, until } from "../helpers/wait.ts"

test("the run's OpenCode runs and loads the spike probe plugin with the workspace folder", async () => {
  const oc = new OpenCode(nodes[0]!)
  const info = await oc.info()
  // the suite is told its version: a run never tests another one unseen
  expect(opencodeVersion).toMatch(/^\d+\.\d+\.\d+$/)
  expect(info.version).toBe(opencodeVersion)
  await oc.loadLocation()
  const instances = await until(
    async () => {
      const list = await fetchJson(`${probeUrl}/info`, { timeoutMs: 2000 })
      return list.length > 0 ? list : undefined
    },
    { what: "the probe plugin to start" },
  )
  expect(instances[0].info.app.version).toBe(opencodeVersion)
  expect(instances[0].dir).toBe("/home/dev/work")
})
