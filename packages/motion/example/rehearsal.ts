import {
  events,
  follow,
  grab,
  hold,
  impulse,
  kick,
  point,
  solid,
  strike,
  type Checkpoint,
  type Impulse,
  type Observation,
  type Operation,
  type Reading,
  type Setup,
} from "@promptctl/motion";
import type { Key } from "./hosts";

// Both hosts use the same physical relationships. Only the gate's speed
// is shared. Each stream belongs to this instance of the experiment.
export function controls(gateSpeed: Reading<number>) {
  const pulses = events<Impulse>();
  const surface = { friction: 0.2, restitution: 0.18 };
  function setup(w: Setup<Key>) {
    w.use(
      follow("launch"),
      solid("launch", surface),
      follow("checks"),
      solid("checks", surface),
      grab("checks"),
      kick("checks", pulses),
      hold("gate", { speed: gateSpeed }),
      solid("gate", surface),
    );
  }
  return {
    setup,
    launch(sample: Observation<Key>) {
      const mass = piece(sample, "launch").mass;
      return strike("launch", point(0.5, 0.5), impulse(0.9 * mass, 0));
    },
    pulse(sample: Observation<Key>) {
      const mass = piece(sample, "checks").mass;
      pulses.emit(impulse(0, -0.55 * mass));
    },
  };
}

function piece(sample: Observation<Key>, key: Key) {
  const body = sample.pieces.find((p) => p.key === key);
  if (!body) throw Error(`Waiting for ${key} to enter the layout`);
  return body;
}

// [LAW:effects-at-boundaries] Keep just the two traces. No preview owns
// a subscription, a display callback or an action in the running app.
export function forecast(saved: Checkpoint<Key>, launch: Operation<Key>) {
  function trace(action?: Operation<Key>) {
    const branch = saved.fork();
    try {
      const origin = piece(branch.advance(0), "checks").centre[0];
      if (action) branch.commit(action);
      const travel = [0];
      for (let step = 0; step < 30; step++) {
        const x = piece(branch.advance(1 / 120), "checks").centre[0];
        travel.push(1000 * Math.abs(x - origin));
      }
      return travel;
    } finally {
      branch.dispose();
    }
  }
  return { hit: trace(launch), wait: trace() };
}
