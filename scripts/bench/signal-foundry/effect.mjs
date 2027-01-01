// [LAW:effects-at-boundaries] The benchmark's external receiver records the
// actual dispatch request before acknowledging it to the measured host.
export async function receiveEffect(request, response, record) {
  try {
    if (request.method !== "POST") throw Error("expected a dispatch request");
    let body = "";
    for await (const chunk of request) body += chunk;
    const { input, routeId, name } = JSON.parse(body);
    if (!Number.isSafeInteger(input) || typeof routeId !== "string" ||
        typeof name !== "string") throw Error("invalid dispatch request");
    const effect = { input, routeId, name };
    record(effect);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(effect));
  } catch {
    response.writeHead(400);
    response.end();
  }
}
