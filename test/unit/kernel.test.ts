import { startTimeMs, startToken } from "../../src/proc/process-fingerprint";
import {
  clockTicks,
  linuxInfo,
  linuxTerminalProcess,
} from "../../src/proc/kernel";

test("the legacy timestamp uses a space before a single-digit day and UTC", () => {
  expect(startToken(Date.UTC(2026, 6, 9, 5, 4, 25) / 1000)).toBe(
    "Thu Jul  9 05:04:25 2026",
  );
});

// A start token read as the moment it names, as a Muse session's process is
// judged against the moment its log named it: the token's own spelling only,
// both day widths, and nothing for any other spelling.
test("a start token reads back as the second it names, and no other spelling reads", () => {
  for (const at of [
    Date.UTC(2026, 6, 9, 5, 4, 25),
    Date.UTC(2026, 11, 20, 21, 56, 7),
  ])
    expect(startTimeMs(startToken(at / 1000))).toBe(at);
  expect(startTimeMs("Sun Dec 20 21:56:07 2026")).toBe(
    Date.UTC(2026, 11, 20, 21, 56, 7),
  );
  for (const unread of ["muse", "", "Sun Dux 20 21:56:07 2026", "1797803767"])
    expect(startTimeMs(unread)).toBeNull();
});

test("Linux reads the parent and truncates start ticks after a name containing parentheses", () => {
  const auxv = Buffer.alloc(48);
  auxv.writeBigUInt64LE(6n, 0);
  auxv.writeBigUInt64LE(4096n, 8);
  auxv.writeBigUInt64LE(17n, 16);
  auxv.writeBigUInt64LE(250n, 24);
  const stat = [
    "71",
    "(task (test) )",
    "S",
    53,
    ...Array(17).fill("0"),
    749,
    1000,
  ].join(" ");
  expect(linuxInfo(stat, 1000, clockTicks(auxv))).toEqual({
    parent: 53,
    start: 1002,
  });
  expect(() => linuxInfo("71 (task) S 53", 1000, 100)).toThrow("Incomplete");
  expect(() => clockTicks(Buffer.alloc(16))).toThrow("AT_CLKTCK");
});

test("Linux terminal membership comes from the controlling device and foreground group", () => {
  expect(
    linuxTerminalProcess(103, "103 (job ) 1) S 45 81 34 34818 81 0"),
  ).toEqual({
    device: 34818,
    member: { pid: 103, parent: 45, group: 81, foreground: 81 },
  });
  expect(() => linuxTerminalProcess(103, "103 (job) S 45")).toThrow(
    "Incomplete",
  );
});
