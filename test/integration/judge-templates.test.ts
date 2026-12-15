// The load's template judgement reads the verdicts of configs judged before
// it, so each case holds a sound config alive while judging another: a reused
// verdict must never stand in for a text it did not judge, nor for one judged
// in a scope that differs.
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";

const FILE = "<judge>";
const sound = parseAndValidate(
  FILE,
  `{ helpers: { row: "<{{ . }}>" },
     segments: { a: { template: '{{ include "row" "x" }}' },
                 p: { partials: { mine: "[{{ . }}]" },
                      template: '{{ include "mine" "y" }}' } } }`,
);

describe("a template's verdict carries only to its own text in its own scope", () => {
  test("the sound config loads", () => {
    expect(sound.segments.a!.template).toBe('{{ include "row" "x" }}');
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
