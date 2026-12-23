import { execFileSync } from "node:child_process";

test("each project's checks judge the saved page, from its starter through partial progress to solved", () => {
  // The downloadable service runs as native ESM under Node, as in the kit.
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { Service } from "./examples/plugins/service/app.mjs";
    import { projects, savedProject, starter } from "./examples/plugins/service/projects.mjs";
    import { solved } from "./test/helpers/solved-projects.mjs";

    const byId = Object.fromEntries(projects.map((project) => [project.id, project]));
    const judge = (id, html) => new Service(byId[id], html, byId[id].styles);
    const passing = (service) => service.results.filter((test) => test.passed).map((test) => test.name);
    const failing = (service) => service.results.filter((test) => !test.passed).map((test) => test.name);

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
    // A model that returns the document twice leaves two routes, and
    // neither copy alone is the route the page shows.
    const twice = judge("ghost-line", solved["ghost-line"] + solved["ghost-line"]);
    assert.ok(failing(twice).includes("Route lists each of the four stops once"));
    const parked = judge("ghost-line", solved["ghost-line"].replace(/<details>[^]*<\\/details>/, ""));
    assert.deepEqual(failing(parked), ["Train can be dispatched"]);

    const echoed = judge("time-loop", solved["time-loop"].replace(/(<p id="ending-right">)[^<]*/, "$1Sunlight pours in. The loop breaks, and for the first time in years it is morning."));
    assert.deepEqual(failing(echoed), ["Right door has its own ending"]);
    const outside = judge("time-loop", solved["time-loop"].replace('    <button type="reset">Replay the loop</button>\\n  </form>', "  </form>\\n  <button type=\\"reset\\">Replay the loop</button>"));
    assert.deepEqual(failing(outside), ["Reader can replay the loop"]);

    // Only a project's own pages are routes. Box Office keeps its box office.
    assert.equal(judge("hatchery", solved.hatchery).get("/tickets").status, 404);
    assert.match(judge("hatchery", solved.hatchery).control("server"), /GET \\/\\nGET \\/poster.css\\nGET \\/health/);
    assert.equal(new Service(byId["box-office"], byId["box-office"].home, "").get("/tickets").status, 200);

    assert.throws(() => savedProject('{"project":"zoo"}'), /unknown project "zoo".*box-office, hatchery, ghost-line, time-loop/);
  `], { stdio: "pipe" });
});
