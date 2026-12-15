// The load's template judgement reads the verdicts of configs judged before
// it, so each case holds a sound config alive while judging another: a reused
// verdict must never stand in for a text it did not judge, nor for one judged
// in a scope that differs.
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { templateJudgement } from "../../src/config/loader/judge-templates";

const FILE = "<judge>";
const SOUND = `{ helpers: { row: "<{{ . }}>" },
     segments: { a: { template: '{{ include "row" "x" }}' },
                 p: { partials: { mine: "[{{ . }}]" },
                      template: '{{ include "mine" "y" }}' } } }`;
const sound = parseAndValidate(FILE, SOUND);

describe("a template's verdict carries only to its own text in its own scope", () => {
  test("a config a live one already judged parses none of its templates again", () => {
    const before = templateJudgement();
    const again = parseAndValidate(FILE, SOUND);
    const after = templateJudgement();
    expect(after.parsed - before.parsed).toBe(0);
    expect(after.reused).toBeGreaterThan(before.reused);
    expect(again.segments.p!.template).toBe(sound.segments.p!.template);
  });

  test("a text no config judged is parsed, and refused where it fails", () => {
    expect(() =>
      parseAndValidate(
        FILE,
        `{ helpers: { row: "<{{ . }}>" },
           segments: { a: { template: '{{ include "row" "x" }}' },
                       b: { template: '{{ if }}' } } }`,
      ),
    ).toThrow(/Template parse error in segments\.b\.template/);
  });

  test("a text a live config passed is refused under helpers that lack what it includes", () => {
    expect(() =>
      parseAndValidate(
        FILE,
        `{ helpers: { other: "-" },
           segments: { a: { template: '{{ include "row" "x" }}' } } }`,
      ),
    ).toThrow(/"row" is not defined/);
  });

  test("a segment's text a live config passed is refused over partials that lack what it includes", () => {
    expect(() =>
      parseAndValidate(
        FILE,
        `{ helpers: { row: "<{{ . }}>" },
           segments: { p: { partials: { theirs: "-" },
                            template: '{{ include "mine" "y" }}' } } }`,
      ),
    ).toThrow(/"mine" is not defined/);
  });
});
