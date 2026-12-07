// [LAW:one-source-of-truth] An environment value read as a positive count or
// id exactly when the Rust client's `str::parse::<u32>` accepts it (an
// optional `+`, then digits only, within u32) and it is above zero, so both
// runtimes read the same value from the same environment or neither does.
// Both suites pin the same table (test/contract/unit/positive-u32.test.ts,
// rust-client/src/main.rs).
export function positiveU32(text: string | undefined): number | undefined {
  if (text === undefined || !/^\+?\d+$/.test(text)) return undefined;
  const n = Number(text);
  return n > 0 && n <= 0xffff_ffff ? n : undefined;
}
