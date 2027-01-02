import { partitionAtSites } from "@promptctl/candymotion";
import { onCarrier, separating } from "@promptctl/candymotion/rapier";
import { plate, at } from "./plate.js";
import { carrier } from "./rapier-panel.js";
import { setup, copy } from "./rapier-load.js";
import { result } from "./result.js";

const cut = partitionAtSites(
  plate,
  [at(0.5, 0.5), at(3.5, 0.5), at(0.5, 3.5), at(3.5, 3.5)].map((at) => ({
    id: Symbol(),
    at,
  })),
);
if (!cut.division) throw Error("missing quartering");
const { w, port, id, read } = setup([carrier]);
const release = onCarrier(id, cut.division);
result(w.edit((d) => d.submit(port, "quarter", separating(release), copy)));
if (!read().get(id)) throw Error("retired before acceptance");
result(w.time.advance(1));
const after = read();
if (after.get(id)) throw Error("carrier retained");
for (const { parts } of cut.cells) {
  if (parts.length !== 1) throw Error("lost quadrant");
  const key = release.key(cut.division.idOf(parts[0]!.region));
  if (!after.member(key)) throw Error("site did not retain its material");
}
result(w.dispose());
