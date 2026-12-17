import type { Files, Plugin } from "../guide-api";
import catalog from "../catalog.json";
import { Icon } from "./icons";

type Sample = Record<string, string | number>;
export const examples: Record<
  Plugin,
  {
    initial: string;
    choices: Record<string, Sample>;
    run: (text: string) => string;
    use: string;
  }
> = {
  service: {
    initial: "Stopped",
    choices: {},
    run: () => "node plugins/service/serve.mjs",
    use: "Run this from the config directory with Node.js 20.19 or newer. Keep the terminal open for evidence from bar actions. The host updates service.json.",
  },
  deploy: {
    initial: "Staging",
    choices: {
      "Rolling out": { env: "production", state: "rolling", release: "r42" },
      "Go live": { env: "production", state: "live", release: "r42" },
      Failing: { env: "production", state: "failing", release: "r42" },
      Healthy: { env: "production", state: "healthy", release: "r42" },
    },
    run: (text) => `printf '%s\\n' '${text}' > plugins/deploy/deploy.json`,
    use: "Run from the Candybar config directory. Have your release script write this file when the environment or state changes.",
  },
  checks: {
    initial: "Failed",
    choices: {
      "Start retry": { project: "tidepool", state: "running" },
      Interrupted: { project: "tidepool", state: "stopped", signal: "SIGINT", seconds: 4 },
      "Tests passed": { project: "tidepool", state: "passed", code: 0, seconds: 19 },
    },
    run: () => 'node "${XDG_CONFIG_HOME:-$HOME/.config}/cc-candybar/plugins/checks/run.mjs" npm test',
    use: "Run from your project directory. Replace npm test with your own command and arguments. Keep this wrapper on one task at a time. Each run replaces the previous result.",
  },
  health: {
    initial: "Staging OK",
    choices: {
      "Old release": { env: "production", status: 200, ms: 87, release: "r41" },
      "Production OK": { env: "production", status: 200, ms: 92, release: "r42" },
      Slow: { env: "production", status: 200, ms: 852, release: "r42" },
      "HTTP 503": { env: "production", status: 503, ms: 470, release: "" },
      Timeout: { env: "production", status: 0, ms: 5000, release: "" },
    },
    run: () =>
      'node "${XDG_CONFIG_HOME:-$HOME/.config}/cc-candybar/plugins/health/probe.mjs" production http://localhost:3000/health',
    use: "Replace production and the URL with your environment and health endpoint. Run once per sample. The probe exits with a failure on a timeout or a response outside the 2xx range.",
  },
};

interface Props {
  data: string;
  change: (value: string) => void;
  name: Plugin;
  files: Files;
  copy: (text: string) => Promise<void>;
}

export function Feed({ data, change, name, files, copy }: Props) {
  const filename = catalog.plugins[name].data;
  const { initial, choices, run, use } = examples[name];
  const command = run(data.trim());
  const samples = [
    [initial, files[filename]!] as const,
    ...Object.entries(choices).map(([label, sample]) => [label, JSON.stringify(sample) + "\n"] as const),
  ];
  return (
    <section className="feed" aria-label={filename}>
      <div className="options">
        <b>{filename}</b>
        {samples.map(([label, text]) => (
          <button key={label} aria-pressed={text === data} onClick={() => change(text)}>
            {label}
          </button>
        ))}
      </div>
      <pre>{data.trim()}</pre>
      <details>
        <summary>Run it on your machine</summary>
        <p>{use}</p>
        <button
          className="command"
          onClick={() => void copy(command)}
          aria-label={`Copy command for ${name}`}
        >
          <code>{command}</code>
          <Icon name="copy" />
        </button>
      </details>
      <details>
        <summary>How the plugin works</summary>
        {Object.entries(files)
          .filter(([file]) => file !== filename)
          .map(([file, text]) => (
            <div key={file}>
              <p>
                <code>
                  plugins/{name}/{file}
                </code>
              </p>
              <pre>{text}</pre>
            </div>
          ))}
      </details>
    </section>
  );
}
