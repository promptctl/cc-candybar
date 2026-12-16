import { execFileSync } from "node:child_process";

test("service navigation preserves locations while responses use the pathname", () => {
  // The downloadable service runs as native ESM under Node.
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { route, Service } from "./examples/plugins/service/app.mjs";
    import { isCompletePage } from "./examples/plugins/service/html.mjs";

    for (const href of ["poster.css", "./poster.css", "/poster.css", "poster.css?v=1"]) {
      const page = '<!doctype html><link rel="stylesheet" href="' + href + '"><body>ok</body>';
      assert.equal(isCompletePage(page), true, href);
    }
    assert.equal(isCompletePage('<!doctype html><link rel="stylesheet" href="https://example.org/poster.css"><body>ok</body>'), false);

    const location = route("./tickets?seat=4#pay");
    assert.equal(location, "/tickets?seat=4#pay");
    assert.equal(route("#details", location), "/tickets?seat=4#details");
    assert.equal(route("?seat=5", location), "/tickets?seat=5");
    assert.equal(route("../", location), "/");

    const service = new Service(
      '<h1>Afterglow</h1><a id="box-office" href="./tickets?seat=4#pay">Tickets</a>',
      "",
    );
    assert.equal(service.app.href, location);
    assert.ok(service.results.every(test => test.passed));
    assert.equal(service.get(location).status, 200);
    assert.match(service.get(location).body, /Box office open/);
    assert.equal(service.get("/health?check=1").status, 200);
    assert.equal(service.probes, 2);
    assert.ok(service.recent().includes("GET /tickets?seat=4 → 200"));
    assert.equal(service.get("/missing?seat=4#pay").status, 404);
  `], { stdio: "pipe" });
});
