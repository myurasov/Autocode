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
 */
import { describe, expect, test } from "bun:test"
import { modelRef, nearestEffort, recovery } from "../../plugin/src/models.ts"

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
