import { RichText, Style, osc8Sequences } from "@promptctl/rich-js";
import { drawnStringLinks, fromStyledString, styledString } from "../../src/template-engine/styled-string";
import { linkFromStyle, styleWithLink } from "../../src/render/link-style";
import { resolvedStyle } from "../../src/render/rich-theme";

test("string conversion preserves pre-layout characters, alpha and attribute overrides", () => {
  const text = "雪\tA\n\n";
  const look = Style.parse("not bold #ff000080");
  const bytes = styledString(RichText.styled(text, look));
  const restored = fromStyledString(bytes);
  expect(restored.plain).toBe(text);
  expect(resolvedStyle(restored.style).equals(look)).toBe(true);
  expect(styledString(RichText.styled("", look))).toBe("");
});

test("only a matching link issued in this draw recovers the typed target", () => {
  const draw = drawnStringLinks("01".repeat(32));
  const current = draw();
  const target = { kind: "href", url: "https://example.org/" } as const;
  const source = RichText.styled("site", styleWithLink(Style.null(), target));
  const bytes = styledString(source, current);
  expect(osc8Sequences(bytes)[0]?.uri).toBe(target.url);
  expect(styledString(source, current)).toBe(bytes);
  const read = (value: string, links = current) => linkFromStyle(resolvedStyle(fromStyledString(value, links).style));
  expect(read(bytes)).toEqual(target);
  expect(read(bytes, draw())).toBe(target.url);
  const other = "https://example.net/";
  expect(read(bytes.replace(target.url, other))).toBe(other);
  expect(read(styledString(RichText.styled("site", new Style({ link: target.url })), current))).toBe(target.url);
});

test.each(["\u2067אבג\u2069 next", "\u202eabc\u202c next"])("a style boundary retains the paragraph's bidi controls", (label) => {
  const text = new RichText(label);
  text.stylize("red", 2, 3);
  const restored = fromStyledString(styledString(text));
  expect(restored.plain).toBe(label);
  expect(restored.spans).toHaveLength(1);
  expect(restored.spans[0]).toMatchObject({ start: 2, end: 3 });
});
