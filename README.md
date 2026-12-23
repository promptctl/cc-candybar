# Evidence: Qwen beside the moving WebKit bar on Pages

Ticket `candybar-browser-motion-5qef.t3u`. The ticket comments hold the steps, versions and measurements; this branch holds the pictures they cite. Chrome 159.0.8154.113 and Playwright WebKit 27.2 on an M2 Max, macOS. Pages build of main at `8b37a0cf0`, the late-font files at `3cd7280ff`, unless a file says local.

| File | What it shows |
|---|---|
| `chrome-recovery-pages.mp4` | Chrome, Qwen 2B: a real `/edit` saves the fix, /health goes 503→200 at 8.1 s, tool traces pass behind the readings. The screencast drops frames for about 250 ms at the save, so the 100 ms recoil does not appear in it; the in-page measurements in the ticket show it playing. |
| `chrome-recovery-sheet.jpg`, `chrome-health-recoil-sheet.jpg` | Frames from that recording: readings legible while traces cross them. |
| `chrome-pages-save-frames.jpg` | The frames around the 503→200 switch, with the screencast's gap. |
| `01-cold-ready.jpg`, `02-cached-ready.jpg` | Ready after a cold download and after a cached start. |
| `30-edit-0.8B.jpg`, `20-interrupt-0.8B.jpg` | Chrome, 0.8B: a failed repair that ends at the action limit with the bar truthful; an interrupt. |
| `50-edit-4B.jpg`, `51-recovered-preview.jpg`, `60-edit-2B-chrome.jpg` | Chrome recoveries with 4B and 2B: tests 4/0, /health 200, the preview of /tickets. |
| `wk-20-interrupted.jpg`, `wk-51-recovered.jpg` | WebKit: an interrupt, and a 2B recovery. |
| `wk-50-edit-4B.jpg` | WebKit, 4B: the GPU device lost, shown as a freed-object error (fixed on the branch). |
| `70-local-edit-2B.jpg` | Local build with the fixes: the save, two repeats, then the answer. |
| `71-local-device-lost.jpg`, `72-local-after-loss.jpg` | Local build: a crashed GPU process reported as a lost device, then the next message reloading Qwen. |
| `cr-{1280,600,1280-reduced}-{generating,maximized,reset}.jpg` | Chrome, Pages `3cd7280ff`, 2B: the bar while Qwen generates with the wheel on, maximized, and after reset, at 1280, 600 and 1280 with reduced motion. |
| `late-font-*.png`, `wk-late-font-*.png` | The bar with the Powerline face held (missing-glyph boxes), then after it arrives, under wheel motion. |
