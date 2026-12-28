# @promptctl/candymotion

The first foundation release exposes a type for computations on supplied values.
Importing the module starts no simulation and requires no host or renderer.

```ts
import type { Operation } from "@promptctl/candymotion";

const area: Operation<readonly [number, number], number> = ([w, h]) => w * h;
const covered = area([3, 4]);
```

Run `npm test` with development dependencies installed to build, pack and
exercise this example in an isolated consumer.
