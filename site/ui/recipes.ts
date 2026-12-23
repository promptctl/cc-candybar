// A recipe opens on a useful point in the same recording. Let the user move
// between events without reapplying the file or closing the bar's menus.
export const recipes = {
  session: {
    label: "Session replay",
    title: "Follow a flaky test",
    question: "See what Claude is doing while you wait.",
    lesson:
      "Open 🍫 to change the look. Click ▸ beside the branch to inspect the working tree. Choose Save in the menu to include your changes in the download.",
    moments: { "Read files": 7, "Run tests": 27, Commit: 52, Refactor: 64 },
  },
  qwen: {
    label: "Qwen · Projects",
    title: "Build with a local agent",
    question: "Rescue a concert’s ticket sales, hatch a creature, route a ghost train or finish a time-loop story with a coding agent that runs in this tab.",
    lesson: "Pick a project and a model. Give Qwen a task and follow each tool call in Candybar. It can investigate, edit the page and check its work in one turn. The site and model run in this tab.",
    moments: {},
  },
  claude: {
    label: "Local Claude Code",
    title: "Follow an active session",
    question: "Bring your own Claude Code activity into the bar with a read-only local connection.",
    lesson: "The connector serves this guide on your machine. It shares tool names, timestamps, usage and turn boundaries over loopback. Prompts, tool inputs and output stay out of the feed. Use Ctrl+C to stop it. You can also pass a session ID or .jsonl path.",
    moments: {},
  },
  context: {
    label: "Context",
    title: "Know when to compact",
    question: "Flag the last 20% of context and see what a summary frees up.",
    lesson:
      "The percentage is space left. Compare the same session before and after /compact. Later, the refactor leaves just 12%. Edit the default for warnAt to move the warning.",
    moments: { "Heavy refactor": 80, "Before /compact": 35, "After /compact": 43 },
  },
  git: {
    label: "Git changes",
    title: "Check what will ship",
    question: "See what a commit includes and what stays behind after a push.",
    lesson:
      "Expand ▸ to see the commit and upstream. U marks an unstaged edit. +1 means the commit is still local. The ? survives the push because notes.md was never tracked.",
    moments: { Edited: 24, Committed: 52, Pushed: 58 },
  },
  limits: {
    label: "Usage",
    title: "Plan the next run",
    question: "Compare session cost with the time left on two usage limits.",
    lesson:
      "◱ and ◑ show the five-hour and weekly limits used. Parentheses count down to reset. ⚡ estimates time to the cap at the current pace. Tune warnAt and errorAt for your own warning colors.",
    moments: { "Early session": 33, "70% warning": 69, "90% alert": 80 },
  },
  checks: {
    label: "Test runner",
    title: "Catch a failed check",
    question: "Run your existing test command and keep its exit code beside the branch.",
    lesson:
      "Start a retry and finish it below. The wrapper runs any command from your project, leaves its output in the terminal and passes the exit code back to your script. The bar shows the most recent run and its folder.",
    moments: { "Fix in progress": 24, "Run tests": 27, Committed: 52 },
  },
  health: {
    label: "Service health",
    title: "Spot a slow endpoint",
    question: "See a latency spike before your health check starts failing.",
    lesson:
      "Try a slow response, a 503 and a timeout. The probe records one sample per invocation. At home, schedule it or run it after a release. Adjust the 300 and 800 ms thresholds in the plugin.",
    moments: { Investigating: 7, Refactoring: 64 },
  },
  deploy: {
    label: "Deployments",
    title: "Watch a rollout",
    question: "Feed a deployment into the statusline from your own program.",
    lesson:
      "Update the sample file below and watch ⇪ change. The plugin watches deploy.json. Your deployment script can write the same fields without running a command on each redraw.",
    moments: { Pushing: 54, Pushed: 58 },
  },
  rollout: {
    label: "Release verification",
    title: "Verify the right environment",
    question: "Catch a green staging check next to a production deploy.",
    lesson:
      "Choose Go live, then Old release. HTTP 200 can still mean the server is running r41. Compare Production OK to see the expected r42. The probe reads X-Release-ID from your endpoint. Run it after each rollout.",
    moments: { "Before push": 52, "After push": 58 },
  },
  narrow: {
    label: "Split pane",
    title: "Fit a narrow pane",
    question: "Keep the branch, context and active task visible in a split terminal.",
    lesson:
      "Try 48 columns, then switch to Fit. The layout wraps at segment boundaries. Plain separators work without a patched font. This recipe replaces both default rows with one horizontal group.",
    moments: { "Test in flight": 27, "Tests passed": 35, Agents: 64 },
  },
  builder: {
    label: "Bar builder",
    title: "Build your own bar",
    question: "Choose a palette and arrange the signals you care about.",
    lesson:
      "Choose a segment to add it. Use the arrows to reorder it. Some segments need a source such as SSH or tmux. The same layout can show different cells as data arrives.",
    moments: { Editing: 24, Testing: 27, "Under load": 74 },
  },
} as const;

export type Recipe = keyof typeof recipes;
export const keys = Object.keys(recipes) as Recipe[];
