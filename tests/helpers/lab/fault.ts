/*
 * A lab program for tests/unit/quiet.test.ts: it makes the runtime fault on
 * purpose (a read through a bad pointer), which is what the runtime's crash
 * handler is for. A signal sent to the process is not a crash for it.
 */
import { type Pointer, read } from "bun:ffi"

read.u8(8 as Pointer)
