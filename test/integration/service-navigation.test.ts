import { execFileSync } from "node:child_process";

test("service navigation preserves locations while responses use the pathname", () => {
  // The downloadable service runs as native ESM under Node.
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { route, Service } from "./examples/plugins/service/app.mjs";
    import { projects } from "./examples/plugins/service/projects.mjs";
    const boxOffice = projects.find((project) => project.id === "box-office");

    const app = new Service(boxOffice, "<button>Tap me</button>", "", "", { "app.js": "alert(1)" });
    assert.equal(app.get("/").body, "<button>Tap me</button>");
    assert.equal(app.get("/app.js").body, "alert(1)");
    assert.equal(app.get("/health").status, 503);
    assert.equal(app.results.some(test => !test.passed), true);

    const location = route("./tickets?seat=4#pay");
    assert.equal(location, "/tickets?seat=4#pay");
    assert.equal(route("#details", location), "/tickets?seat=4#details");
    assert.equal(route("?seat=5", location), "/tickets?seat=5");
    assert.equal(route("../", location), "/");

    const service = new Service(
      boxOffice,
      '<h1>Afterglow</h1><a id="box-office" href="./tickets?seat=4#pay">Tickets</a>',
      "",
    );
    assert.ok(service.results.every(test => test.passed));
    assert.equal(service.get(location).status, 200);
    assert.match(service.get(location).body, /Box office open/);
    assert.equal(service.get("/health?check=1").status, 200);
    assert.equal(service.probes, 2);
    assert.ok(service.recent().includes("GET /tickets?seat=4 → 200"));
    assert.equal(service.get("/missing?seat=4#pay").status, 404);
    for (let i=0; i<15; i++) service.probe();
    assert.equal(service.probes, 17);
    assert.deepEqual(service.recent().split("\\n"), [
      "GET /health → 200",
      "GET /tickets?seat=4 → 200 × 2",
      "GET /health?check=1 → 200",
      "GET /missing?seat=4 → 404",
      "GET /health → 200 × 15",
    ]);
  `], { stdio: "pipe" });
});
