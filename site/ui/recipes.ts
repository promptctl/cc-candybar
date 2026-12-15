// A recipe opens on a useful point in the same recording. Let the user move
// between events without reapplying the file or closing the bar's menus.
export const recipes = {
  session: {
    label: "Session replay",
    title: "Follow a flaky test",
    question: "See what Claude is doing while you wait.",
    lesson:
      "Open 🍫 to change the look. Click ▸ beside the branch to inspect the working tree. Choose Save in the menu to include your changes in the download.",
    file: "recipes/session.json5",
    moments: { "Read files": 7, "Run tests": 27, Commit: 52, Refactor: 64 },
  },
  context: {
    label: "Context",
    title: "Know when to compact",
    question: "Flag the last 20% of context and see what a summary frees up.",
    lesson:
      "The percentage is space left. Compare the same session before and after /compact. Later, the refactor leaves just 12%. Edit the default for warnAt to move the warning.",
    file: "recipes/context.json5",
    moments: { "Heavy refactor": 80, "Before /compact": 35, "After /compact": 43 },
  },
  git: {
    label: "Git changes",
    title: "Check what will ship",
    question: "See what a commit includes and what stays behind after a push.",
    lesson:
      "Expand ▸ to see the commit and upstream. U marks an unstaged edit. +1 means the commit is still local. The ? survives the push because notes.md was never tracked.",
    file: "recipes/git.json5",
    moments: { Edited: 24, Committed: 52, Pushed: 58 },
  },
  limits: {
    label: "Usage",
    title: "Plan the next run",
    question: "Compare session cost with the time left on two usage limits.",
    lesson:
      "◱ and ◑ show the five-hour and weekly limits used. Parentheses count down to reset. ⚡ estimates time to the cap at the current pace. Tune warnAt and errorAt for your own warning colors.",
    file: "recipes/limits.json5",
    moments: { "Early session": 33, "70% warning": 69, "90% alert": 80 },
  },
  checks: {
    label: "Test runner",
    title: "Catch a failed check",
    question: "Run your existing test command and keep its exit code beside the branch.",
    lesson:
      "Start a retry and finish it below. The wrapper runs any command from your project, leaves its output in the terminal and passes the exit code back to your script. The bar shows the most recent run and its folder.",
    file: "plugin-checks.json5",
    moments: { "Fix in progress": 24, "Run tests": 27, Committed: 52 },
  },
  health: {
    label: "Service health",
    title: "Spot a slow endpoint",
    question: "See a latency spike before your health check starts failing.",
    lesson:
      "Try a slow response, a 503 and a timeout. The probe records one sample per invocation. At home, schedule it or run it after a release. Adjust the 300 and 800 ms thresholds in the plugin.",
    file: "plugin-health.json5",
    moments: { Investigating: 7, Refactoring: 64 },
  },
  deploy: {
    label: "Deployments",
    title: "Watch a rollout",
    question: "Feed a deployment into the statusline from your own program.",
    lesson:
      "Update the sample file below and watch ⇪ change. The plugin watches deploy.json. Your deployment script can write the same fields without running a command on each redraw.",
    file: "plugin-deploy.json5",
    moments: { Pushing: 54, Pushed: 58 },
  },
  rollout: {
    label: "Release verification",
    title: "Verify the right environment",
    question: "Catch a green staging check next to a production deploy.",
    lesson:
      "Choose Go live, then Old release. HTTP 200 can still mean the server is running r41. Compare Production OK to see the expected r42. The probe reads X-Release-ID from your endpoint. Run it after each rollout.",
    file: "plugin-rollout.json5",
    moments: { "Before push": 52, "After push": 58 },
  },
  narrow: {
    label: "Split pane",
    title: "Fit a narrow pane",
    question: "Keep the branch, context and active task visible in a split terminal.",
    lesson:
      "Try 48 columns, then switch to Fit. The layout wraps at segment boundaries. Plain separators work without a patched font. This recipe replaces both default rows with one horizontal group.",
    file: "recipes/narrow.json5",
    moments: { "Test in flight": 27, "Tests passed": 35, Agents: 64 },
  },
  builder: {
    label: "Bar builder",
    title: "Build your own bar",
    question: "Choose a palette and arrange the signals you care about.",
    lesson:
      "Choose a segment to add it. Use the arrows to reorder it. Some segments need a source such as SSH or tmux. The same layout can show different cells as data arrives.",
    file: "recipes/builder.json5",
    moments: { Editing: 24, Testing: 27, "Under load": 74 },
  },
} as const;

export type Recipe = keyof typeof recipes;
export const keys = Object.keys(recipes) as Recipe[];
// [LAW:no-silent-failure] A missing example should name the file that failed.
export async function read(path: string) {
  const response = await fetch("./examples/" + path);
  if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}`);
  return response.text();
}

export async function examples() {
  const pairs = await Promise.all(
    keys.map(async (key) => {
      const file = recipes[key].file;
      return [key, await read(file)] as const;
    }),
  );
  return new Map(pairs);
}
