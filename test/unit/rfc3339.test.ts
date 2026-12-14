// The one RFC 3339 parser every timestamp an agent sends crosses: an instant
// it names, or none for text that names no real instant.

import { rfc3339Ms } from "../../src/utils/rfc3339";

const utc = (iso: string) => new Date(iso).getTime();

describe("rfc3339Ms", () => {
  test.each([
    ["2026-12-11T15:00:00Z", utc("2026-12-11T15:00:00.000Z")],
    ["2025-06-02T18:46:59.937Z", utc("2025-06-02T18:46:59.937Z")],
    ["2026-12-11T10:00:00-05:00", utc("2026-12-11T15:00:00.000Z")],
    ["2026-12-11T20:30:00+05:30", utc("2026-12-11T15:00:00.000Z")],
    ["2024-02-29T00:00:00Z", utc("2024-02-29T00:00:00.000Z")],
    // Years 0 to 99 are those years, never 1900 to 1999.
    ["0000-02-29T00:00:00Z", utc("0000-02-29T00:00:00.000Z")],
    ["0004-02-29T12:00:00Z", utc("0004-02-29T12:00:00.000Z")],
    ["0099-12-31T23:59:59Z", utc("0099-12-31T23:59:59.000Z")],
  ])("%s is its instant", (text, ms) => {
    expect(rfc3339Ms(text)).toBe(ms);
  });

  test.each([
    "2026-13-01T00:00:00Z",
    "2026-02-30T00:00:00Z",
    "2023-02-29T00:00:00Z",
    "0100-02-29T00:00:00Z",
    "0001-02-29T00:00:00Z",
    "2026-04-31T00:00:00Z",
    "2026-12-11T24:00:00Z",
    "2026-12-11T15:00:00",
    "2026-12-11 15:00:00Z",
    "yesterday",
    "",
  ])("%j names no instant", (text) => {
    expect(rfc3339Ms(text)).toBeNull();
  });
});
