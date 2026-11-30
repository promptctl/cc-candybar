test("one refused cleanup still waits for its peers", () => {
  const handle = setInterval(function releasedByFixture() {}, 60000);
  releaseTestFixture("the refusing fixture", async () => {
    throw new Error("fixture release refused");
  });
  releaseTestFixture("the feed's interval", async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    clearInterval(handle);
  });
});
