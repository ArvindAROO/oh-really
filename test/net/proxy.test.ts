import { createServer as createHttpServer, request, type Server } from "node:http";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, afterAll, describe, expect, it } from "vitest";
import {
  type Lookup,
  type ProxyEvent,
  type RunningProxy,
  startProxy,
} from "../../src/net/proxy.js";

let echoPort: number;
let httpPort: number;
const servers: { close(): void }[] = [];

beforeAll(async () => {
  const echo = createServer((s) => s.pipe(s));
  const web: Server = createHttpServer((_req, res) => res.end("hello from upstream"));
  echoPort = await listen(echo);
  httpPort = await listen(web);
  servers.push(echo, web);
});
afterAll(() => servers.forEach((s) => s.close()));

let proxy: RunningProxy | undefined;
afterEach(async () => {
  await proxy?.close();
  proxy = undefined;
});

const TOKEN = "test-token";
const auth = `Basic ${Buffer.from(`oh-really:${TOKEN}`).toString("base64")}`;

function listen(server: {
  listen(port: number, host: string, cb: () => void): unknown;
  address(): unknown;
}) {
  return new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
  );
}

/** Send a raw CONNECT and return the status line plus the socket for further use. */
function rawConnect(
  target: string,
  headers: string,
  endpoint: { port: number } | { path: string },
) {
  return new Promise<{ status: string; socket: Socket }>((resolve, reject) => {
    const socket =
      "path" in endpoint ? connect(endpoint.path) : connect(endpoint.port, "127.0.0.1");
    socket.once("error", reject);
    socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${headers}\r\n`);
    socket.once("data", (chunk) =>
      resolve({ status: chunk.toString().split("\r\n")[0] ?? "", socket }),
    );
  });
}

async function start(allow: string[], events?: ProxyEvent[], listenOn?: { path: string }) {
  proxy = await startProxy({
    allow,
    token: TOKEN,
    listen: listenOn ?? { port: 0 },
    onEvent: (e) => events?.push(e),
  });
  return proxy;
}

describe("startProxy", () => {
  it("tunnels CONNECT to an allowed host", async () => {
    const p = await start([`127.0.0.1:${echoPort}`]);
    const { status, socket } = await rawConnect(
      `127.0.0.1:${echoPort}`,
      `Proxy-Authorization: ${auth}\r\n`,
      p.endpoint,
    );
    expect(status).toBe("HTTP/1.1 200 Connection Established");
    const echoed = new Promise<string>((r) => socket.once("data", (d) => r(d.toString())));
    socket.write("ping");
    expect(await echoed).toBe("ping");
    socket.destroy();
  });

  it("refuses CONNECT to a host that is not allowed, and reports it", async () => {
    const events: ProxyEvent[] = [];
    const p = await start(["api.anthropic.com"], events);
    const { status, socket } = await rawConnect(
      "telemetry.example.com:443",
      `Proxy-Authorization: ${auth}\r\n`,
      p.endpoint,
    );
    socket.destroy();
    expect(status).toBe("HTTP/1.1 403 Forbidden");
    expect(events).toEqual([{ host: "telemetry.example.com", port: 443, allowed: false }]);
  });

  it("with allowAll tunnels to any host and port (Linux --net open fallback)", async () => {
    const events: ProxyEvent[] = [];
    proxy = await startProxy({
      allow: [],
      allowAll: true,
      token: TOKEN,
      listen: { port: 0 },
      onEvent: (e) => events.push(e),
    });
    const { status, socket } = await rawConnect(
      `127.0.0.1:${echoPort}`,
      `Proxy-Authorization: ${auth}\r\n`,
      proxy.endpoint,
    );
    socket.destroy();
    expect(status).toBe("HTTP/1.1 200 Connection Established");
    expect(events).toEqual([{ host: "127.0.0.1", port: echoPort, allowed: true }]);
  });

  it("with allowAll still requires the per-run token", async () => {
    proxy = await startProxy({ allow: [], allowAll: true, token: TOKEN, listen: { port: 0 } });
    const { status, socket } = await rawConnect(`127.0.0.1:${echoPort}`, "", proxy.endpoint);
    socket.destroy();
    expect(status).toMatch(/^HTTP\/1\.1 407/);
  });

  describe("names that resolve to this machine or the local network (bug 13)", () => {
    const connectVia = async (
      target: string,
      opts: { allow?: string[]; allowAll?: boolean; lookup?: Lookup },
    ) => {
      const events: ProxyEvent[] = [];
      proxy = await startProxy({
        allow: opts.allow ?? [],
        ...(opts.allowAll ? { allowAll: true } : {}),
        ...(opts.lookup ? { lookup: opts.lookup } : {}),
        token: TOKEN,
        listen: { port: 0 },
        onEvent: (e) => events.push(e),
      });
      const { status, socket } = await rawConnect(
        target,
        `Proxy-Authorization: ${auth}\r\n`,
        proxy.endpoint,
      );
      socket.destroy();
      return { status, events };
    };
    const resolvesTo =
      (address: string): Lookup =>
      async () => [{ address, family: address.includes(":") ? 6 : 4 }];

    it("refuses an allowed name that resolves to loopback", async () => {
      const { status, events } = await connectVia(`localhost:${echoPort}`, {
        allow: [`localhost:${echoPort}`],
      });
      expect(status).toBe("HTTP/1.1 403 Forbidden");
      expect(events).toEqual([
        { host: "localhost", port: echoPort, allowed: false, reason: "local-address" },
      ]);
    });

    it.each(["10.0.0.5", "192.168.1.10", "169.254.169.254", "::1", "::ffff:127.0.0.1"])(
      "refuses an allowed name that resolves to %s (DNS rebinding)",
      async (address) => {
        const { status } = await connectVia("api.example.test:443", {
          allow: ["api.example.test"],
          lookup: resolvesTo(address),
        });
        expect(status).toBe("HTTP/1.1 403 Forbidden");
      },
    );

    it("still allows a local address that a rule names itself", async () => {
      const { status } = await connectVia(`127.0.0.1:${echoPort}`, {
        allow: [`127.0.0.1:${echoPort}`],
      });
      expect(status).toBe("HTTP/1.1 200 Connection Established");
    });

    it("connects to the address it checked, never resolving the name a second time", async () => {
      // The fake name only resolves through the injected lookup. If the proxy
      // looked it up again when connecting, the connection would fail.
      const { status } = await connectVia(`only-via-lookup.test:${echoPort}`, {
        allowAll: true,
        lookup: resolvesTo("127.0.0.1"),
      });
      expect(status).toBe("HTTP/1.1 200 Connection Established");
    });

    it("under --net open through the proxy, reaches localhost by design", async () => {
      const { status } = await connectVia(`localhost:${echoPort}`, { allowAll: true });
      expect(status).toBe("HTTP/1.1 200 Connection Established");
    });

    it("answers 502 when an allowed name cannot be resolved", async () => {
      const { status } = await connectVia("nowhere.test:443", {
        allow: ["nowhere.test"],
        lookup: async () => {
          throw new Error("ENOTFOUND");
        },
      });
      expect(status).toBe("HTTP/1.1 502 Bad Gateway");
    });

    it("applies to plain HTTP requests too", async () => {
      const events: ProxyEvent[] = [];
      proxy = await startProxy({
        allow: [`localhost:${httpPort}`],
        token: TOKEN,
        listen: { port: 0 },
        onEvent: (e) => events.push(e),
      });
      const port = "port" in proxy.endpoint ? proxy.endpoint.port : 0;
      const status = await new Promise<number>((resolve, reject) => {
        request(
          {
            host: "127.0.0.1",
            port,
            path: `http://localhost:${httpPort}/`,
            headers: { "proxy-authorization": auth },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        )
          .once("error", reject)
          .end();
      });
      expect(status).toBe(403);
      expect(events[0]?.reason).toBe("local-address");
    });
  });

  describe("unusual spellings of an IP address (bug 14)", () => {
    // Requests are normalised with the URL parser before any rule is checked,
    // so every spelling of 127.0.0.1 is the same address.
    it.each(["2130706433", "0x7f.1", "0177.0.0.1", "127.1", "[::ffff:127.0.0.1]", "[::1]"])(
      "%s does not slip past an allowlist of names",
      async (spelling) => {
        const events: ProxyEvent[] = [];
        proxy = await startProxy({
          allow: ["api.anthropic.com"],
          token: TOKEN,
          listen: { port: 0 },
          onEvent: (e) => events.push(e),
        });
        const { status, socket } = await rawConnect(
          `${spelling}:443`,
          `Proxy-Authorization: ${auth}\r\n`,
          proxy.endpoint,
        );
        socket.destroy();
        expect(status).toBe("HTTP/1.1 403 Forbidden");
      },
    );

    it.each(["2130706433", "0x7f.1", "127.1"])(
      "%s matches a rule that names 127.0.0.1, since it is the same address",
      async (spelling) => {
        proxy = await startProxy({
          allow: [`127.0.0.1:${echoPort}`],
          token: TOKEN,
          listen: { port: 0 },
        });
        const { status, socket } = await rawConnect(
          `${spelling}:${echoPort}`,
          `Proxy-Authorization: ${auth}\r\n`,
          proxy.endpoint,
        );
        socket.destroy();
        expect(status).toBe("HTTP/1.1 200 Connection Established");
      },
    );

    it("a trailing dot does not turn an allowed name into a different one", async () => {
      const { status } = await (async () => {
        proxy = await startProxy({
          allow: ["api.example.test"],
          token: TOKEN,
          listen: { port: 0 },
          lookup: async () => [{ address: "127.0.0.1", family: 4 }],
        });
        const r = await rawConnect(
          "api.example.test.:443",
          `Proxy-Authorization: ${auth}\r\n`,
          proxy.endpoint,
        );
        r.socket.destroy();
        return r;
      })();
      // Same name as the rule, and it resolves locally: refused for that reason.
      expect(status).toBe("HTTP/1.1 403 Forbidden");
    });
  });

  it("requires the per-run token", async () => {
    const p = await start([`127.0.0.1:${echoPort}`]);
    const { status, socket } = await rawConnect(`127.0.0.1:${echoPort}`, "", p.endpoint);
    socket.destroy();
    expect(status).toBe("HTTP/1.1 407 Proxy Authentication Required");
  });

  it("answers 502 when the allowed host cannot be reached", async () => {
    const closed = createServer();
    const deadPort = await listen(closed);
    closed.close();
    const p = await start([`127.0.0.1:${deadPort}`]);
    const { status, socket } = await rawConnect(
      `127.0.0.1:${deadPort}`,
      `Proxy-Authorization: ${auth}\r\n`,
      p.endpoint,
    );
    socket.destroy();
    expect(status).toBe("HTTP/1.1 502 Bad Gateway");
  });

  it("forwards plain HTTP requests to allowed hosts and refuses others", async () => {
    const p = await start([`127.0.0.1:${httpPort}`]);
    const get = (url: string) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = request(
          {
            host: "127.0.0.1",
            port: (p.endpoint as { port: number }).port,
            path: url,
            headers: { "proxy-authorization": auth },
          },
          (res) => {
            let body = "";
            res.on("data", (c) => (body += c));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
          },
        );
        req.on("error", reject);
        req.end();
      });
    expect(await get(`http://127.0.0.1:${httpPort}/`)).toEqual({
      status: 200,
      body: "hello from upstream",
    });
    expect((await get("http://blocked.example.com/")).status).toBe(403);
  });

  it("can listen on a local socket path instead of a port", async () => {
    const path =
      process.platform === "win32"
        ? `\\\\.\\pipe\\oh-really-test-${process.pid}-${Date.now()}`
        : join(tmpdir(), `ohr-${process.pid}-${Date.now()}.sock`);
    const p = await start([`127.0.0.1:${echoPort}`], undefined, { path });
    expect(p.endpoint).toEqual({ path });
    const { status, socket } = await rawConnect(
      `127.0.0.1:${echoPort}`,
      `Proxy-Authorization: ${auth}\r\n`,
      p.endpoint,
    );
    socket.destroy();
    expect(status).toBe("HTTP/1.1 200 Connection Established");
  });

  it("builds a proxy URL that carries the token", async () => {
    const p = await start([]);
    expect(p.url).toBe(
      `http://oh-really:${TOKEN}@127.0.0.1:${(p.endpoint as { port: number }).port}`,
    );
  });
});
