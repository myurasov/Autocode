/*
 * What `autocode fallback defaults` proposes (1.5.0; the owner,
 * 2026-12-12: "i want sensible defaults that autocode cli can configure on
 * request for the user from whats currently in oc config"): for each model
 * that an agent runs on and that has no row, the same model through
 * another provider; else the nearest model of the same line; else
 * nothing. Here the rule itself, without a server.
 */
import { describe, expect, test } from "bun:test"
import { modelKey, propose } from "../../cli/src/fallback-defaults.ts"

const m = (id: string, name: string | null = null, status?: string) => ({
  id,
  name,
  ...(status ? { status } : {}),
})

// One model in use on one machine, and what that machine offers.
const one = (model: string, ...offered: ReturnType<typeof m>[]) =>
  propose({ inUse: { [model]: ["m1"] }, offered: { m1: offered }, rows: {} })

describe("a model's line and version", () => {
  const key = (id: string, name: string | null = null) => {
    const k = modelKey({ id, name })
    return `${k.line} ${k.version.join(".")}${k.date ? ` @${k.date}` : ""}`
  }

  test("the ID's last part as words: its line, and its version's numbers", () => {
    expect(key("gateway/claude-opus-5-5")).toBe("opus 5.5")
    expect(key("anthropic/claude-opus-5.5")).toBe("opus 5.5")
    expect(key("openai/gpt-5.5-mini")).toBe("gpt-mini 5.5")
    expect(key("google/gemini-3-pro")).toBe("gemini-pro 3")
    expect(key("local/qwen3-coder")).toBe("qwen3-coder ")
  })

  test("what says nothing of the model is left out: a cloud, a region, a maker; a date is kept apart from the version", () => {
    expect(key("hub/aws/anthropic/bedrock-claude-opus-5-5")).toBe("opus 5.5")
    expect(key("x/us.anthropic.claude-haiku-5-5-latest")).toBe("haiku 5.5")
    expect(key("x/claude-sonnet-5-5-20261101")).toBe("sonnet 5.5 @20261101")
  })

  /*
   * The review before 1.5.0: a variant is another model. What stands in
   * brackets, a context size and a model's size are words of its line.
   */
  test("a variant is a line of its own: a context size, a size, a word in brackets", () => {
    expect(key("claude-agent/claude-fable-5-2[1m]")).toBe("fable-1m 5.2")
    expect(key("x/gpt-5.5-1m")).toBe("gpt-1m 5.5")
    expect(key("ollama/smollm2:360m")).toBe("smollm2-360m ")
    expect(key("x/llama-3.3-70b")).toBe("llama-70b 3.3")
    expect(key("or/anthropic/claude-3.7-sonnet:thinking")).toBe(
      "sonnet-thinking 3.7",
    )
  })

  test("a name in OpenCode's list gives the version where the ID has none, and nothing else", () => {
    expect(key("claude-agent/fable", "Fable 5.2")).toBe("fable 5.2")
    expect(key("claude-agent/fable", "Fable")).toBe("fable ")
    // what a name says in brackets is not the model's version
    expect(key("claude-agent/opus", "Opus 5.5 (1M context)")).toBe("opus 5.5")
    // the ID has a version: the name is not asked, whatever it says
    expect(key("xai/grok-4-fast-non-reasoning", "Grok 4 Fast (x)")).toBe(
      "grok-fast-non-reasoning 4",
    )
    expect(key("hub/opus-5-5", "Opus 4.1")).toBe("opus 5.5")
  })
})

describe("the proposal", () => {
  test("the same model through another provider, on the machine of the model's agents", () => {
    expect(
      one(
        "gateway/claude-opus-5-5",
        m("gateway/claude-opus-5-5"),
        m("anthropic/claude-opus-5-5"),
        m("anthropic/claude-opus-5-1"),
        m("openai/gpt-5.5"),
      ),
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
      one(
        "claude-agent/fable",
        m("claude-agent/fable", "Fable 5.2"),
        m("claude-agent/opus", "Opus 5.5"),
        m("anthropic/claude-fable-5-2", "Claude Fable 5.2"),
      ),
    ).toEqual([
      {
        model: "claude-agent/fable",
        substitute: "anthropic/claude-fable-5-2",
        why: "same",
        same_provider: false,
      },
    ])
  })

  /*
   * The review before 1.5.0: with a name's brackets left out, "Grok 4 Fast
   * (Non-Reasoning)" read as Grok 4 Fast, and --yes would have written the
   * row. A model whose own ID names another line is never the same model.
   */
  test("a variant is never the same model, whatever its name says", () => {
    const none = (model: string) => [
      { model, substitute: null, why: "none" as const },
    ]
    expect(
      one(
        "xai/grok-4-fast",
        m("xai/grok-4-fast", "Grok 4 Fast"),
        m("xai/grok-4-fast-non-reasoning", "Grok 4 Fast (Non-Reasoning)"),
      ),
    ).toEqual(none("xai/grok-4-fast"))
    expect(
      one(
        "anthropic/claude-3-7-sonnet",
        m("or/anthropic/claude-3.7-sonnet:thinking", "Claude 3.7 (thinking)"),
      ),
    ).toEqual(none("anthropic/claude-3-7-sonnet"))
    expect(
      one("openai/gpt-6.2-sol", m("cursor/gpt-6.2-sol-fast", "GPT-6.2 Sol")),
    ).toEqual(none("openai/gpt-6.2-sol"))
    // sizes, and a larger context window
    expect(one("ollama/smollm2:360m", m("lm/smollm2-135m"))).toEqual(
      none("ollama/smollm2:360m"),
    )
    expect(one("x/llama-3.3-70b", m("y/llama-3.3-8b"))).toEqual(
      none("x/llama-3.3-70b"),
    )
    expect(one("sub/claude-fable-5-2[1m]", m("sub/claude-fable-5-2"))).toEqual(
      none("sub/claude-fable-5-2[1m]"),
    )
    expect(one("x/gpt-4o", m("y/gpt-4"))).toEqual(none("x/gpt-4o"))
  })

  test("a dated snapshot: the same model as an ID without a date; another date is another version of its line", () => {
    expect(
      one("a/claude-sonnet-5-5-20261101", m("b/claude-sonnet-5-5")),
    ).toMatchObject([{ substitute: "b/claude-sonnet-5-5", why: "same" }])
    expect(
      one(
        "a/claude-sonnet-5-5-20261101",
        m("b/claude-sonnet-5-5-20260620"),
        m("b/claude-sonnet-5-5-20261101"),
      ),
    ).toMatchObject([
      { substitute: "b/claude-sonnet-5-5-20261101", why: "same" },
    ])
    expect(
      one("a/claude-sonnet-5-5-20261101", m("b/claude-sonnet-5-5-20260620")),
    ).toMatchObject([
      { substitute: "b/claude-sonnet-5-5-20260620", why: "line" },
    ])
  })

  test("else the nearest model of the same line: the nearest version, the newer of two equally near; never another line", () => {
    const offered = [
      m("gw/gpt-5.5"),
      m("gw/gpt-5.5-mini"),
      m("gw/gpt-5.2"),
      m("gw/gpt-5.4"),
      m("gw/gpt-5.6"),
      m("gw/gpt-4.1"),
    ]
    expect(one("gw/gpt-5.5", ...offered)).toEqual([
      {
        model: "gw/gpt-5.5",
        substitute: "gw/gpt-5.6",
        why: "line",
        same_provider: true,
      },
    ])
    // 5.2 is nearer to 5.1 than 5.4 is
    expect(one("gw/gpt-5.1", ...offered)).toMatchObject([
      { substitute: "gw/gpt-5.2", why: "line" },
    ])
    // the mini is a line of its own: no other mini, so nothing
    expect(one("gw/gpt-5.5-mini", ...offered)).toEqual([
      { model: "gw/gpt-5.5-mini", substitute: null, why: "none" },
    ])
  })

  test("a substitute must be offered on every machine where the model's agents run, and deprecated on none of them", () => {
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
    // deprecated on the second machine alone (the review before 1.5.0:
    // the first machine's list was the only one asked)
    input.offered.m2[1] = m("b/opus-5-5", null, "deprecated")
    expect(propose(input)).toEqual([
      // a and c are each on one machine only
      { model: "gw/opus-5-5", substitute: null, why: "partial" },
    ])
  })

  /*
   * The review before 1.5.0: "offers no other provider of it" was said
   * also where one is offered and cannot be taken.
   */
  test("why nothing is proposed: nothing of its line is offered; what is offered is deprecated; its machines did not answer", () => {
    expect(one("gw/opus-5-5", m("gw/opus-5-5"), m("x/gpt-5"))).toEqual([
      { model: "gw/opus-5-5", substitute: null, why: "none" },
    ])
    expect(one("gw/opus-5-5", m("a/opus-5-5", null, "deprecated"))).toEqual([
      { model: "gw/opus-5-5", substitute: null, why: "deprecated" },
    ])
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

  /*
   * 1.6.0 (the owner, 2026-12-19: "implement 2,3,6", of "warn when a
   * row's substitute is on a provider where Autocode's tools are absent,
   * as on Cursor"): such a model is never proposed.
   */
  test("what is offered on a provider without Autocode's tools is no candidate: with nothing else it says why; with another provider's, that one is taken", () => {
    expect(one("openai/gpt-9", m("openai/gpt-9"), m("cursor/gpt-9"))).toEqual([
      { model: "openai/gpt-9", substitute: null, why: "toolless" },
    ])
    expect(
      one("openai/gpt-9", m("openai/gpt-9"), m("cursor/gpt-9"), m("gw/gpt-9")),
    ).toMatchObject([
      { model: "openai/gpt-9", substitute: "gw/gpt-9", why: "same" },
    ])
    // a nearer version there does not win over a farther one elsewhere
    expect(one("openai/gpt-9", m("cursor/gpt-9"), m("gw/gpt-8"))).toMatchObject(
      [{ substitute: "gw/gpt-8", why: "line" }],
    )
  })

  // 1.8.4: two OpenCode plugins register the provider cursor, and one of
  // them passes Autocode's tools: it goes by the machine
  test("Cursor is a candidate where its models have the tools: on every machine of the model's agents", () => {
    const on = (without: Record<string, string[]>, machines = ["m1", "m2"]) =>
      propose({
        inUse: { "openai/gpt-9": machines },
        offered: { m1: [m("cursor/gpt-9")], m2: [m("cursor/gpt-9")] },
        without,
        rows: {},
      })[0]
    const taken = { substitute: "cursor/gpt-9", why: "same" }
    const none = { substitute: null, why: "toolless" }
    expect(on({ m1: [], m2: [] })).toMatchObject(taken)
    expect(on({ m1: [], m2: ["cursor"] })).toMatchObject(none)
    expect(on({ m1: [], m2: ["cursor"] }, ["m1"])).toMatchObject(taken)
    // a machine whose server says nothing of it (older than 1.8.4)
    expect(on({ m1: [] })).toMatchObject(none)
    expect(on({})).toMatchObject(none)
  })

  /*
   * 1.6.12 (the owner, 2026-12-25: "yes", to "Let two models cover each
   * other, so that both rows can stay"): through 1.6.11 the second one
   * got none.
   */
  test("two models of one line on two providers get each other; one that closes no ring comes first only among equals", () => {
    const pair = {
      inUse: { "a/opus-5-5": ["m1"], "b/opus-5-5": ["m1"] },
      offered: { m1: [m("a/opus-5-5"), m("b/opus-5-5")] },
      rows: {},
    }
    const row = (model: string, substitute: string) => ({
      model,
      substitute,
      why: "same" as const,
      same_provider: false,
    })
    expect(propose(pair)).toEqual([
      row("a/opus-5-5", "b/opus-5-5"),
      row("b/opus-5-5", "a/opus-5-5"),
    ])
    // the same model again comes before an older one that closes no ring
    pair.offered.m1.push(m("c/opus-5-4"))
    expect(propose(pair)[1]).toEqual(row("b/opus-5-5", "a/opus-5-5"))
    // three alike, all in use: a ring of all three, not a pair and one
    expect(
      propose({
        inUse: {
          "a/opus-5-5": ["m1"],
          "b/opus-5-5": ["m1"],
          "c/opus-5-5": ["m1"],
        },
        offered: {
          m1: [m("a/opus-5-5"), m("b/opus-5-5"), m("c/opus-5-5")],
        },
        rows: {},
      }),
    ).toEqual([
      row("a/opus-5-5", "b/opus-5-5"),
      row("b/opus-5-5", "c/opus-5-5"),
      row("c/opus-5-5", "a/opus-5-5"),
    ])
  })

  test("rows that exist are kept: their models get no proposal; among equals none closes a ring with them", () => {
    // a has a row already; b would go to a, which goes to b: c is taken
    expect(
      propose({
        inUse: { "a/opus-5-5": ["m1"], "b/opus-5-5": ["m1"] },
        offered: {
          m1: [m("a/opus-5-5"), m("b/opus-5-5"), m("c/opus-5-5")],
        },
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
   * before a route that agents run on. The review before 1.5.0: that held
   * among the same model only; an older model of another provider now
   * comes before the same model by another route of the same provider.
   */
  test("another provider comes first: before another route of the same provider, and before a nearer version of the same provider", () => {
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
      // no other provider has it: the same provider's other route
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
    expect(
      one("hub/aws/opus-5-5", m("hub/azure/opus-5-5"), m("direct/opus-5-4")),
    ).toEqual([
      {
        model: "hub/aws/opus-5-5",
        substitute: "direct/opus-5-4",
        why: "line",
        same_provider: false,
      },
    ])
    expect(
      one("direct/opus-5-5", m("direct/opus-5-4"), m("far/a/opus-5.1")),
    ).toMatchObject([{ substitute: "far/a/opus-5.1", same_provider: false }])
  })

  // claude-agent/fable is named "Fable": it stands for the newest one
  test("a model without a version stands for the newest of its line, in use and as a candidate", () => {
    expect(
      one(
        "sub/fable",
        m("sub/fable", "Fable"),
        m("sub/claude-fable-5"),
        m("sub/claude-fable-5-1"),
        m("sub/claude-fable-5-2[1m]", "Fable", "deprecated"),
        m("sub/opus", "Opus"),
      ),
    ).toEqual([
      {
        model: "sub/fable",
        substitute: "sub/claude-fable-5-1",
        why: "line",
        same_provider: true,
      },
    ])
    // as a candidate (the review before 1.5.0: it counted as version 0
    // and lost to every older model)
    expect(
      one(
        "direct/claude-fable-5-2",
        m("direct/claude-fable-5-1"),
        m("sub/fable", "Fable"),
        m("sub/claude-fable-5"),
      ),
    ).toEqual([
      {
        model: "direct/claude-fable-5-2",
        substitute: "sub/fable",
        why: "line",
        same_provider: false,
      },
    ])
    // two names without a version, of one line: the same one
    expect(one("sub/fable", m("other/fable"))).toMatchObject([
      { substitute: "other/fable", why: "same" },
    ])
  })
})
