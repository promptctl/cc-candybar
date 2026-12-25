import { execFileSync } from "node:child_process";

test("each project's checks judge the saved page, from its starter through partial progress to solved", () => {
  // The downloadable service runs as native ESM under Node, as in the kit.
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { Service } from "./examples/plugins/service/app.mjs";
    import { projects, savedProject, starter } from "./examples/plugins/service/projects.mjs";
    import { solved } from "./test/helpers/solved-projects.mjs";

    const byId = Object.fromEntries(projects.map((project) => [project.id, project]));
    const judge = (id, html) => new Service(byId[id], { ...starter(byId[id]), "index.html": html, "arcade.js": "" });
    const passing = (service) => service.results.filter((test) => test.passed).map((test) => test.name);
    const failing = (service) => service.results.filter((test) => !test.passed).map((test) => test.name);

    assert.deepEqual(Object.keys(solved).sort(), projects.map((project) => project.id).sort(), "every project has a solved page");
    for (const id of Object.keys(solved)) {
      const project = byId[id];
      assert.ok(project.level && project.goal && project.brief && project.request, id + " explains itself");
      const begun = judge(id, project.home);
      assert.equal(begun.state, "running", id);
      assert.ok(failing(begun).length > 0, id + " starts with work to do");
      const done = judge(id, solved[id]);
      assert.deepEqual(failing(done), [], id);
      assert.equal(done.probe().split(" ")[0], "200", id);
      assert.equal(savedProject(starter(project)["project.json"]), project);
    }

    // Progress counts what is saved, one goal at a time.
    const named = judge("hatchery", byId.hatchery.home.replace("Unnamed egg", "Pip"));
    assert.deepEqual(passing(named), ["Server can start", "Creature has a name", "GET /health returns 200"]);
    const unhatched = judge("hatchery", solved.hatchery.replace("<details>", "<div>").replace("</details>", "</div>"));
    assert.deepEqual(failing(unhatched), ["Hatching the egg reveals the creature"]);

    const firstStop = judge("ghost-line", byId["ghost-line"].home.replace("<li>Hollow Hill</li>\\n    <li>Fogmoor</li>\\n    <li>Wraith End</li>\\n    <li>Lantern Quay</li>", "<li>Lantern Quay</li>\\n    <li>Fogmoor</li>\\n    <li>Wraith End</li>\\n    <li>Hollow Hill</li>"));
    assert.deepEqual(failing(firstStop), ["Hollow Hill comes straight after Lantern Quay", "Last stop is Wraith End"]);
    // Each clue holds only when every stop it names is on the route.
    const noQuay = judge("ghost-line", solved["ghost-line"].replace("<li>Lantern Quay</li>", ""));
    assert.deepEqual(failing(noQuay), ["Route lists each of the 4 stops once", "Train leaves from Lantern Quay", "Hollow Hill comes straight after Lantern Quay"]);
    // The route is the first #route list, as the browser's getElementById finds it.
    const second = judge("ghost-line", solved["ghost-line"].replace("</body>", '<ol id="route"><li>Fogmoor</li></ol></body>'));
    assert.deepEqual(failing(second), []);
    const parked = judge("ghost-line", solved["ghost-line"].replace(/<details>[^]*<\\/details>/, ""));
    assert.deepEqual(failing(parked), ["Train can be dispatched"]);

    const echoed = judge("time-loop", solved["time-loop"].replace(/(<p id="ending-right">)[^<]*/, "$1Sunlight pours in. The loop breaks, and for the first time in years it is morning."));
    assert.deepEqual(failing(echoed), ["Right door has its own ending"]);
    // A label that wraps its radio names it as well as one that points at it.
    const wrapped = judge("time-loop", solved["time-loop"]
      .replace('<input type="radio" name="door" id="left">\\n    <label for="left">Open the left door</label>', '<label><input type="radio" name="door" id="left"> Open the left door</label>'));
    assert.deepEqual(failing(wrapped), []);
    // Unnamed radios are each their own group, so a reader could tick both.
    const unnamed = judge("time-loop", solved["time-loop"].replaceAll(' name="door"', ""));
    assert.deepEqual(failing(unnamed), ["Reader chooses between the left and right doors"]);
    // HTML matches an input's type without regard to case.
    const shouted = judge("time-loop", solved["time-loop"].replaceAll('type="radio"', 'type="RADIO"').replace('type="reset"', 'type="Reset"'));
    assert.deepEqual(failing(shouted), []);
    const outside = judge("time-loop", solved["time-loop"].replace('    <button type="reset">Replay the loop</button>\\n  </form>', "  </form>\\n  <button type=\\"reset\\">Replay the loop</button>"));
    assert.deepEqual(failing(outside), ["Reader can replay the loop"]);

    // The shell's colour is the last one declared, a style attribute's
    // over the stylesheet's, and a comment declares nothing.
    const commented = judge("hatchery", solved.hatchery.replace("--spots: gold;", "--spots: gold; /* --shell: #f4e9d8; */"));
    assert.deepEqual(failing(commented), []);
    const restyled = judge("hatchery", byId.hatchery.home.replace('<body lang="en">', '<body lang="en" style="--shell: teal">'));
    assert.ok(passing(restyled).includes("Shell has its own colour"));

    // Box Office's link opens the box office only if the server serves it.
    const booked = judge("box-office", solved["box-office"]);
    assert.equal(booked.get("/tickets").status, 200);
    assert.deepEqual(failing(judge("box-office", byId["box-office"].home)), ["Ticket link opens the box office", "GET /health returns 200"]);

    // Only a project's own pages are routes. Box Office keeps its box office.
    assert.equal(judge("hatchery", solved.hatchery).get("/tickets").status, 404);
    assert.match(judge("hatchery", solved.hatchery).control("logs"), /^startup.log\\nINFO  Project · Hatchery \\(hatchery\\)\\n/);
    assert.match(judge("hatchery", solved.hatchery).control("server"), /GET \\/\\nGET \\/poster.css\\nGET \\/health/);
    assert.equal(new Service(byId["box-office"], { "index.html": byId["box-office"].home, "poster.css": "" }).get("/tickets").status, 200);

    // The Arcade's page carries its game. A game that does not load is a
    // startup error naming what is wrong, with no game to check, and the
    // player is the Arcade's route alone.
    const arcade = byId.arcade;
    const broken = judge("arcade", arcade.home.replace("pace 3", "pace 9"));
    assert.equal(broken.state, "failed");
    assert.match(broken.control("logs"), /ERROR Game data · Pace must be a whole number from 1 to 5, not "9"\./);
    assert.deepEqual(broken.results.map((test) => test.name), ["Server can start", "GET /health returns 200"]);
    const missing = judge("arcade", arcade.home.replace('type="text/plain"', 'type="text/x-game"'));
    assert.match(missing.control("logs"), /ERROR Game data · The page carries no game: no text.plain script with id "game"\./);
    // A data block's type reads as a browser reads it, trimmed and in any case.
    assert.equal(judge("arcade", arcade.home.replace('type="text/plain"', 'type=" Text/Plain "')).state, "running");
    const player = new Service(arcade, { ...starter(arcade), "arcade.js": "/* player */" }).get("/arcade.js");
    assert.deepEqual(player, { status: 200, type: "text/javascript", body: "/* player */" });
    assert.equal(judge("hatchery", solved.hatchery).get("/arcade.js").status, 404);
    assert.throws(() => new Service(arcade, starter(arcade)), /The project has no saved arcade.js/);
    assert.deepEqual(failing(judge("arcade", arcade.home)), ["Something puts the player at risk"]);
    assert.deepEqual(failing(judge("arcade", arcade.home.replace("blaster off", "blaster on").replace("star drift point", "asteroid fall hurt"))), []);

    assert.throws(() => savedProject('{"project":"zoo"}'), /unknown project "zoo".*box-office, hatchery, ghost-line, time-loop/);
    for (const broken of [undefined, "", "null", "{"])
      assert.throws(() => savedProject(broken), /project.json must hold .*box-office, hatchery/, String(broken));
  `], { stdio: "pipe" });
});
