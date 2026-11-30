import path from "path-browserify";

// [LAW:one-source-of-truth] The bare flags Node answers itself. The dispatch in
// index.ts reads it, `--help` renders its own lines from it, and the Rust client
// routes exactly these to Node (its NODE_FLAGS; check-protocol diffs the two),
// so a spelling added here without its mirror fails the build, not the user.
export const NODE_FLAGS = {
  help: ["-h", "--help"],
  version: ["-V", "--version"],
} as const;

// [LAW:one-source-of-truth] The question "which bundle do you run?", asked of
// whatever a statusline command reaches. A variable rather than a flag, because
// it passes through the wrappers and launcher scripts that stand between a
// command and its client, which an argument appended to shell text does not. A
// process that finds it set answers and does nothing else. The Rust client
// routes it to Node (its PRINT_BUNDLE_ENV; check-protocol diffs the two), so
// one runtime answers.
export const PRINT_BUNDLE_ENV = "CC_CANDYBAR_PRINT_BUNDLE";

// The answer carries a mark of its own, so a program that happens to print a
// path does not pass for a cc-candybar client.
const BUNDLE_ANSWER = "cc-candybar bundle ";

export const printedBundle = (bundle: string): string =>
  `${BUNDLE_ANSWER}${bundle}\n`;

// [LAW:types-are-the-program] What a process printed when asked: the bundle it
// named, or why that is no answer.
export type BundleAnswer =
  | { readonly kind: "named"; readonly bundle: string }
  | { readonly kind: "unanswered"; readonly why: string };

// [LAW:parse-dont-validate] The one reading of an answer: exactly one marked
// line holding an absolute path. Anything else is quoted back, because a
// statusline that does not know the question prints its bar.
export function parseBundleAnswer(stdout: string): BundleAnswer {
  const [first = "", ...rest] = stdout.replace(/\n$/, "").split("\n");
  const bundle = first.slice(BUNDLE_ANSWER.length);
  const why =
    stdout.trim() === ""
      ? "printed nothing"
      : !first.startsWith(BUNDLE_ANSWER)
        ? `printed ${JSON.stringify(first)}`
        : rest.length > 0
          ? `printed more after its answer: ${JSON.stringify(rest[0])}`
          : !path.isAbsolute(bundle)
            ? `named ${JSON.stringify(bundle)}, which is not an absolute path`
            : null;
  return why === null ? { kind: "named", bundle } : { kind: "unanswered", why };
}
