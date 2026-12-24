import requests from "../../../bar-window-native/tests/direct-panel/requests.json";
import { panelProbes, parseProbeReply } from "../../helpers/direct-panel-probe";

test("the page owner is addressable without a child and transitions carry only their session", async () => {
  const sent: unknown[] = [];
  const client = panelProbes(async (request) => {
    sent.push(request);
    return { id: request.id, kind: "value", value: true };
  });
  await client.owner("alpha", "return marker");
  await client.show("alpha", { x: 40, y: 300, width: 640, height: 24 });
  await client.children();
  await client.acceptsInput("alpha");
  await client.blockPaint("alpha");
  await client.hide("alpha");
  await client.failChild("beta");
  await client.window();
  await client.hit(52.5, 312);
  expect(sent).toEqual(requests);
});

test("a missing child fails once and leaves its replacement intact", async () => {
  let attached = false;
  const client = panelProbes(async ({ id }) => {
    if (!attached) {
      attached = true;
      return parseProbeReply(JSON.stringify({ id, missing: true }));
    }
    attached = false;
    return { id, kind: "value", value: true };
  });
  await expect(client.failChild("alpha")).rejects.toThrow(/failChild alpha/);
  expect(attached).toBe(true);
});

test("a child's input refusal is a real answer and errors cannot acknowledge a write", async () => {
  const replies = [
    '{"id":"1","value":false}',
    '{"id":"2","error":"lost panel"}',
    '{"id":"2","value":true}',
  ];
  const client = panelProbes(async () => parseProbeReply(replies.shift()!));
  await expect(client.acceptsInput("alpha")).resolves.toBe(false);
  await expect(client.failChild("alpha")).rejects.toThrow("lost panel");
  await expect(client.failChild("alpha")).rejects.toThrow("Mismatched");
});
