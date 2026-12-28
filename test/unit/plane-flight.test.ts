import { planeFlight } from "@promptctl/candymotion";

const disc = { radius: 2, mass: 1 };
const pose = { x: 0, y: 0, angle: 0, spin: 0, velocity: { x: 3, y: 10 } };
const plane = { floor: 7, gravity: 0, drag: 0, restitution: 0.5, friction: 1 };

test("a fast shard rebounds and rolls for the remainder of the step", () => {
  const flight = planeFlight(plane);
  const body = flight.launch(disc, pose);
  flight.step(1);
  // The centre reaches y=5 halfway through. Friction transfers one
  // third of the horizontal speed to rotation at the point of contact.
  expect(body.read()).toMatchObject({
    x: 2.5,
    y: 2.5,
    velocity: { x: 2, y: -5 },
    spin: 1,
    angle: 0.5,
  });
  flight.dispose();
});

test("capturing one shard leaves its neighbors in free flight", () => {
  const flight = planeFlight({ ...plane, floor: 100, gravity: 4, drag: 2 });
  const first = flight.launch(disc, pose);
  const second = flight.launch(disc, pose);
  first.remove();
  second.accelerate({ x: -2, y: 0 }, 4, 0.5);
  flight.step(0.5);
  expect(second.read()).toMatchObject({
    x: 1,
    y: 5.5,
    velocity: { x: 1, y: 6 },
    spin: 1,
    angle: 1,
  });
  second.remove();
  flight.step(0.5);
  expect(pose.velocity).toEqual({ x: 3, y: 10 });
  flight.dispose();
});
