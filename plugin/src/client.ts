/*
 * HTTP calls to the Autocode server, each with a timeout.
 */

export class ServerError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

/*
 * What the server said, when an error is its refusal. Judged by what it says
 * and not by its class: OpenCode evaluates the plugin's file anew for every
 * folder, and an error of the line that the folders share (line.ts) is of
 * the class of the copy that made the line (1.6.9, the review).
 */
export function refusalOf(err: unknown): ServerError | undefined {
  const e = err as Partial<ServerError> | null | undefined
  return typeof e?.status === "number" && typeof e.code === "string"
    ? (e as ServerError)
    : undefined
}

export async function request(
  url: string,
  token: string | undefined,
  method: string,
  path: string,
  body?: unknown,
  timeoutMs = 10_000,
  signal?: AbortSignal,
): Promise<any> {
  const signals = [AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]
  const res = await fetch(`${url}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.any(signals),
  })
  const text = await res.text()
  let parsed: any
  try {
    parsed = text ? JSON.parse(text) : undefined
  } catch {
    parsed = undefined
  }
  if (!res.ok)
    throw new ServerError(
      res.status,
      parsed?.error?.code ?? "http_error",
      parsed?.error?.message ?? `HTTP ${res.status}`,
    )
  return parsed
}
