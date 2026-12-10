/*
 * A lab program for tests/unit/quiet.test.ts: says what it got from the
 * folder it is run in. Compiled as the binary is (cli/build.ts).
 */
console.log(`LAB ${process.env.LAB_FROM_DOTENV ?? "nothing"}`)
