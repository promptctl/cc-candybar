# Split star

Build the offline replay from the repository root.

```sh
pnpm install --frozen-lockfile
node docs/design/probes/split-star/build.mjs /tmp/split-star.html
open /tmp/split-star.html
```

Pause and choose **After jets**, then switch between **On cue**, **Open early**, **Lose the step** and **Keep locked**. Compare the velocities again **After kicks**. The step selector switches between recordings made at 10 ms and 5 ms.

The build runs the Rapier fork pinned by `packages/motion-v2`. It checks the signed amber force threshold and all four outcomes on each grid. For the retry control, the recorder withholds a release, restores the native snapshot and repeats the input. It compares the result and all 128 subsequent samples with the uninterrupted run. The browser draws the recorded measurements offline.
