import { claim } from "@promptctl/candymotion";
import {
  assignment,
  chooseVacancies,
  type Preference,
  type Roster,
} from "../../glasswing-assignment.js";
import { result } from "../../result.js";
import type { Layout } from "./study.js";

export function formation(layout: Layout, preference: Preference = "lowest") {
  const trial = assignment();
  const preserved = trial.census().choices;
  if (layout === "packed") trial.repack();
  let visits = 0;
  function selected(roster: Roster): Roster {
    const records =
      layout === "record"
        ? Array.from(roster.visit(), ({ key, endpoint }) => ({ key, endpoint }))
        : undefined;
    return {
      *visit() {
        for (const row of records ?? roster.visit()) {
          visits++;
          yield row;
        }
      },
    };
  }
  const choices = chooseVacancies(
    selected(trial.rosters.pieces),
    selected(trial.rosters.seats),
    (endpoint) => !result(trial.world.claimAt(endpoint)),
    preference,
  );
  result(
    trial.world.edit((draft) =>
      choices.map(({ piece, seat }) =>
        draft.connect([claim("piece"), claim("seat")], {
          piece: piece.endpoint,
          seat: seat.endpoint,
        }),
      ),
    ),
  );
  const census = trial.census();
  const current = new Map(
    census.choices.map((choice) => [choice.seat.endpoint, choice.owner]),
  );
  const stable = preserved.filter(
    (choice) => current.get(choice.seat.endpoint) === choice.owner,
  ).length;
  const reading = trial.read();
  const work = trial.work();
  const scheduled = trial.world.time.wake !== undefined;
  result(trial.dispose());
  return Object.freeze({
    ...reading,
    stable,
    visits,
    added: choices.length,
    work,
    scheduled,
  });
}
