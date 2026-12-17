#!/bin/sh
set -eu

if [ "$(uname -s)" != Darwin ]; then
    echo "pnpm test:webkit needs a Mac with an unlocked display." >&2
    exit 1
fi
export CHROME_BIN="${CHROME_BIN:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
for tool in swiftc python3 tmux "$CHROME_BIN"; do
    if ! command -v "$tool" >/dev/null; then
        echo "pnpm test:webkit requires $tool" >&2
        exit 1
    fi
done

out=$(mktemp -d -t candybar-webkit)
echo "WebKit results: $out"
echo "This suite opens and covers windows. Keep the Mac unlocked until it finishes."

pnpm build
bar-window-native/build.sh bin/cc-candybar-window
# [LAW:verifiable-goals] Compile the helper once, outside the timed interactions.
sh bar-window-native/tests/direct-panel/build.sh "$out/candybar-test-panel"

(
    # [LAW:effects-at-boundaries] Only the visible fixtures get the display opt-in.
    export CANDYBAR_VISIBLE_PANEL_TESTS=1
    python3 bar-window-native/tests/lifetime/run.py "$out/lifetime" --dwell 0.5 --detached 1.5
    bar-window-native/check.sh --window-server --relay dist/bar-window
    echo "Testing the renderer, including a 30-second control and two minutes of animation."
    CANDYBAR_TEST_PANEL_BINARY="$out/candybar-test-panel" \
    CANDYBAR_CHECKPOINT_DIR="$out/live-checkpoint" \
    CANDYBAR_SESSION_CAPTURE="$out/window-session.json.gz" \
    CANDYBAR_WINDOW_METRICS_DIR="$out/window-metrics" \
        pnpm test:process --runInBand --testPathPatterns=webkit-renderer
)

# [LAW:no-ambient-temporal-coupling] A prior shell export must not substitute
# another recording for the checked-in fixture or this run's checkpoints.
unset CANDYBAR_REPLAY_INPUT CANDYBAR_CHECKPOINT_DIR
echo "Replaying the checked-in fixture and live checkpoints in Chrome."
CANDYBAR_CHECKPOINT_DIR="$out/live-checkpoint" \
    pnpm test:process --runInBand --testPathPatterns=window-session-replay
echo "Replaying the new window recording in Chrome."
CANDYBAR_REPLAY_INPUT="$out/window-session.json.gz" \
    pnpm test:process --runInBand --testPathPatterns=window-session-replay
