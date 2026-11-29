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

// [LAW:parse-dont-validate] The bundle an answer names: exactly one marked line
// holding an absolute path, else null.
export function bundleOfAnswer(stdout: string): string | null {
  const line = stdout.endsWith("\n") ? stdout.slice(0, -1) : stdout;
  const bundle = line.slice(BUNDLE_ANSWER.length);
  return line.startsWith(BUNDLE_ANSWER) &&
    !bundle.includes("\n") &&
    bundle.startsWith("/")
    ? bundle
    : null;
}
