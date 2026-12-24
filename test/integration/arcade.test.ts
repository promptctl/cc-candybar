import { probed } from "../helpers/pages-site";

// The game language runs as native ESM under Node, as it does in the kit, and
// Qwen's grammar is checked by WebLLM's own matcher.
const harness = `
  import assert from "node:assert/strict";
  import { tsImport } from "tsx/esm/api";
  import { accepts } from "./test/helpers/web-llm-grammar.mjs";
  import { compile, describe, edit, parseGame } from "./examples/plugins/service/arcade.mjs";
  const { answerSettings, grammar, reach } = await tsImport("./site/game/grammar.ts", import.meta.url);
  const { editRequest } = await tsImport("./site/game/intent.ts", import.meta.url);
  const { savedGame } = await tsImport("./site/game/tools.ts", import.meta.url);
  const starter = parseGame("title Star Catch\\ntheme night\\nhero rocket\\ncontrols free\\npace 3\\nlives 3\\nblaster off\\ngoal score 10\\ngroup 1 star drift point 4");
  const rejects = (lines) => assert.throws(() => edit(starter, lines), Error, JSON.stringify(lines));
`;

test("a game round-trips through its page, and an edit changes only what it names, all of it or none", () => {
  return probed(harness + `
    assert.deepEqual(savedGame(compile(starter)), starter);
    assert.deepEqual(parseGame(describe(starter)), starter);

    assert.deepEqual(edit(starter, "pace 5"), { ...starter, pace: 5 });
    assert.deepEqual(edit(starter, "group 1 chase 7").groups, [{ sprite: "star", move: "chase", contact: "point", count: 7 }]);
    const two = edit(starter, "group 2 asteroid fall hurt 4");
    assert.deepEqual(two.groups.map((group) => group.sprite), ["star", "asteroid"]);
    // Every number in a change names a group of the game it began from, so a
    // removal renumbers nothing until the change is whole.
    for (const lines of ["goal survive 20\\ngroup 2 heal\\nremove group 1", "goal survive 20\\nremove group 1\\ngroup 2 heal"])
      assert.deepEqual(edit(two, lines).groups, [{ sprite: "asteroid", move: "fall", contact: "heal", count: 4 }], lines);
    assert.deepEqual(edit(two, "remove group 1\\ngroup 3 bat wander point 2").groups.map((group) => group.sprite), ["asteroid", "bat"]);
    for (const lines of ["remove group 1\\ngroup 1 chase", "remove group 1\\nremove group 1"])
      assert.throws(() => edit(two, lines), Error, lines);
    // A later line sees what earlier lines did, and clear starts from nothing.
    assert.deepEqual(edit(starter, "clear\\ntitle Boo\\ngoal survive 20\\ngroup 1 ghost chase hurt 2").groups, [{ sprite: "ghost", move: "chase", contact: "hurt", count: 2 }]);

    // One bad line refuses the whole change and the game is untouched.
    const before = describe(starter);
    rejects("pace 5\\ngroup 3 shark chase hurt 2");
    assert.equal(describe(starter), before);
    rejects("group 2 shark");
    rejects("remove group 2");
    rejects("pace 0");
    rejects("goal score 100");
    rejects("hero unicorn");
    rejects("group 1 star star");
    rejects("title <b>bold</b>");
    rejects("dance");
    rejects("");
    // A game with nothing to earn has no way to reach a score goal.
    assert.throws(() => edit(starter, "group 1 hurt"), /Nothing gives points/);
    assert.throws(() => edit(starter, "remove group 1"), /board is empty/);
    // Blasting what hurts scores, so a shooter needs no pickups.
    assert.deepEqual(edit(starter, "blaster on\\ngroup 1 asteroid hurt").blaster, true);
    assert.deepEqual(edit(starter, "goal survive 30\\ngroup 1 hurt").goal, { kind: "survive", seconds: 30 });
  `);
});

test("Qwen's grammar admits a change that names what it changes, then one real change for each, or a whole playable new game", () => {
  return probed(harness + `
    const game = edit(starter, "group 2 asteroid fall hurt 4");
    const all = grammar(game);
    const change = [
      "change pace\\npace 5", "change title\\ntitle Reef Run!", "change title\\ntitle Star Catch!", "change title\\ntitle Star Catc",
      "change title\\ntitle S", "change group 1\\ngroup 1 6", "change group 2\\ngroup 2 shark", "change group 2\\ngroup 2 chase heal 2",
      "change new group\\ngroup 3 bat wander hurt 3", "change goal\\ngoal survive 45", "change blaster, group 2\\nblaster on\\ngroup 2 9",
      "change theme, hero, controls\\ntheme reef\\nhero dragon\\ncontrols sideways", "change group 2\\nremove group 2",
      "change group 1, group 2\\nremove group 1\\ngroup 2 point", "change group 1, group 2, new group\\ngroup 1 chase\\nremove group 2\\ngroup 3 coin still point 2",
    ];
    for (const answer of change) {
      assert.ok(await accepts(all, answer), answer);
      assert.notEqual(describe(edit(game, answerSettings(answer))), describe(game), answer);
    }
    // A line the game already has changes nothing, so Qwen cannot write it:
    // copying the game it was shown is no answer. That holds for the title too.
    for (const line of describe(game).split("\\n")) {
      const item = line.startsWith("group ") ? line.split(" ").slice(0, 2).join(" ") : line.split(" ")[0];
      assert.equal(await accepts(all, "change " + item + "\\n" + line), false, line);
    }
    // The header and the lines agree: one line for each item it names, at
    // most a few items, in the game's order.
    assert.equal(reach, 3);
    for (const answer of [
      "pace 5", "change pace", "change pace\\nlives 5", "change pace, lives\\npace 5", "change lives, pace\\nlives 5\\npace 5",
      "change pace, lives, goal, group 1\\npace 5\\nlives 5\\ngoal score 20\\ngroup 1 chase", "change group 1\\ngroup 1 chase\\nremove group 1",
      "change group 1\\ngroup 1 star", "change group 2\\ngroup 2 fall", "change group 1\\ngroup 1 point 4", "change pace\\npace 4\\npace 3",
      "change new group\\ngroup 4 bat wander hurt 3", "change new group\\ngroup 3 bat", "change group 3\\nremove group 3", "change dance\\ndance",
    ]) assert.equal(await accepts(all, answer), false, answer);
    for (const [item, line] of [
      ["pace", "pace 6"], ["lives", "lives 0"], ["hero", "hero unicorn"], ["goal", "goal score 100"], ["goal", "goal survive 4"],
      ["group 1", "group 1 bat bat"], ["title", "title <b>"], ["pace", "Pace 5"],
    ]) {
      assert.equal(await accepts(all, "change " + item + "\\n" + line), false, line);
      assert.throws(() => edit(game, line), Error, line);
    }
    // Formatting the parser forgives is still no line Qwen may write.
    for (const answer of ["", "change pace\\npace 5\\n", "change pace\\n pace 5", "change  pace\\npace 5", "change pace\\npace  5"])
      assert.equal(await accepts(all, answer), false, JSON.stringify(answer));
    // The grammar is the shape of a change. Whether the game still works is
    // the game's check, after the whole change.
    assert.ok(await accepts(all, "change group 1\\nremove group 1"));
    assert.throws(() => edit(game, "remove group 1"), /Nothing gives points/);
    // A full board has no new group.
    const full = grammar(edit(game, "group 3 bat wander hurt 2\\ngroup 4 coin still point 2"));
    for (const answer of ["change new group\\ngroup 5 bee patrol hurt 1", "change group 4, new group\\nremove group 4\\ngroup 5 bee patrol hurt 1"])
      assert.equal(await accepts(full, answer), false, answer);
    assert.ok(await accepts(full, "change group 4\\ngroup 4 bee"));

    // A new game is written from a blank one, in the game's order: its title,
    // theme, hero, goal and board always, and only the settings that differ
    // from the blank's besides.
    const written = "clear\\ntitle Rock Rally\\ntheme space\\nhero rocket\\nblaster on\\ngoal score 15\\ngroup 1 asteroid fall hurt 4\\ngroup 2 star drift point 3";
    for (const lines of [
      written,
      "clear\\ntitle Cat Nap\\ntheme night\\nhero cat\\ncontrols sideways\\npace 5\\nlives 1\\ngoal score 10\\ngroup 1 mouse wander hurt 2\\ngroup 2 cheese still point 3",
      "clear\\ntitle Boo\\ntheme haunted\\nhero cat\\ngoal survive 30\\ngroup 1 ghost fall hurt 1\\ngroup 2 ghost chase hurt 1\\ngroup 3 bat wander heal 1\\ngroup 4 skull drift hurt 9",
    ]) {
      assert.ok(await accepts(all, lines), lines);
      edit(game, answerSettings(lines));
    }
    for (const [wrong, why] of [
      [written.replace("title Rock Rally\\n", ""), "a new game has a title"],
      [written.replace("goal score 15\\n", ""), "a new game has a goal"],
      [written.replace("\\ngroup 1 asteroid fall hurt 4\\ngroup 2 star drift point 3", ""), "a new game has a board"],
      [written.replace("hero rocket\\n", "hero rocket\\npace 3\\n"), "the blank's pace is no setting to write"],
      [written.replace("blaster on\\n", "blaster on\\ncontrols sideways\\n"), "settings come in the game's order"],
      [written.replace("group 2 star drift point 3", "group 3 star drift point 3"), "groups take the next number"],
      [written + "\\ngroup 3 bat wander hurt 1\\ngroup 4 bee fall hurt 1\\ngroup 5 fly drift hurt 1", "a board holds four groups"],
      ["clear", "a new game has settings after clear"],
    ]) assert.equal(await accepts(all, wrong), false, why);
    // A new game cannot be written unplayable: a score goal comes with
    // something that earns points.
    for (const unplayable of [
      "clear\\ntitle Cat Nap\\ntheme night\\nhero cat\\ngoal score 10\\ngroup 1 ghost fall hurt 1\\ngroup 2 ghost fall hurt 1",
      "clear\\ntitle Cat Nap\\ntheme night\\nhero cat\\ngoal score 10\\ngroup 1 heart fall heal 1",
      "clear\\ntitle Boo\\ntheme night\\nhero cat\\nblaster on\\ngoal score 10\\ngroup 1 heart fall heal 1",
    ]) {
      assert.equal(await accepts(all, unplayable), false, unplayable);
      assert.throws(() => edit(game, unplayable), /Nothing gives points/);
    }
    assert.ok(await accepts(all, "clear\\ntitle Boo\\ntheme night\\nhero cat\\nblaster on\\ngoal score 10\\ngroup 1 heart fall heal 1\\ngroup 2 ghost fall hurt 3"));
  `);
});

test("Qwen reads the request and the game, and the grammar admits what any reading of the request needs", () => {
  return probed(harness + `
    const game = edit(starter, "group 2 shark chase point 3");
    const request = editRequest("Make the stars worth points and the sharks dangerous", game);
    assert.equal(request.user, "Game:\\n" + describe(game) + "\\nRequest: Make the stars worth points and the sharks dangerous");
    assert.equal(request.grammar, grammar(game));
    for (const setting of ["change", "new group", "theme", "hero", "pace", "goal score N", "remove group N", "COUNT is 1-9"]) assert.ok(request.system.includes(setting), setting);
    // A request in words a list of keywords never saw still has its answer.
    for (const [said, lines] of [
      ["Make the stars worth points and the sharks dangerous", "change group 2\\ngroup 2 hurt"],
      ["I don't want sharks anymore", "change group 2\\nremove group 2"],
      ["Swap the sharks for crabs that give points", "change group 2\\ngroup 2 crab"],
      ["Make the last group faster", "change pace\\npace 4"],
      ["Make a reef game where I am a fish, with stars but no sharks", "clear\\ntitle Fin Run\\ntheme reef\\nhero fish\\ngoal score 12\\ngroup 1 star drift point 4"],
      ["Make a reef game where my fish collects shells and avoids crabs, without any bombs. Win at twenty points.",
        "clear\\ntitle Shell Hunt\\ntheme reef\\nhero fish\\ngoal score 20\\ngroup 1 shell drift point 4\\ngroup 2 crab patrol hurt 2"],
    ]) assert.ok(await accepts(grammar(game), lines), said);
  `);
});
