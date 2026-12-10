/*
 * The binary's first module: it switches the crash reporter of the runtime
 * off (the owner, 2026-12-09: the binary sends nothing to anybody but the
 * servers its owner names). The binary holds the Bun runtime, and Bun
 * reports a crash of itself to its makers by default on macOS and Windows:
 * at the crash it runs `curl -fsSL https://bun.report/...`. It reads two
 * variables for that, at the crash, from the real process environment:
 * BUN_CRASH_REPORT_URL (set and empty: no report, before anything else) and
 * BUN_ENABLE_CRASH_REPORTING (0: no report). An assignment to process.env
 * does not reach it; libc's setenv does (both seen in a lab program, Bun
 * 1.4.3; tests/unit/quiet.test.ts). So both are set through libc, on every
 * platform, over whatever the binary inherited. The programs the binary
 * starts get process.env, which is untouched: they keep their own choice.
 * Where libc cannot be opened, the binary goes on as it is.
 */
import { dlopen, FFIType } from "bun:ffi"

const LIBC =
  process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6"

// True when both variables are set in the real environment.
export function quietRuntime(): boolean {
  try {
    const libc = dlopen(LIBC, {
      setenv: {
        args: [FFIType.cstring, FFIType.cstring, FFIType.i32],
        returns: FFIType.i32,
      },
    })
    const set = (name: string, value: string) =>
      libc.symbols.setenv(
        Buffer.from(`${name}\0`),
        Buffer.from(`${value}\0`),
        1,
      ) === 0
    const url = set("BUN_CRASH_REPORT_URL", "")
    const reporting = set("BUN_ENABLE_CRASH_REPORTING", "0")
    libc.close()
    return url && reporting
  } catch {
    return false
  }
}

export const RUNTIME_QUIET = quietRuntime()
