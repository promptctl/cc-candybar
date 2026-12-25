import { execFileSync } from "node:child_process";

test("service navigation preserves locations while responses use the pathname", () => {
  // The downloadable service runs as native ESM under Node.
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { route, Service } from "./examples/plugins/service/app.mjs";
    import { parsePage } from "./examples/plugins/service/html.mjs";
    import { projects } from "./examples/plugins/service/projects.mjs";
    const boxOffice = projects.find((project) => project.id === "box-office");

    for (const href of ["poster.css", "./poster.css", "/poster.css", "poster.css?v=1"]) {
      const page = '<!doctype html><link rel=" STYLESHEET " href="' + href + '"><body>ok</body>';
      assert.equal(parsePage(page).source, page, href);
    }
    assert.throws(() => parsePage('<!doctype html><link rel="stylesheet" href="https://example.org/poster.css"><body>ok</body>'), /complete HTML page/);
    assert.throws(() => parsePage('<!doctype html><link rel="stylesheet" href="https://afterglow.local/poster.css"><body>ok</body>'), /complete HTML page/);
    assert.throws(() => parsePage('<!doctype html><link rel="stylesheet" href="//afterglow.local/poster.css"><body>ok</body>'), /complete HTML page/);
    assert.throws(() => parsePage('<!doctype html><link rel="stylesheet" href="/\t/afterglow.local/poster.css"><body>ok</body>'), /complete HTML page/);
    assert.throws(() => parsePage('<!doctype html><link rel="stylesheet" href="poster.css"><body>unfinished'), /complete HTML page/);
    // A second document merges into the first body, so it is refused, in
    // the shapes a model appends one: straight after, or on later lines.
    for (const { id, home } of projects)
      for (const doubled of [home + home, home + "\\n\\n" + home, home.replace("</body>", "</body></html>") + "\\n" + home])
        assert.throws(() => parsePage(doubled), /more than one HTML document/, id);
    // The same text inside a comment, a script, a title, an attribute or
    // template content is no doctype.
    for (const quoted of ["<!-- <!doctype html> -->", "<script>'<!doctype html>'</script>", '<p title="<!doctype html>">x</p>', '<template><p title="<!doctype html>">x</p></template>']) {
      const page = boxOffice.home.replace("<h1>", quoted + "<h1>");
      assert.equal(parsePage(page).source, page, quoted);
    }
    const titled = boxOffice.home.replace("<title>", "<title><!doctype html> ");
    assert.equal(parsePage(titled).source, titled);

    const location = route("./tickets?seat=4#pay");
    assert.equal(location, "/tickets?seat=4#pay");
    assert.equal(route("#details", location), "/tickets?seat=4#details");
    assert.equal(route("?seat=5", location), "/tickets?seat=5");
    assert.equal(route("../", location), "/");

    const service = new Service(boxOffice, {
      "index.html": '<h1>Afterglow</h1><a id="box-office" href="./tickets?seat=4#pay">Tickets</a>',
      "poster.css": "",
    });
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
