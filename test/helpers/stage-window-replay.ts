// Stage the unmodified production scripts in a test page that has a local
// recording transport. The directory can also be opened in a browser tab.
import { buildSync } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";

export function sessionProbe(
  entry: "window-session" | "window-session-player",
): string {
  return buildSync({
    entryPoints: ["test/browser/" + entry + ".ts"],
    bundle: true,
    write: false,
    format: "iife",
    globalName: "CandybarSession",
    platform: "browser",
    target: "es2022",
  }).outputFiles[0]!.text;
}

export function stageWindowReplay(destination: string, recording: string) {
  const session = JSON.parse(
    gunzipSync(fs.readFileSync(recording)).toString("utf8"),
  );
  if (
    !Array.isArray(session.events) ||
    !session.events.length ||
    !session.frames?.length
  )
    throw Error("An input recording with accepted window frames is required");
  fs.cpSync("dist/bar-window", destination, { recursive: true });
  // [LAW:one-source-of-truth] The packaged stylesheet says which rows and
  // runs display the two named images. Chrome has no named CSS canvas, so
  // the player's copies of them stand in at those same declarations.
  const css = path.join(destination, "panel.css");
  const packaged = fs.readFileSync(css, "utf8");
  const adapted = packaged.replace(
    /-webkit-canvas\(candybar-(ink|paper)\)/g,
    "var(--recorded-$1)",
  );
  if (adapted === packaged)
    throw Error("The packaged stylesheet names no canvas image to replay");
  fs.writeFileSync(css, adapted);
  fs.writeFileSync(
    path.join(destination, "session-player.js"),
    sessionProbe("window-session-player"),
  );
  fs.writeFileSync(
    path.join(destination, "test-ports.js"),
    `
    window.webkit={messageHandlers:{renderer:{postMessage(){}},panel:{postMessage(){}}}};
    window.addEventListener("error",event=>{ window.replayException??=event.message; });
    window.addEventListener("unhandledrejection",event=>{ window.replayException??=String(event.reason); });
  `,
  );
  fs.writeFileSync(
    path.join(destination, "play.js"),
    `
    CandybarSession.playWindowSession(JSON.parse(${JSON.stringify(JSON.stringify(session))})).then(
      result=>{ document.querySelector("output").textContent=JSON.stringify({ok:true,...result}); },
      error=>{ document.querySelector("output").textContent=JSON.stringify({ok:false,error:String(error)}); }
    );
  `,
  );
  const index = path.join(destination, "index.html");
  fs.writeFileSync(
    index,
    fs
      .readFileSync(index, "utf8")
      .replace(
        "default-src 'none';",
        "default-src 'none'; frame-src 'self' about:; img-src data:;",
      )
      .replace(
        '<script defer src="renderer.js">',
        '<script src="test-ports.js"></script><script defer src="renderer.js">',
      )
      .replace(
        "</head>",
        '<script defer src="session-player.js"></script><script defer src="play.js"></script></head>',
      )
      .replace(
        "</body>",
        '<output aria-label="Replay result">Playing recording</output></body>',
      ),
  );
  return index;
}

// pnpm exec tsx test/helpers/stage-window-replay.ts CAPTURE.json.gz NEW_DIRECTORY
if (
  process.argv[1] &&
  path.basename(process.argv[1]) === "stage-window-replay.ts"
) {
  const [, , capture, destination] = process.argv;
  if (!capture || !destination || process.argv.length !== 4)
    throw Error("Usage: stage-window-replay.ts CAPTURE.json.gz NEW_DIRECTORY");
  fs.mkdirSync(destination);
  console.log(
    pathToFileURL(path.resolve(stageWindowReplay(destination, capture))).href,
  );
}
