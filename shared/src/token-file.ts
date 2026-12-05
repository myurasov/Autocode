/*
 * A token read from a file (the CLI's --token-file since 1.1.0-rc7, a
 * link's token file, and the plugin's `token_file` since 1.4.0): the token
 * is the file's content, without the white space around it, so that it
 * never is an argument: not in a machine's process list, and not in a
 * tool's arguments, which stay in a session's record. No message says what
 * a file holds: an error names the file and what is wrong with it. It must
 * be a regular file of a token's size: a device or a pipe would never end
 * (the review before 1.1.0-rc7), so what the file is comes first, and only
 * then its content.
 */
import { readFileSync, statSync } from "node:fs"

const MAX_TOKEN_FILE = 4096

// Why a token file gave no token; its message names the file only.
export class TokenFileError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "TokenFileError"
  }
}

// The one token a file holds.
export function readTokenFile(file: string): string {
  let text: string
  try {
    const info = statSync(file)
    if (info.isDirectory()) throw Object.assign(new Error(), { code: "EISDIR" })
    if (!info.isFile()) throw Object.assign(new Error(), { code: "NOTFILE" })
    if (info.size > MAX_TOKEN_FILE)
      throw Object.assign(new Error(), { code: "TOOLARGE" })
    text = readFileSync(file, "utf8")
  } catch (err) {
    const code = (err as { code?: string }).code
    const why =
      code === "ENOENT"
        ? "no such file"
        : code === "EISDIR"
          ? "it is a folder"
          : code === "EACCES"
            ? "permission denied"
            : code === "NOTFILE"
              ? "it is not a regular file"
              : code === "TOOLARGE"
                ? "it is too large to be a token"
                : "it cannot be read"
    throw new TokenFileError(`cannot read the token file ${file}: ${why}`)
  }
  const token = text.trim()
  if (!token) throw new TokenFileError(`the token file ${file} is empty`)
  if (/\s/.test(token))
    throw new TokenFileError(
      `the token file ${file} must hold one token and nothing else`,
    )
  return token
}
