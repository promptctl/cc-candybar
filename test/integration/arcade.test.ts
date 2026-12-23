import { probed } from "../helpers/pages-site";

jest.setTimeout(60_000);

// The game language runs as native ESM under Node, as it does in the kit, and
// Qwen's grammar is checked by WebLLM's own matcher.
const harness = `
  import assert from "node:assert/strict";
  import { tsImport } from "tsx/esm/api";
  import { accepts } from "./test/helpers/web-llm-grammar.mjs";
  import { compile, describe, edit, parseGame } from "./examples/plugins/service/arcade.mjs";
  const { editRequest, grammar, parts, scope } = await tsImport("./site/game/intent.ts", import.meta.url);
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
    // Removing a group renumbers the ones after it.
    assert.deepEqual(edit(two, "goal survive 20\\ngroup 2 heal\\nremove group 1").groups, [{ sprite: "asteroid", move: "fall", contact: "heal", count: 4 }]);
    // A later line sees what earlier lines did, and clear starts from nothing.
    assert.deepEqual(edit(starter, "clear\\ngoal survive 20\\ngroup 1 ghost chase hurt 2").groups, [{ sprite: "ghost", move: "chase", contact: "hurt", count: 2 }]);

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

test("Qwen's grammar admits only lines that change the game, each setting once and in the game's order", () => {
  return probed(harness + `
    // A request that reaches every part and names no value.
    const open = { fresh: false, parts, themes: [], moves: [], heroes: [], sprites: [], move: {}, contact: {}, count: {}, removing: false, replacing: false };
    const game = edit(starter, "group 2 asteroid fall hurt 4");
    const all = grammar(open, game).grammar;
    for (const lines of [
      "pace 5", "title Reef Run!", "group 1 6", "group 2 shark", "group 2 chase heal 2", "group 3 bat wander hurt 3",
      "goal survive 45", "blaster on\\ngroup 2 9", "theme reef\\nhero dragon\\ncontrols sideways",
      "theme reef\\npace 1\\nlives 5\\ngoal score 20\\ngroup 1 chase\\ngroup 2 point\\ngroup 3 coin still point 2",
    ]) {
      assert.ok(await accepts(all, lines), lines);
      assert.notEqual(describe(edit(game, lines)), describe(game), lines);
    }
    // A line the game already has changes nothing, so Qwen cannot write it:
    // copying the game it was shown is not an answer.
    for (const line of describe(game).split("\\n").filter((line) => !line.startsWith("title ")))
      assert.equal(await accepts(all, line), false, line);
    for (const lines of ["group 1 star", "group 2 fall", "group 1 point 4", "pace 4\\npace 3", "group 2 chase\\npace 5", "group 2 chase\\ngroup 1 chase"])
      assert.equal(await accepts(all, lines), false, lines);
    for (const lines of [
      "pace 6", "lives 0", "hero unicorn", "goal score 100", "goal survive 4", "group 4 bat wander hurt 3",
      "group 3 bat", "remove group 3", "group 1 bat bat", "title <b>", "clear", "Pace 5", "dance",
    ]) {
      assert.equal(await accepts(all, lines), false, lines);
      assert.throws(() => edit(game, lines), Error, lines);
    }
    // Formatting the parser forgives is still no line Qwen may write.
    for (const lines of ["", "pace 5\\n", " pace 5", "pace  5"]) assert.equal(await accepts(all, lines), false, JSON.stringify(lines));
    // Removals come from the last group back, so each number names the group
    // it named in the game Qwen was shown, and nothing else changes.
    const removing = grammar({ ...open, removing: true }, game).grammar;
    assert.ok(await accepts(removing, "remove group 2\\nremove group 1"));
    for (const lines of ["remove group 1\\nremove group 2", "group 2 chase", "remove group 3"])
      assert.equal(await accepts(removing, lines), false, lines);
    // The grammar is the shape of a change. Whether the game still works is
    // the game's check, after the whole change.
    assert.ok(await accepts(removing, "remove group 1"));
    assert.throws(() => edit(game, "remove group 1"), /Nothing gives points/);
    // A full board has no next group.
    const full = grammar(open, edit(game, "group 3 bat wander hurt 2\\ngroup 4 coin still point 2")).grammar;
    assert.equal(await accepts(full, "group 5 bee patrol hurt 1"), false);
    assert.ok(await accepts(full, "group 4 bee"));
  `);
});

test("a request reaches only the settings it names, with the values it names", () => {
  return probed(harness + `
    const game = edit(starter, "group 2 shark chase hurt 3");
    const reach = (request) => scope(request).parts;
    const writes = async (request, lines, on = game) => accepts(grammar(scope(request), on).grammar, lines);

    assert.deepEqual(reach("Make the sharks faster"), ["pace", "groups"]);
    for (const lines of ["pace 4", "group 2 5", "pace 5\\ngroup 2 wander"]) assert.ok(await writes("Make the sharks faster", lines), lines);
    for (const lines of ["pace 2", "group 1 chase", "group 2 star", "theme space", "title Fast", "hero shark", "lives 5"])
      assert.equal(await writes("Make the sharks faster", lines), false, lines);

    // A sprite, movement, count, contact or number the request names is the
    // only one it can write.
    assert.ok(await writes("Remove the stars", "remove group 1"));
    for (const lines of ["remove group 2", "group 1 chase"]) assert.equal(await writes("Remove the stars", lines), false, lines);
    assert.ok(await writes("Add three hearts that heal me", "group 3 heart drift heal 3"));
    for (const lines of ["group 3 heart drift heal 2", "group 3 heart drift point 3", "group 3 bat drift heal 3", "group 1 heal"])
      assert.equal(await writes("Add three hearts that heal me", lines), false, lines);
    // A named sprite the board lacks takes a group's place when the request
    // says so, and arrives as a new group otherwise.
    assert.ok(await writes("Turn the stars into coins", "group 1 coin"));
    for (const lines of ["group 1 bat", "group 1 coin\\ngroup 3 coin drift point 2", "group 3 coin drift point 2"])
      assert.equal(await writes("Turn the stars into coins", lines), false, lines);
    assert.ok(await writes("Add coins and make the stars chase me", "group 1 chase\\ngroup 3 coin drift point 2"));
    assert.equal(await writes("Add coins and make the stars chase me", "group 1 coin"), false);
    assert.deepEqual(scope("I am a penguin dodging snowmen and mice").sprites, ["snowman", "mouse"]);
    assert.deepEqual([scope("Add coins and make the stars chase me").move, scope("Add coins and make the stars chase me").moves], [{ star: "chase" }, []]);
    assert.deepEqual(scope("Make everything wander").moves, ["wander"]);
    assert.ok(await writes("Make everything wander", "group 1 wander\\ngroup 2 wander"));
    assert.equal(await writes("Make everything wander", "group 1 fall"), false);
    // A group's field the request names is the only one it changes.
    assert.ok(await writes("Make the sharks wander", "group 2 wander"));
    for (const lines of ["group 2 fall", "group 2 wander 5", "group 2 5"]) assert.equal(await writes("Make the sharks wander", lines), false, lines);
    assert.equal(editRequest("Make the sharks chase me", game).refusal, "The game already has everything this request asks for.");
    assert.ok(await writes("Add two crabs that give points", "group 3 crab drift point 2"));
    assert.equal(await writes("Add two crabs that give points", "group 3 crab drift hurt 2"), false);
    assert.ok(await writes("Give me 5 lives", "lives 5"));
    assert.equal(await writes("Give me 5 lives", "lives 4"), false);
    assert.ok(await writes("Add more sharks", "group 2 5"));
    assert.equal(await writes("Add more sharks", "group 2 2"), false);

    // A request the game cannot take is answered without asking Qwen.
    const full = edit(game, "group 3 bat wander hurt 2\\ngroup 4 coin still point 2");
    assert.deepEqual(editRequest("Add three hearts that heal me", full).refusal, "The board already has 4 groups, the most it holds. Ask to remove one first.");
    assert.equal(editRequest("Remove the ghosts", game).refusal, "The game has no ghost to remove.");
    assert.equal(editRequest("Give me 3 lives", game).refusal, "The game already has everything this request asks for.");

    // A quoted name is the only title the request can set.
    assert.deepEqual([scope("Call it “Reef Run”").parts, scope("Call it “Reef Run”").title], [["title"], "Reef Run"]);
    assert.ok(await writes("Call it “Reef Run”", "title Reef Run"));
    assert.equal(await writes("Call it “Reef Run”", "title Star Catch"), false);
    // An apostrophe quotes nothing.
    assert.equal(scope("I'm a dragon and it's night").title, undefined);
    assert.deepEqual(scope("I'm a dragon and it's night").heroes, ["dragon"]);
    assert.deepEqual(scope("my rocket should be a ufo").heroes, ["rocket", "ufo"]);

    // A request that names nothing may change anything but the title.
    assert.deepEqual(reach("Make it different"), parts.filter((part) => part !== "title"));
    // Harder is faster with fewer lives, and easier the reverse.
    assert.deepEqual(reach("Make it harder"), ["pace", "lives"]);
    assert.ok(await writes("Make it harder", "pace 4\\nlives 2"));
    for (const lines of ["pace 2", "lives 4"]) assert.equal(await writes("Make it harder", lines), false, lines);
    assert.ok(await writes("Make it easier", "pace 1\\nlives 5"));
    assert.equal(await writes("Make it easier", "pace 5"), false);
    assert.equal(scope("Make the game harder").fresh, false);

    // A new game is written whole, in the game's order, from what the
    // request names: one group for each sprite in the order it names them.
    const request = "Make a space game where my rocket shoots asteroids and collects stars. Win at 15 points.";
    assert.equal(scope(request).fresh, true);
    const written = "clear\\ntitle Rock Rally\\ntheme space\\nhero rocket\\nblaster on\\ngoal score 15\\ngroup 1 asteroid fall hurt 4\\ngroup 2 star drift point 3";
    assert.ok(await writes(request, written));
    assert.deepEqual(edit(game, written).groups.map((group) => group.sprite), ["asteroid", "star"]);
    for (const [wrong, why] of [
      [written.replace("asteroid fall hurt", "asteroid fall point"), "asteroids it shoots hurt"],
      [written.replace("star drift point", "star drift hurt"), "stars it collects give points"],
      [written.replace("goal score 15", "goal score 10"), "it wins at 15 points"],
      [written.replace("theme space", "theme reef"), "it is a space game"],
      [written.replace("hero rocket", "hero ufo"), "the player is its rocket"],
      [written.replace("title Rock Rally\\n", ""), "a new game has a title"],
      [written.replace("group 1 asteroid fall hurt 4\\ngroup 2 star drift point 3", "group 1 star drift point 3\\ngroup 2 asteroid fall hurt 4"), "groups follow the request"],
      ["clear", "a new game has settings after clear"],
      ["theme space", "a new game starts from a cleared board"],
    ]) assert.equal(await writes(request, wrong), false, why);
    // A new game cannot be written unplayable: a score goal comes with
    // something that gives points.
    const cat = "Make a game where I am a cat";
    assert.ok(await writes(cat, "clear\\ntitle Cat Nap\\ntheme night\\nhero cat\\ngoal score 10\\ngroup 1 mouse wander hurt 2\\ngroup 2 cheese still point 3"));
    for (const unplayable of [
      "clear\\ntitle Cat Nap\\ntheme night\\nhero cat\\ngoal score 10\\ngroup 1 ghost fall hurt 1\\ngroup 2 ghost fall hurt 1",
      "clear\\ntitle Cat Nap\\ntheme night\\nhero cat\\ngoal score 10\\ngroup 1 heart fall heal 1",
    ]) {
      assert.equal(await writes(cat, unplayable), false, unplayable);
      assert.throws(() => edit(game, unplayable), /Nothing gives points/);
    }
    assert.ok(await writes(cat, "clear\\ntitle Cat Nap\\ntheme night\\nhero cat\\ngoal survive 30\\ngroup 1 ghost fall hurt 1"));
    assert.equal(await writes(cat, "clear\\ntitle 1\\ntheme night\\nhero cat\\ngoal survive 30\\ngroup 1 ghost fall hurt 1"), false, "an invented title is a name");
    // With the blaster on, shooting what hurts scores.
    assert.ok(await writes("Make a new game where I shoot ghosts", "clear\\ntitle Boo\\ntheme night\\nhero cat\\nblaster on\\ngoal score 10\\ngroup 1 ghost fall hurt 3"));
    assert.equal(await writes("Make a new game where I shoot ghosts", "clear\\ntitle Boo\\ntheme night\\nhero cat\\nblaster off\\ngoal score 10\\ngroup 1 ghost fall hurt 3"), false);
    assert.equal(editRequest("Make a new game where I dodge sharks. Win at 10 points.", game).refusal,
      "Nothing in this game would give points. Ask for something to collect, or for a blaster to shoot what hurts.");
    assert.deepEqual(scope("Make a haunted game where I am a ghost collecting candy").themes, ["haunted"]);
    assert.deepEqual(reach("Make the bats wander and add more candy"), ["groups"]);
    assert.deepEqual([reach("Make it a candy world"), scope("Make it a candy world").themes], [["theme"], ["candy"]]);
    assert.deepEqual(scope("Make a candy game where I collect candy").sprites, ["candy"]);
    const reef = "Make a new game in the reef where I am a fish dodging sharks for 30 seconds";
    assert.ok(await writes(reef, "clear\\ntitle Fin Run\\ntheme reef\\nhero fish\\ngoal survive 30\\ngroup 1 shark chase hurt 3"));
    assert.equal(await writes(reef, "clear\\ntitle Fin Run\\ntheme reef\\nhero fish\\ngoal score 30\\ngroup 1 shark chase hurt 3"), false);

    // Qwen reads the game's lines and the request, never the page.
    const { inference } = editRequest("Make the sharks faster", game);
    assert.equal(inference.user, "Game:\\n" + describe(game) + "\\nRequest: Make the sharks faster");
    assert.doesNotMatch(inference.system, /theme|title/);
    assert.equal(editRequest(request, game).inference.user, "Request: " + request);
  `);
});
