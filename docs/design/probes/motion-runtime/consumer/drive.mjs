// Opens the ESM build headless in installed Google Chrome and in Playwright's
// WebKit, first without asking for physics and then running the probe.
// Usage: node drive.mjs <out-dir>   (prints one JSON report)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { chromium, webkit } from "playwright-core";

const root = path.resolve(process.argv[2] ?? "out", "esm");
const types = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm" };
const server = http.createServer((req, res) => {
  const file = path.join(root, new URL(req.url, "http://x").pathname);
  if (!file.startsWith(root) || !fs.existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream" }).end(fs.readFileSync(file));
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
const origin = `http://127.0.0.1:${server.address().port}`;

const hosts = {
  chrome: () => chromium.launch({ headless: true, executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" }),
  playwrightWebkit: () => webkit.launch({ headless: true }),
};

const report = {};
for (const [name, launch] of Object.entries(hosts)) {
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 200 } });
    const requested = [];
    page.on("request", (request) => requested.push(new URL(request.url()).pathname));
    const console = [];
    page.on("console", (line) => console.push(line.text()));
    await page.goto(`${origin}/index.html`, { waitUntil: "load" });
    await page.waitForTimeout(500);
    const unused = [...requested];
    const result = await page.evaluate(async () => {
      const second = window.open("about:blank", "", "width=400,height=100");
      if (!second) throw new Error("window.open returned null");
      second.document.body.textContent = "second";
      const sameDocument = await window.motionProbe.run({ windows: [window, window], framesMs: 1000 });
      const twoWindows = await window.motionProbe.run({ windows: [window, second], framesMs: 1000 });
      return { sameDocument, twoWindowsFrames: twoWindows.framesTwoWindows };
    });
    report[name] = { version: browser.version(), requestedBeforeUse: unused, requestedAfterUse: requested.filter((p) => !unused.includes(p)), console, ...result };
  } finally {
    await browser.close();
  }
}
server.close();
console.log(JSON.stringify(report, null, 2));
