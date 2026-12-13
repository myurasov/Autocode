/*
 * What `autocode fallback defaults` proposes (1.5.0; the owner,
 * 2026-12-12: "i want sensible defaults that autocode cli can configure on
 * request for the user from whats currently in oc config"): for each model
 * that an agent runs on and that has no row, the same model through
 * another provider; else the nearest model of the same line; else
 * nothing. Here the rule itself, without a server.
 */
import { describe, expect, test } from "bun:test"
import { modelKeys, propose } from "../../cli/src/fallback-defaults.ts"

const m = (id: string, name: string | null = null, status?: string) => ({
  id,
  name,
  ...(status ? { status } : {}),
})

describe("a model's line and version", () => {
  const key = (id: string, name: string | null = null) =>
    modelKeys({ id, name }).map((k) => `${k.line} ${k.version.join(".")}`)

  test("the ID's last part as words: its line, and its version's numbers", () => {
    expect(key("gateway/claude-opus-5-5")).toEqual(["opus 5.5"])
    expect(key("anthropic/claude-opus-5.5")).toEqual(["opus 5.5"])
    expect(key("openai/gpt-5.5-mini")).toEqual(["gpt-mini 5.5"])
    expect(key("google/gemini-3-pro")).toEqual(["gemini-pro 3"])
    expect(key("local/qwen3-coder")).toEqual(["qwen3-coder "])
  })

  test("what says nothing of the model is left out: brackets, a date, a context size, a cloud, a region, a maker", () => {
    expect(key("hub/aws/anthropic/bedrock-claude-opus-5-5")).toEqual([
      "opus 5.5",
    ])
    expect(key("claude-agent/claude-fable-5-2[1m]")).toEqual(["fable 5.2"])
    expect(key("x/claude-sonnet-5-5-20261101")).toEqual(["sonnet 5.5"])
    expect(key("x/us.anthropic.claude-haiku-5-5-latest")).toEqual(["haiku 5.5"])
    expect(key("x/gpt-5.5-1m")).toEqual(["gpt 5.5"])
  })

  test("a name in OpenCode's list is a second way to tell the model, where it says another thing", () => {
    expect(key("claude-agent/fable", "Fable 5.2")).toEqual([
      "fable ",
      "fable 5.2",
    ])
    // the same as the ID says: once
    expect(key("anthropic/claude-opus-5-5", "Claude Opus 5.5")).toEqual([
      "opus 5.5",
    ])
    // what a name says in round brackets is of the provider, not the model
    expect(key("pilot/anthropic/claude-opus-5.5", "Opus 5.5 (pilot)")).toEqual([
      "opus 5.5",
    ])
    expect(
      key("hub/aws/anthropic/bedrock-claude-opus-5-5", "x (aws/anthropic)"),
    ).toEqual(["opus 5.5", "x "])
  })
})

describe("the proposal", () => {
  test("the same model through another provider, on the machine of the model's agents", () => {
    expect(
      propose({
        inUse: { "gateway/claude-opus-5-5": ["m1"] },
        offered: {
          m1: [
            m("gateway/claude-opus-5-5"),
            m("anthropic/claude-opus-5-5"),
            m("anthropic/claude-opus-5-1"),
            m("openai/gpt-5.5"),
          ],
        },
        rows: {},
      }),
    ).toEqual([
      {
        model: "gateway/claude-opus-5-5",
        substitute: "anthropic/claude-opus-5-5",
        why: "same",
        same_provider: false,
      },
    ])
  })

  test("a model told by its name: claude-agent/fable is Fable 5.2", () => {
    expect(
      propose({
        inUse: { "claude-agent/fable": ["m1"] },
        offered: {
          m1: [
            m("claude-agent/fable", "Fable 5.2"),
            m("claude-agent/opus", "Opus 5.5"),
            m("anthropic/claude-fable-5-2", "Claude Fable 5.2"),
          ],
        },
        rows: {},
      }),
    ).toEqual([
      {
        model: "claude-agent/fable",
        substitute: "anthropic/claude-fable-5-2",
        why: "same",
        same_provider: false,
      },
    ])
  })

  test("else the nearest model of the same line: the nearest version, the newer of two equally near; never another line", () => {
    const offered = {
      m1: [
        m("gw/gpt-5.5"),
        m("gw/gpt-5.5-mini"),
        m("gw/gpt-5.2"),
        m("gw/gpt-5.4"),
        m("gw/gpt-5.6"),
        m("gw/gpt-4.1"),
      ],
    }
    expect(
      propose({ inUse: { "gw/gpt-5.5": ["m1"] }, offered, rows: {} }),
    ).toEqual([
      {
        model: "gw/gpt-5.5",
        substitute: "gw/gpt-5.6",
        why: "line",
        same_provider: true,
      },
    ])
    // 5.2 is nearer to 5.1 than 5.4 is
    expect(
      propose({ inUse: { "gw/gpt-5.1": ["m1"] }, offered, rows: {} }),
    ).toEqual([
      {
        model: "gw/gpt-5.1",
        substitute: "gw/gpt-5.2",
        why: "line",
        same_provider: true,
      },
    ])
    // the mini is a line of its own: no other mini, so nothing
    expect(
      propose({ inUse: { "gw/gpt-5.5-mini": ["m1"] }, offered, rows: {} }),
    ).toEqual([{ model: "gw/gpt-5.5-mini", substitute: null, why: "none" }])
  })

  test("a substitute must be offered on every machine where the model's agents run; a deprecated one is not taken", () => {
    const input = {
      inUse: { "gw/opus-5-5": ["m1", "m2"] },
      offered: {
        m1: [m("gw/opus-5-5"), m("a/opus-5-5"), m("b/opus-5-5")],
        m2: [m("gw/opus-5-5"), m("b/opus-5-5"), m("c/opus-5-5")],
      },
      rows: {},
    }
    expect(propose(input)).toEqual([
      {
        model: "gw/opus-5-5",
        substitute: "b/opus-5-5",
        why: "same",
        same_provider: false,
      },
    ])
    input.offered.m1[2] = m("b/opus-5-5", null, "deprecated")
    expect(propose(input)).toEqual([
      { model: "gw/opus-5-5", substitute: null, why: "none" },
    ])
  })

  test("a model whose machines did not answer gets no proposal, and says so", () => {
    expect(
      propose({
        inUse: { "gw/opus-5-5": ["m9"], "gw/gpt-5.5": ["m1", "m9"] },
        offered: { m1: [m("gw/gpt-5.5"), m("direct/gpt-5.5")] },
        rows: {},
      }),
    ).toEqual([
      // the machines that answered count for it
      {
        model: "gw/gpt-5.5",
        substitute: "direct/gpt-5.5",
        why: "same",
        same_provider: false,
      },
      { model: "gw/opus-5-5", substitute: null, why: "unasked" },
    ])
  })

  test("rows that exist are kept: their models get no proposal; no proposal closes a loop with them or with one before it", () => {
    const offered = {
      m1: [m("a/opus-5-5"), m("b/opus-5-5"), m("c/opus-5-5")],
    }
    // a has a row already; b would go to a, which goes to b: c is taken
    expect(
      propose({
        inUse: { "a/opus-5-5": ["m1"], "b/opus-5-5": ["m1"] },
        offered,
        rows: { "a/opus-5-5": "b/opus-5-5" },
      }),
    ).toEqual([
      {
        model: "b/opus-5-5",
        substitute: "c/opus-5-5",
        why: "same",
        same_provider: false,
      },
    ])
    // two models that would be each other's substitute: the second gets
    // the next one
    expect(
      propose({
        inUse: { "a/opus-5-5": ["m1"], "b/opus-5-5": ["m1"] },
        offered: { m1: [m("a/opus-5-5"), m("b/opus-5-5")] },
        rows: {},
      }),
    ).toEqual([
      {
        model: "a/opus-5-5",
        substitute: "b/opus-5-5",
        why: "same",
        same_provider: false,
      },
      { model: "b/opus-5-5", substitute: null, why: "none" },
    ])
  })

  test("among several of the same model, one that agents already run on comes first, then by ID", () => {
    const offered = {
      m1: [m("a/opus-5-5"), m("b/opus-5-5"), m("c/opus-5-5"), m("z/gpt-5")],
    }
    expect(
      propose({
        inUse: { "a/opus-5-5": ["m1"], "z/gpt-5": ["m1"] },
        offered,
        rows: {},
      })[0],
    ).toMatchObject({ model: "a/opus-5-5", substitute: "b/opus-5-5" })
    expect(
      propose({
        inUse: { "a/opus-5-5": ["m1"], "c/opus-5-5": ["m1"] },
        offered,
        rows: { "c/opus-5-5": "z/gpt-5" },
      }),
    ).toMatchObject([{ model: "a/opus-5-5", substitute: "c/opus-5-5" }])
  })

  /*
   * What a real machine's lists showed (2026-12-12): one gateway with the
   * same model by two routes, and other providers with it too. When the
   * gateway is down, both routes are: another provider comes first, even
   * before a route that agents run on.
   */
  test("another provider comes before another route of the same provider; the same provider is taken where no other has the model, and said", () => {
    const offered = {
      m1: [
        m("hub/aws/opus-5-5"),
        m("hub/azure/opus-5-5"),
        m("direct/opus-5-5"),
        m("hub/aws/sonnet-5-5"),
        m("hub/azure/sonnet-5-5"),
      ],
    }
    expect(
      propose({
        inUse: {
          "hub/aws/opus-5-5": ["m1"],
          "hub/azure/opus-5-5": ["m1"],
          "hub/aws/sonnet-5-5": ["m1"],
        },
        offered,
        rows: {},
      }),
    ).toEqual([
      {
        model: "hub/aws/opus-5-5",
        substitute: "direct/opus-5-5",
        why: "same",
        same_provider: false,
      },
      {
        model: "hub/aws/sonnet-5-5",
        substitute: "hub/azure/sonnet-5-5",
        why: "same",
        same_provider: true,
      },
      {
        model: "hub/azure/opus-5-5",
        substitute: "direct/opus-5-5",
        why: "same",
        same_provider: false,
      },
    ])
  })

  // claude-agent/fable is named "Fable": it stands for the newest one
  test("a model without a version stands for the newest of its line: the newest that is not deprecated is the nearest", () => {
    expect(
      propose({
        inUse: { "sub/fable": ["m1"] },
        offered: {
          m1: [
            m("sub/fable", "Fable"),
            m("sub/claude-fable-5"),
            m("sub/claude-fable-5-1"),
            m("sub/claude-fable-5-2[1m]", "Fable", "deprecated"),
            m("sub/opus", "Opus"),
          ],
        },
        rows: {},
      }),
    ).toEqual([
      {
        model: "sub/fable",
        substitute: "sub/claude-fable-5-1",
        why: "line",
        same_provider: true,
      },
    ])
  })
})
