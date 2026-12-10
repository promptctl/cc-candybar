import { regionFor } from "../../src/utils/region.js";
import { Timeline } from "@promptctl/rich-js";
import { instantOf } from "../../src/utils/instant";
import { bindClock, createCcCandybarEngine, drawTimeVariable } from "../../src/template-engine/engine";
import { drawingAt, TEST_ENGINE } from "../helpers/test-engine";

const engine = createCcCandybarEngine({
  ...TEST_ENGINE,
  region: regionFor("de-DE", "America/New_York"),
});

function render(source: string): string {
  using _draw = drawingAt(new Date("2024-06-04T12:00:00Z"));
  return engine
    .parse(`{{ ${source} }}`)
    .evaluate({})
    .map((text) => text.plain)
    .join("");
}

// The evaluation process's local zone is deliberately not an input to these
// templates. Run the same guarded suite in UTC and in the recorded host zone.
const layout = "2006-01-02 15:04 Z07:00";
test.each([
  [`date "${layout}" "2024-01-01T12:00:00"`, "2024-01-01 12:00 -05:00"],
  [`dateInZone "${layout}" "2024-01-01T12:00:00" "UTC"`, "2024-01-01 17:00 Z"],
  [`date "${layout}" "2024-01-01T12:00:00+02:00"`, "2024-01-01 05:00 -05:00"],
  [`date "${layout}" "2024-03-10T02:30:00"`, "2024-03-10 03:30 -04:00"],
  [`date "${layout}" "2024-11-03T01:30:00"`, "2024-11-03 01:30 -04:00"],
  [`date "${layout}" "2024/01/01 12:00 (UTC)"`, "2024-01-01 12:00 -05:00"],
  [`date "${layout}" "2024/01/01 12:00 (UTC"`, "2024-01-01 12:00 -05:00"],
  [
    `date "${layout}" "Mon, 01 Jan 2024 12:00:00 EST"`,
    "2024-01-01 12:00 -05:00",
  ],
  [`date "${layout}" "2024-01-01 12::05 +0400"`, "2024-01-01 03:00 -05:00"],
  [`date "${layout}" "Mon, 01 Jan 2024 12:00:00 (lunch) +0300"`, "2024-01-01 04:00 -05:00"],
  [`date "${layout}" "Mon, 01 Jan 2024 12:00:00 (a (b)) GMT+3"`, "2024-01-01 04:00 -05:00"],
  [`date "${layout}" "2024-01-01 12:00Z"`, "2024-01-01 07:00 -05:00"],
  ['unixEpoch "2024-01-01Z"', "1704067200"],
  ['unixEpoch "2024/01/01Z"', "1704067200"],
  ['unixEpoch "Sat Jan 01 2022 00:00:00 GMT-0700(MST)"', "1641020400"],
  ['dateInZone "2006-01-02 15:04:05 -0700 Z07:00" 0 "Africa/Monrovia"', "1969-12-31 23:15:30 -0044 -00:44"],
  ['htmlDate "May 2025"', "2025-05-01"],
  ['htmlDate "0001/01/02"', "2002-01-01"],
  ['htmlDate "2024-01-01T00:00:00"', "2024-01-01"],
  ['htmlDate "2024-01-01"', "2023-12-31"],
  ['htmlDate "-000000-01-01"', "2001-01-01"],
  ['htmlDateInZone "2024-01-01T23:00:00" "UTC"', "2024-01-02"],
  ['unixEpoch "2024-11-03T01:30:00"', "1730611800"],
  ['ago "2024-06-04T07:00:00"', "1h0m0s"],
])("interprets %s with the host's wall time", (source, expected) => {
  expect(render(source)).toBe(expected);
});

test.each([
  ["now", "Tue Jun 04 2024 08:00:00 GMT-0400 (Eastern Daylight Time)"],
  [
    'printf "%v" (toDate "2006-01-02" "2024-02-03")',
    "Fri Feb 02 2024 19:00:00 GMT-0500 (Eastern Standard Time)",
  ],
  [
    'printf "%s" (now)',
    "Tue Jun 04 2024 08:00:00 GMT-0400 (Eastern Daylight Time)",
  ],
  [
    'dateModify "1h" "2024-03-10T01:30:00"',
    "Sun Mar 10 2024 03:30:00 GMT-0400 (Eastern Daylight Time)",
  ],
  ["toRawJson (now)", '"2024-06-04T12:00:00.000Z"'],
])("formats %s independently of the evaluation process", (source, expected) => {
  expect(render(source)).toBe(expected);
});

test("keeps native rejection of a legacy date with an invalid separator", () => {
  expect(() => render('htmlDate "2024-01-01 12:00(a)EST"')).toThrow(
    /sprig: cannot parse date value/,
  );
});

test.each(["2024-02-29T24:00:00.0001Z", "Mon, 01 Jan 2024 12:00:00 (note) garbage"])(
  "rejects invalid date %s without truncating its suffix", (value) => {
    expect(() => render(`unixEpoch ${JSON.stringify(value)}`)).toThrow(/cannot parse date/);
  },
);

// [LAW:verifiable-goals] Compare the actual rendered string on both sides of
// its reported expiry, including discontinuities in the recorded civil clock.
function sampleAt(layout: string, timeZone: string, millis: number) {
  using draw = bindClock(instantOf(new Date(millis)), Timeline.play(0));
  return { text: drawTimeVariable(layout, regionFor("en-US", timeZone)), next: draw.heard() * 1000 };
}

test.each([
  ["America/Edmonton", "Jan MST", "2026-11-01T07:59:59Z", "2026-11-01T08:00:00Z", "Nov MDT", "Nov MST"],
  ["America/New_York", "15", "2024-11-03T05:30:00Z", "2024-11-03T07:00:00Z", "01", "02"],
  ["America/New_York", "Z07:00", "2024-11-03T05:30:00Z", "2024-11-03T06:00:00Z", "-04:00", "-05:00"],
  ["America/New_York", "Monday", "2024-03-10T05:30:00Z", "2024-03-11T04:00:00Z", "Sunday", "Monday"],
  ["Asia/Kathmandu", "15", "2024-06-04T12:00:00Z", "2024-06-04T12:15:00Z", "17", "18"],
  ["UTC", "Jan", "2024-02-29T08:15:00Z", "2024-03-01T00:00:00Z", "Feb", "Mar"],
  ["UTC", "2006", "2024-02-29T08:15:00Z", "2025-01-01T00:00:00Z", "2024", "2025"],
  ["UTC", "05.000", "2024-06-04T08:15:00.800Z", "2024-06-04T08:15:00.801Z", "00.800", "00.801"],
])("%s %s changes at the first different displayed value", (zone, layout, start, end, before, after) => {
  const edge = Date.parse(end);
  for (const now of [Date.parse(start), edge - 1]) expect(sampleAt(layout, zone, now)).toEqual({ text: before, next: edge });
  expect(sampleAt(layout, zone, edge).text).toBe(after);
});

test("millisecond layouts preserve exact wall instants and leave genuine fractions unrounded", () => {
  const ms = Date.parse("2004-02-01T00:00:00.001Z");
  const at = instantOf(new Date(ms));
  for (const [time, text, next] of [[at, "00.001", ms + 1], [at - 0.0001, "00.000", ms]] as const) {
    using draw = bindClock(time as typeof at, Timeline.play(0));
    expect(drawTimeVariable("05.000", regionFor("en-US", "UTC"))).toBe(text);
    expect(draw.heard()).toBe(instantOf(new Date(next)));
  }
});

test("the first representable instant in a westward zone still expires at its next civil boundary", () => {
  const ms = -8.64e15;
  expect(sampleAt("Jan", "-05:00", ms)).toEqual({text: "Apr", next: Date.parse("-271821-05-01T05:00:00Z")});
  expect(sampleAt("2006", "-05:00", ms).next).toBe(Date.parse("-271820-01-01T05:00:00Z"));
});

test("a literal and a fixed-zone name have no future text change", () => {
  const start = Date.parse("2024-06-04T12:00:00Z");
  expect(sampleAt("ready", "America/New_York", start)).toEqual({ text: "ready", next: Infinity });
  expect(sampleAt("Z07:00", "UTC", start)).toEqual({ text: "Z", next: Infinity });
});

test("the zone label and submillisecond text change when Date first reaches the epoch", () => {
  const sample = (time: number, layout: string) => {
    using draw = bindClock(time as ReturnType<typeof instantOf>, Timeline.play(0));
    return { text: drawTimeVariable(layout, regionFor("en-US", "Pacific/Honolulu")), next: draw.heard() };
  };
  const before = sample(-0.001, "MST");
  expect(before.text).toBe("GMT-10");
  expect(before.next).toBeGreaterThan(-0.001);
  expect(before.next).toBeLessThan(-0.0005);
  expect(sample(before.next, "MST")).toEqual({text: "HST", next: Infinity});
  expect(sample(-0.001, "05.000")).toEqual({text: "59.999", next: before.next});
  expect(sample(-0.0005, "05.000")).toEqual({text: "00.000", next: 0.001});
});

test("a formatted clock publishes the same plain scalar as its template", () => {
  using _draw = drawingAt(new Date("2024-06-04T12:00:00Z"));
  const layout = "\x1b[m15:04";
  const region = regionFor("en-US", "America/New_York");
  const label = engine.parse("{{ date .layout now }}").evaluate({layout}).map((part) => part.plain).join("");
  expect(label).toBe("08:00");
  expect(drawTimeVariable(layout, region)).toBe(label);
});

test("ANSI parameters and link targets do not wake a visible minute clock", () => {
  const ms = Date.parse("2024-06-04T12:00:10Z");
  const next = Date.parse("2024-06-04T12:01:00Z");
  for (const layout of ["\x1b[38;5;42m15:04", "\x1b]8;;https://example.com/05\x1b\\15:04\x1b]8;;\x1b\\"]) {
    expect(sampleAt(layout, "UTC", ms)).toEqual({text: "12:00", next});
  }
  expect(sampleAt("0\x1b[m5", "UTC", ms)).toEqual({text: "010", next: ms + 1000});
});

test("a Go layout that becomes ANSI after formatting bounds its search for visible changes", () => {
  const ms = Date.parse("2024-06-14T12:00:00Z");
  const sample = sampleAt("\x1b[_2;05mhello", "UTC", ms);
  expect(sample.text).toBe("hello");
  expect(sample.next).toBeGreaterThan(ms);
  expect(sample.next).toBeLessThanOrEqual(ms + 2000);
});

test("Sprig ago and the configured clock see the same exact millisecond", () => {
  const at = Date.parse("2004-02-01T00:00:00.001Z");
  using draw = bindClock(instantOf(new Date(at)), Timeline.play(0));
  const label = engine.parse('{{ ago "2004-01-31T23:59:59.501Z" }}').evaluate({}).map((part) => part.plain).join("");
  expect(label).toBe("1s");
  expect(draw.heard()).toBe(instantOf(new Date(at + 1000)));
});

test("ago holds to the half-second boundary measured from its resolved timestamp", () => {
  const source = engine.parse('{{ ago "2024-06-04T08:15:00.250Z" }}');
  const sample = (ms: number) => {
    using draw = bindClock(instantOf(new Date(ms)), Timeline.play(0));
    return { text: source.evaluate({}).map(part => part.plain).join(""), next: draw.heard() * 1000 };
  };
  const edge = Date.parse("2024-06-04T08:15:00.750Z");
  expect(sample(edge - 1)).toEqual({text: "0s", next: edge});
  expect(sample(edge)).toEqual({text: "1s", next: edge + 1000});
});

test("an out-of-range age cannot erase another deadline in the same draw", () => {
  const at = instantOf(new Date("2024-06-04T08:15:00.250Z"));
  using draw = bindClock(at, Timeline.play(0));
  drawTimeVariable("05", regionFor("en-US", "UTC"));
  const due = draw.heard();
  expect(() => engine.parse("{{ ago 9000000000000 }}").evaluate({})).toThrow(/invalid date/i);
  expect(draw.heard()).toBe(due);
});
