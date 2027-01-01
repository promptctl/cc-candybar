import {
  metalCanvas,
  type CanvasHost,
} from "../../src/window-app/metal-canvas";

function surface() {
  const canvas = {
    width: 400,
    height: 120,
    getBoundingClientRect: () => ({
      left: 0,
      top: -20,
      width: 200,
      height: 60,
    }),
  };
  const readPixels = jest.fn((pixels: Uint8Array) => {
    pixels.fill(128);
    return true;
  });
  return { canvas, readPixels };
}

test("a scrolled panel transfers the original pixel buffer and retires on refusal", async () => {
  const display = surface();
  const postMessage = jest
    .fn<
      ReturnType<CanvasHost["postMessage"]>,
      Parameters<CanvasHost["postMessage"]>
    >()
    .mockResolvedValueOnce("first")
    .mockResolvedValue(null);
  const fetch = jest
    .fn()
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: false });
  const presentation = metalCanvas({ fetch }, { postMessage }, display);
  await Promise.resolve();
  const draw = presentation.submit();
  expect(display.readPixels).toHaveBeenCalledTimes(1);
  expect(await draw).toBe(true);
  const [url, options] = fetch.mock.calls[0]!;
  expect(url).toBe("candybar-frame://panel/first/400/120/0/-20/200/60");
  expect(options.method).toBe("POST");
  expect(options.body.byteLength).toBe(400 * 120 * 4);
  expect(options.body[0]).toBe(128);
  expect(await presentation.submit()).toBe(false);
  presentation.dispose();
  expect(postMessage.mock.calls).toEqual([
    [{ width: 400, height: 120, canDrain: 1 }],
    [{ end: "first" }],
  ]);
});

test.each([
  { grant: "legacy", drains: false },
  { grant: { token: "current" }, drains: true },
])(
  "only a helper granting the drain capability receives the request",
  async ({ grant, drains }) => {
    const postMessage = jest
      .fn()
      .mockResolvedValueOnce(grant)
      .mockResolvedValue(null);
    const fetch = jest.fn().mockResolvedValue({ ok: true });
    const presentation = metalCanvas({ fetch }, { postMessage }, surface());
    await Promise.resolve();
    expect(await presentation.submit()).toBe(true);
    await presentation.drain();
    if (drains)
      expect(postMessage).toHaveBeenLastCalledWith({ drain: "current" });
    else expect(postMessage).toHaveBeenCalledTimes(1);
  },
);

test("a late grant releases its own surface after a replacement starts", async () => {
  const display = surface();
  const grant = Promise.withResolvers<string>();
  const postMessage = jest
    .fn()
    .mockReturnValueOnce(grant.promise)
    .mockResolvedValueOnce("new")
    .mockResolvedValue(null);
  const fetch = jest.fn().mockResolvedValue({ ok: true });
  const first = metalCanvas({ fetch }, { postMessage }, display);
  first.dispose();
  const second = metalCanvas({ fetch }, { postMessage }, display);
  grant.resolve("old");
  await Promise.resolve();
  expect(postMessage).toHaveBeenLastCalledWith({ end: "old" });
  await second.submit();
  expect(fetch.mock.calls[0]![0]).toContain("/new/");
  second.dispose();
  expect(postMessage).toHaveBeenLastCalledWith({ end: "new" });
});
