import type { Bonded, BondId, Location } from "@promptctl/candymotion";

type Remove = readonly [BondId, ...BondId[]];

// The provider knows how to relocate rows and open bonds on the current
// stock. It has no ink or drawing input.
export function inventory(start: () => Bonded) {
  const rows: Bonded[] = [];
  let offset = 0;
  function store() {
    let reads = 0;
    function allocate(): Location<Bonded, Remove> {
      const slot = rows.push(start()) - 1 - offset;
      const index = () => slot + offset;
      return {
        read: () => {
          reads++;
          return rows[index()]!;
        },
        prepare(ids) {
          const next = rows[index()]!.without(...ids);
          return {
            read: () => next,
            publish() {
              rows[index()] = next;
            },
          };
        },
        retire() {
          delete rows[index()];
        },
      };
    }
    return {
      allocate,
      get reads() {
        return reads;
      },
    };
  }
  return {
    store,
    move() {
      rows.length++;
      rows.copyWithin(1, 0);
      delete rows[0];
      offset++;
    },
  };
}
