/*
 * A link between two servers (1.2.0; the owner, 2026-11-28: "1 token file
 * on each side", "2 every agent"): the address of another server's agent,
 * SERVER/AGENT, and the link token's form.
 */
import { describe, expect, test } from "bun:test"
import {
  AutocodeError,
  addressOf,
  isLinkToken,
  LINK_TOKEN_PREFIX,
  newLinkToken,
  parseAddress,
} from "@autocode/shared"

const refused = (item: string) => {
  try {
    parseAddress(item)
  } catch (err) {
    if (err instanceof AutocodeError) return [err.code, err.message]
    throw err
  }
  return "taken"
}

describe("the address of another server's agent", () => {
  test("SERVER/AGENT splits at its one slash; a text without a slash is no address", () => {
    expect(parseAddress("home/team:lead")).toEqual({
      server: "home",
      agent: "team:lead",
    })
    // an ID may hold : . - and _, a server's too
    expect(parseAddress("lab.2:eu/kaggle:gaming:master")).toEqual({
      server: "lab.2:eu",
      agent: "kaggle:gaming:master",
    })
    expect(parseAddress("  home/team:lead ")).toEqual({
      server: "home",
      agent: "team:lead",
    })
    for (const local of ["team:lead", "team:*", "owner", ""])
      expect(parseAddress(local)).toBeUndefined()
    expect(addressOf("home", "team:lead")).toBe("home/team:lead")
  })

  test("a malformed address is refused with what the form is", () => {
    const form =
      "an agent of another server is SERVER/AGENT, each an ID of letters, " +
      "digits, -, _, . and :"
    for (const bad of [
      "/team:lead",
      "home/",
      "/",
      "a/b/c",
      "ho me/team",
      "home/te am",
      "../team",
      "home/..",
    ])
      expect(refused(bad)).toEqual([
        "bad_address",
        `${form} (got ${JSON.stringify(bad)})`,
      ])
  })

  test("a pattern does not cross servers; nobody writes to another server's owner or to Autocode there", () => {
    expect(refused("home/team:*")).toEqual([
      "bad_pattern",
      'a pattern cannot name another server\'s agents (got "home/team:*")',
    ])
    expect(refused("*/team:lead")[0]).toBe("bad_address")
    for (const reserved of ["home/owner", "home/autocode"])
      expect(refused(reserved)).toEqual([
        "bad_address",
        "an agent writes to its own server's owner: " +
          `${reserved} is no address`,
      ])
    // a job's cost row is no agent there either
    expect(refused("home/job:mail")).toEqual([
      "bad_address",
      "a job's runs are no agent: home/job:mail is no address",
    ])
    // and no server has a reserved name
    for (const reserved of ["owner/team:lead", "autocode/team:lead"])
      expect(refused(reserved)).toEqual([
        "bad_address",
        `no server is called ${reserved.split("/")[0]}: ${reserved} is no ` +
          "address",
      ])
  })
})

describe("a link token", () => {
  test("is acl_ and 32 random bytes in base64url, new each time", () => {
    expect(LINK_TOKEN_PREFIX).toBe("acl_")
    const one = newLinkToken()
    expect(one).toMatch(/^acl_[A-Za-z0-9_-]{43}$/)
    expect(newLinkToken()).not.toBe(one)
    expect(isLinkToken(one)).toBe(true)
  })

  test("no other token and no short or padded text passes for one", () => {
    const body = "A".repeat(43)
    for (const other of [
      `aca_${body}`,
      `acc_${body}`,
      `acs_${body}`,
      `acl_${"A".repeat(31)}`,
      `acl_${body} `,
      `acl_${body}=`,
      ` acl_${body}`,
      "",
      undefined,
      7,
    ])
      expect(isLinkToken(other)).toBe(false)
  })
})
