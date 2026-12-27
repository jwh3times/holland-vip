// @vitest-environment node
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { plainRequest } from "@/scripts/plain-request.mjs";

let close = () => {};
afterEach(() => close());

/** Starts a server on this machine and gives its address. */
async function serve(listener: RequestListener) {
  const server = createServer(listener);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  close = () => {
    server.closeAllConnections();
    server.close();
  };
  return new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/page`);
}

describe("plain request", () => {
  it("sends the navigation header as given, which fetch replaces", async () => {
    const url = await serve((request, response) => response.end(request.headers["sec-fetch-mode"]));
    const options = { headers: { "Sec-Fetch-Mode": "navigate" } };
    expect(await (await plainRequest(url, options)).text()).toBe("navigate");
  });

  it("answers with the status, headers and body", async () => {
    let asked: string | undefined;
    const url = await serve((request, response) => {
      asked = request.url;
      response.writeHead(404, { "X-Robots-Tag": ["noindex", "nofollow"] });
      response.end("<h1>Página</h1>");
    });
    const response = await plainRequest(url, {});
    expect(asked).toBe("/page");
    expect(response.status).toBe(404);
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(await response.text()).toBe("<h1>Página</h1>");
  });

  it("does not follow a redirect", async () => {
    const url = await serve((_, response) => response.writeHead(308, { Location: "/404" }).end());
    const response = await plainRequest(url, {});
    expect([response.status, response.headers.get("location")]).toEqual([308, "/404"]);
  });

  it.each([204, 304])("answers a %i, which has no body", async (status) => {
    const url = await serve((_, response) => response.writeHead(status).end());
    expect((await plainRequest(url, {})).status).toBe(status);
  });

  it("gives up when its signal does", async () => {
    const url = await serve(() => {});
    await expect(plainRequest(url, { signal: AbortSignal.timeout(50) })).rejects.toThrow();
  });

  it("fails when the connection breaks", async () => {
    const url = await serve((_, response) => {
      response.writeHead(200, { "Content-Length": "100" });
      response.write("part", () => response.destroy());
    });
    await expect(plainRequest(url, {})).rejects.toThrow();
  });
});
