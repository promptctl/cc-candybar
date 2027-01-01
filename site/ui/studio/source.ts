import { $, btn, button } from "./ui";
import type { Instrument } from "./instrument";
import type { Take } from "./settings";
declare const SOURCES: Record<string, string>;
function syntax(text: string) {
  const tags =
    /\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`|\b(?:import|from|function|let|const|return|export|interface|for|of|if|else|type|readonly|true|false|undefined|new|throw|as|while|finally|try)\b|\b\d+(?:\.\d+)?\b|\b[A-Za-z_]+(?=\()/g;
  const dest = $("code");
  dest.replaceChildren();
  let pos = 0;
  for (const match of text.matchAll(tags)) {
    const s = match[0],
      i = match.index!;
    dest.append(text.slice(pos, i));
    const name = s.startsWith("//")
      ? "i"
      : /["'`0-9]/.test(s[0]!)
        ? "u"
        : text[i + s.length] === "("
          ? "em"
          : "b";
    const node = document.createElement(name);
    node.textContent = s;
    dest.append(node);
    pos = i + s.length;
  }
  dest.append(text.slice(pos));
  $("pre").scrollTo(0, 0);
}

function snippet(file: string) {
  const excerpt = file.match(/\/\/ snippet\n([\s\S]+?)\/\/ end-snippet/);
  if (!excerpt) return file;
  const src = excerpt[1]!.trimEnd().split("\n");
  const margin = Math.min(...src.filter((l) => l.trim()).map((l) => l.search(/\S/)));
  return src.map((l) => l.slice(margin)).join("\n");
}
export function browserFor(scene: Instrument, read: () => Take) {
  const d = $<HTMLDialogElement>("#source"),
    file = SOURCES[scene.slug]!;
  function open(start = "Engine") {
    const choices: Record<string, [string, string]> = {
      Engine: [
        "The CandyMotion call at the heart of this scene. See Scene for the complete example.",
        snippet(file),
      ],
      Scene: ["The complete TypeScript source running on this page.", file],
      Controls: [
        "An instrument supplies controls and a draw function to the same host.",
        SOURCES.tracks! + "\n" + SOURCES.instrument!,
      ],
      Take: [
        "Your current settings, curve coordinates, locks and timed actions. Save or import this JSON from Presets.",
        JSON.stringify(read(), null, 2),
      ],
      Settings: [
        "How a setting gets a random value, a saved representation and a reading at a particular time.",
        SOURCES.settings!,
      ],
      Inspector: [
        "A single inspector supplies field, reset, lock and curve controls.",
        SOURCES.controls!,
      ],
      Easing: [
        "One evaluator for Shatter’s graph, the curve previews and every animated setting.",
        SOURCES.easing!,
      ],
      Host: ["One timeline drives the stage, transport and instruments.", SOURCES.app!],
    };
    $("#sourceTitle").textContent = scene.title + " · Source";
    const strip = $("#sourceTabs");
    strip.replaceChildren(...Object.keys(choices).map((key) => button(key, () => select(key))));
    function select(key: string) {
      for (const tab of strip.children) tab.ariaPressed = String(tab.textContent === key);
      const [description, source] = choices[key]!;
      $("#explain").textContent = description;
      syntax(source);
    }
    select(start);
    d.showModal();
  }
  btn("code").onclick = () => open();
  btn("copy").onclick = async () => {
    const code = $("code");
    try {
      await navigator.clipboard.writeText(code.textContent!);
      btn("copy").textContent = "Copied";
    } catch {
      const r = document.createRange();
      r.selectNodeContents(code);
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(r);
      btn("copy").textContent = document.execCommand("copy") ? "Copied" : "Select & copy";
    }
    setTimeout(() => {
      btn("copy").textContent = "Copy";
    }, 1500);
  };
  return open;
}
