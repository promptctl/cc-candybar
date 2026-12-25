# Known issues

Rapier solves predictive contacts over 1.6 mm at the configured length scale. For a rapid joint-driven approach from farther away, the first solve can clamp the motion and the following solve can deliver the impulse. In `frame.contacts`, `time` and `duration` describe the solve interval and `separation` gives the starting gap. See the tag, hook and post case in `test/unit/motion-connection.test.ts`.

Other observations

- **Springs default to zero damping.** An undamped spring may never let the solver sleep (`src/values.ts`). Not run.
