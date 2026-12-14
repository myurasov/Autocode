/*
 * A session whose effort is no longer offered (1.4.0-alpha1; the owner,
 * 2026-12-05: "i want to impolement an automatic recovery for such
 * failures", after sessions on claude-agent/fable with the effort xhigh
 * began to fail with "Variant unavailable for claude-agent/fable: xhigh").
 * OpenCode's list of a provider's models changed: the model lost its
 * efforts. A turn then fails before it reaches the model, and every retry
 * fails the same way. The plugin looks at what the session's model offers
 * now and says what the session is to run with: the same model with the
 * nearest effort it still has, or with none. A model that is gone is not
 * replaced. Here: the choice, against OpenCode's list as plain data.
 *
 * And the owner's change of an agent's model and effort (1.4.0; the owner,
 * 2026-12-05: "make it possible to changer model/effort of the agent from
 * web ui, cli and plugin with admin token"). The plugin sets what the owner
 * asked for, after a look at the same list: a model the folder does not
 * have, or an effort the model does not offer, would only fail the agent's
 * next turn, so it is refused with words that say what is offered. Here:
 * what is set, or why not, and what OpenCode says of the session after.
 */
import { describe, expect, test } from "bun:test"
import {
  modelRef,
  nearestEffort,
  recovery,
  restoring,
  sessionModel,
  setting,
} from "../../plugin/src/models.ts"

// OpenCode's list of models (the fields the plugin reads).
const model = (id: string, variants: unknown[] = [], providerID = "ca") => ({
  id,
  providerID,
  name: id,
  variants,
})
const ids = (...names: string[]) => names.map((id) => ({ id }))

describe("the nearest effort a model still has", () => {
  test("the highest one that is not above what the session had", () => {
    expect(nearestEffort("xhigh", ["low", "medium", "high"])).toBe("high")
    expect(nearestEffort("xhigh", ["high", "low", "max"])).toBe("high")
    expect(nearestEffort("medium", ["low", "high", "max"])).toBe("low")
    expect(nearestEffort("max", ["minimal", "xhigh"])).toBe("xhigh")
  })

  test("with none below, the lowest one above", () => {
    expect(nearestEffort("low", ["high", "max"])).toBe("high")
    expect(nearestEffort("xhigh", ["max"])).toBe("max")
  })

  test("the same one when it is still there", () => {
    expect(nearestEffort("xhigh", ["low", "xhigh"])).toBe("xhigh")
  })

  test("none when the model has none, or only names that are no level", () => {
    expect(nearestEffort("xhigh", [])).toBeUndefined()
    expect(nearestEffort("xhigh", ["turbo", "fast"])).toBeUndefined()
    // names that are no level are passed over
    expect(nearestEffort("high", ["turbo", "low"])).toBe("low")
  })

  test("an effort that is no level is not guessed at: none", () => {
    expect(nearestEffort("turbo", ["low", "high"])).toBeUndefined()
    expect(nearestEffort("", ["low", "high"])).toBeUndefined()
  })
})

describe("what a session whose turn could not start is to run with", () => {
  const had = { providerID: "ca", id: "fable", variant: "xhigh" }

  test("its model lost every effort: the model alone", () => {
    expect(
      recovery(had, [model("fable"), model("other", ids("high"))]),
    ).toEqual({
      changed: true,
      model: { providerID: "ca", id: "fable" },
      effort: null,
      was: "xhigh",
    })
  })

  test("its model lost that effort: the nearest it still has", () => {
    expect(
      recovery(had, [model("fable", ids("low", "medium", "high"))]),
    ).toEqual({
      changed: true,
      model: { providerID: "ca", id: "fable", variant: "high" },
      effort: "high",
      was: "xhigh",
    })
    // OpenCode may list a variant as its name alone
    expect(recovery(had, [model("fable", ["low", "max"])])).toMatchObject({
      changed: true,
      effort: "low",
    })
  })

  test("the effort is still offered: nothing to change (it failed for another reason)", () => {
    expect(recovery(had, [model("fable", ids("high", "xhigh"))])).toEqual({
      changed: false,
      why: "the model still offers the effort xhigh",
    })
  })

  test("a session without an effort: nothing to change", () => {
    expect(
      recovery({ providerID: "ca", id: "fable" }, [model("fable")]),
    ).toEqual({ changed: false, why: "the session has no effort set" })
    // OpenCode's word for a session's model set without an effort (seen
    // on 2.3.0: a model set with no variant reads back as "default")
    expect(
      recovery({ providerID: "ca", id: "fable", variant: "default" }, [
        model("fable", ids("high")),
      ]),
    ).toEqual({ changed: false, why: "the session has no effort set" })
    expect(recovery(undefined, [model("fable")])).toEqual({
      changed: false,
      why: "the session has no model of its own",
    })
  })

  test("the model is gone from the list: it is not replaced", () => {
    expect(recovery(had, [model("other", ids("xhigh"))])).toEqual({
      changed: false,
      gone: true,
      why: "OpenCode no longer lists the model ca/fable",
    })
    // another provider's model of the same name is not it
    expect(
      recovery(had, [model("fable", ids("xhigh"), "elsewhere")]),
    ).toMatchObject({ changed: false, gone: true })
  })

  test("a list that could not be read, or is empty: nothing is known, nothing is changed", () => {
    for (const list of [undefined, null, [], "x"])
      expect(recovery(had, list)).toEqual({
        changed: false,
        why: "OpenCode's list of models could not be read",
      })
  })
})

describe("a model as provider/model", () => {
  test("both ways", () => {
    expect(modelRef("claude-agent/claude-fable-5-2[1m]")).toEqual({
      providerID: "claude-agent",
      id: "claude-fable-5-2[1m]",
    })
    // a model's own ID may have slashes: the provider is the first part
    expect(modelRef("hub/aws/anthropic/opus")).toEqual({
      providerID: "hub",
      id: "aws/anthropic/opus",
    })
    for (const bad of ["", "fable", "/fable", "ca/", undefined, 7])
      expect(modelRef(bad)).toBeUndefined()
  })
})

describe("what the owner's change sets, or why it is refused", () => {
  const list = [
    model("fable", ids("low", "high")),
    model("plain"),
    model("aws/anthropic/opus", ["medium", "max"], "hub"),
  ]
  // the session's own model, as OpenCode says it
  const SESSION = { providerID: "ca", id: "fable", variant: "low" }

  test("a listed model with an effort it offers: both are set", () => {
    expect(setting("ca/fable", "high", list)).toEqual({
      set: true,
      model: { providerID: "ca", id: "fable", variant: "high" },
      effort: "high",
    })
    // a model's own ID may have slashes; a variant listed as its name
    expect(setting("hub/aws/anthropic/opus", "max", list)).toEqual({
      set: true,
      model: { providerID: "hub", id: "aws/anthropic/opus", variant: "max" },
      effort: "max",
    })
  })

  test('no effort ("", null, none given, or OpenCode\'s "default"): the model alone', () => {
    for (const none of ["", null, undefined, "default"])
      expect(setting("ca/fable", none, list)).toEqual({
        set: true,
        model: { providerID: "ca", id: "fable" },
        effort: null,
      })
    // a model that offers no effort takes none
    expect(setting("ca/plain", "", list)).toMatchObject({ set: true })
  })

  test("a model the folder does not list is refused, with its name", () => {
    expect(setting("ca/gone", "high", list)).toEqual({
      set: false,
      why: "OpenCode does not list the model ca/gone in this folder",
    })
    // another provider's model of the same name is not it
    expect(setting("hub/fable", null, list)).toEqual({
      set: false,
      why: "OpenCode does not list the model hub/fable in this folder",
    })
  })

  test("an effort the model does not offer is refused, with what it offers", () => {
    expect(setting("ca/fable", "xhigh", list)).toEqual({
      set: false,
      why:
        "the model ca/fable does not offer the effort xhigh; it offers: " +
        "low, high",
    })
    expect(setting("ca/plain", "high", list)).toEqual({
      set: false,
      why: "the model ca/plain does not offer the effort high; it offers none",
    })
  })

  test("a list that could not be read, or is empty: what was asked is set", () => {
    for (const unread of [undefined, null, [], "x"]) {
      expect(setting("ca/gone", "xhigh", unread)).toEqual({
        set: true,
        model: { providerID: "ca", id: "gone", variant: "xhigh" },
        effort: "xhigh",
      })
      expect(setting("ca/gone", "", unread)).toEqual({
        set: true,
        model: { providerID: "ca", id: "gone" },
        effort: null,
      })
    }
  })

  test("what is no model, or no effort's name, is refused before any look", () => {
    for (const bad of ["fable", "/fable", "ca/", 7, {}])
      expect(setting(bad, "high", list, SESSION)).toEqual({
        set: false,
        why: "a model is written provider/model",
      })
    for (const bad of [7, true, ["high"], {}])
      expect(setting("ca/fable", bad, list)).toEqual({
        set: false,
        why: "an effort is a name, such as high",
      })
  })

  /*
   * An effort alone (the review of 1.4.0). The server sent the model it
   * last saw for the agent with it. After the owner had switched the
   * session to another model in OpenCode, and before a step ran on that
   * one, an effort alone so set the session back to the old model. Now an
   * effort alone comes without a model, and the model is the session's
   * own, as OpenCode has it at that moment.
   */
  test("no model asked for: the session's own, as OpenCode has it now, with the effort asked for", () => {
    for (const none of [undefined, null, ""])
      expect(setting(none, "high", list, SESSION)).toEqual({
        set: true,
        model: { providerID: "ca", id: "fable", variant: "high" },
        effort: "high",
      })
    // no effort: the session's model alone, not with the effort it had
    expect(setting(undefined, "", list, SESSION)).toEqual({
      set: true,
      model: { providerID: "ca", id: "fable" },
      effort: null,
    })
    // a model's own ID may have slashes
    expect(
      setting(undefined, "max", list, {
        providerID: "hub",
        id: "aws/anthropic/opus",
      }),
    ).toEqual({
      set: true,
      model: { providerID: "hub", id: "aws/anthropic/opus", variant: "max" },
      effort: "max",
    })
    // a model asked for is the one set, whatever the session has
    expect(setting("ca/plain", null, list, SESSION)).toEqual({
      set: true,
      model: { providerID: "ca", id: "plain" },
      effort: null,
    })
  })

  test("the session's own model is looked up like one asked for: an effort it does not offer is refused", () => {
    expect(setting(undefined, "xhigh", list, SESSION)).toEqual({
      set: false,
      why:
        "the model ca/fable does not offer the effort xhigh; it offers: " +
        "low, high",
    })
    expect(
      setting(undefined, "high", list, { providerID: "ca", id: "gone" }),
    ).toEqual({
      set: false,
      why: "OpenCode does not list the model ca/gone in this folder",
    })
    // with no list to look at, what was asked is set
    expect(setting(undefined, "xhigh", undefined, SESSION)).toEqual({
      set: true,
      model: { providerID: "ca", id: "fable", variant: "xhigh" },
      effort: "xhigh",
    })
  })

  // 1.5.0, the model fallback: Autocode sets a model's substitute with
  // the agent's effort moved along the ladder; what the substitute does
  // not offer is not refused
  test("nearest: an effort the model does not offer becomes the nearest it offers, or none; a model the folder does not list is still refused", () => {
    // ca/fable offers low and high
    expect(setting("ca/fable", "xhigh", list, SESSION, true)).toEqual({
      set: true,
      model: { providerID: "ca", id: "fable", variant: "high" },
      effort: "high",
    })
    expect(setting("ca/fable", "minimal", list, SESSION, true)).toEqual({
      set: true,
      model: { providerID: "ca", id: "fable", variant: "low" },
      effort: "low",
    })
    // an effort it offers is set as asked
    expect(setting("ca/fable", "low", list, SESSION, true)).toEqual({
      set: true,
      model: { providerID: "ca", id: "fable", variant: "low" },
      effort: "low",
    })
    // a name that is no level: none, the model's default
    expect(setting("ca/fable", "turbo", list, SESSION, true)).toEqual({
      set: true,
      model: { providerID: "ca", id: "fable" },
      effort: null,
    })
    expect(setting("ca/gone", "high", list, SESSION, true)).toEqual({
      set: false,
      why: "OpenCode does not list the model ca/gone in this folder",
    })
  })

  test("no model asked for and the session has none of its own: refused as unknown, with what to do", () => {
    for (const had of [
      undefined,
      null,
      {},
      { providerID: "ca" },
      { providerID: "", id: "" },
      "ca/fable",
    ])
      for (const none of [undefined, null, ""])
        expect(setting(none, "high", list, had)).toEqual({
          set: false,
          unknown: true,
          why:
            "the agent's session has no model of its own yet: give the " +
            "model too",
        })
  })
})

describe("a session's model and effort as OpenCode says them", () => {
  test("the model as provider/model, the effort its variant", () => {
    expect(
      sessionModel({
        model: { providerID: "ca", id: "fable", variant: "high" },
      }),
    ).toEqual({ model: "ca/fable", effort: "high" })
    expect(
      sessionModel({ model: { providerID: "hub", id: "aws/anthropic/opus" } }),
    ).toEqual({ model: "hub/aws/anthropic/opus", effort: null })
    expect(
      sessionModel({ model: { providerID: "ca", id: "fable", variant: "" } }),
    ).toEqual({ model: "ca/fable", effort: null })
  })

  test('a model set without an effort reads back as "default" on 2.3.0: said as OpenCode says it', () => {
    // the session's next step says the same, so the two never differ
    expect(
      sessionModel({
        model: { providerID: "ca", id: "fable", variant: "default" },
      }),
    ).toEqual({ model: "ca/fable", effort: "default" })
  })

  test("a session that could not be read, or has no model of its own: nothing", () => {
    for (const none of [undefined, null, {}, { model: {} }, { model: "x" }])
      expect(sessionModel(none)).toBeUndefined()
    expect(sessionModel({ model: { providerID: "ca" } })).toBeUndefined()
  })
})

/*
 * The effort's way back (1.5.2; the owner, 2026-12-13: an alert that an
 * agent's effort "is no longer offered", read hours after the model
 * offered it again; "yes" to setting it back). The server asks for the
 * effort an agent lost to be set again. The plugin does so only when the
 * session is still as the look left it and the model offers the effort
 * now: here that choice, against OpenCode's list as plain data.
 */
describe("an effort that is set back", () => {
  const LIST = [
    model("fable", ids("low", "high", "max")),
    model("opus", ids("low")),
  ]
  const had = (variant?: string, id = "fable") => ({
    providerID: "ca",
    id,
    ...(variant === undefined ? {} : { variant }),
  })

  test("the session still runs the model with the effort the look left, and the model offers the effort again: set", () => {
    const set = {
      set: true as const,
      model: { providerID: "ca", id: "fable", variant: "max" },
      effort: "max",
    }
    // the look left the model's default: no variant, "", or OpenCode's word
    for (const variant of [undefined, "", "default"])
      for (const from of [null, undefined, "", "default"])
        expect(restoring(had(variant), "ca/fable", "max", from, LIST)).toEqual(
          set,
        )
    // or a lower effort
    expect(restoring(had("high"), "ca/fable", "max", "high", LIST)).toEqual(set)
  })

  test("the session runs another model, or another effort than the look left: not set, as the owner's choice in OpenCode", () => {
    expect(
      restoring(had("low", "opus"), "ca/fable", "max", null, LIST),
    ).toEqual({
      set: false,
      other: true,
      why: "the session runs ca/opus with the effort low now",
    })
    // somebody set the effort since: max already, or another
    for (const variant of ["max", "low"])
      expect(restoring(had(variant), "ca/fable", "max", null, LIST)).toEqual({
        set: false,
        other: true,
        why: `the session runs ca/fable with the effort ${variant} now`,
      })
    expect(restoring(had(), "ca/fable", "max", "high", LIST)).toEqual({
      set: false,
      other: true,
      why: "the session runs ca/fable with no effort now",
    })
    for (const none of [undefined, null, {}, { providerID: "ca" }])
      expect(restoring(none, "ca/fable", "max", null, LIST)).toEqual({
        set: false,
        other: true,
        why: "the session runs no model of its own now",
      })
  })

  test("the model does not offer the effort yet, is not listed, or the list could not be read: not set, with the reason", () => {
    const none = [model("fable"), model("opus", ids("low"))]
    expect(restoring(had(), "ca/fable", "max", null, none)).toEqual({
      set: false,
      why: "the model ca/fable does not offer the effort max; it offers none",
    })
    const some = [model("fable", ids("low", "high"))]
    expect(restoring(had(), "ca/fable", "max", null, some)).toEqual({
      set: false,
      why:
        "the model ca/fable does not offer the effort max; it offers: " +
        "low, high",
    })
    expect(restoring(had(), "ca/fable", "max", null, [model("opus")])).toEqual({
      set: false,
      gone: true,
      why: "OpenCode does not list the model ca/fable in this folder",
    })
    // nothing is set on a list that could not be read
    for (const list of [undefined, null, [], "x"])
      expect(restoring(had(), "ca/fable", "max", null, list)).toEqual({
        set: false,
        why: "OpenCode's list of models could not be read",
      })
  })

  test("what is no model, or no effort to set back, is refused before any look", () => {
    for (const [m, e] of [
      ["fable", "max"],
      [undefined, "max"],
      ["ca/fable", ""],
      ["ca/fable", "default"],
      ["ca/fable", null],
      ["ca/fable", 3],
    ])
      expect(restoring(had(), m, e, null, LIST)).toEqual({
        set: false,
        why: "no model and effort to set back",
      })
  })
})
