/*
 * The same fault as fault.ts, in a program whose first module is the
 * binary's first module.
 */
import "../../../cli/src/quiet.ts"
import { type Pointer, read } from "bun:ffi"

read.u8(8 as Pointer)
