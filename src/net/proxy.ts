import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, request, type ServerResponse } from "node:http";
import { lookup } from "node:dns/promises";
import { type AddressInfo, connect, isIP, type LookupFunction, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { isAllowed } from "./allowlist.js";
import { isLocalAddress } from "./local-address.js";

export interface ProxyEvent {
  host: string;
  port: number;
  allowed: boolean;
  /** Why an allowed name was still refused: it resolved to this machine or the local network. */
  reason?: "local-address";
}

/** Name resolution, injectable for tests. Resolves every address of `host`. */
export type Lookup = (host: string) => Promise<{ address: string; family: number }[]>;

const systemLookup: Lookup = (host) => lookup(host, { all: true });

export type ProxyListen = { port: number } | { path: string };

export interface ProxyOptions {
  /** Allowlist rules, see {@link isAllowed}. */
  allow: readonly string[];
  /**
   * Allow every host and port. Used for `--net open` on Linux kernels without
   * Landlock socket scoping, where the sandbox gets a private network and
   * this proxy as its only way out.
   */
  allowAll?: boolean;
  /** Shared secret the sandboxed program must present as proxy credentials. */
  token: string;
  listen: ProxyListen;
  onEvent?: (event: ProxyEvent) => void;
  lookup?: Lookup;
}

export interface RunningProxy {
  endpoint: ProxyListen;
  /** `http://oh-really:<token>@127.0.0.1:<port>`; undefined for socket-path endpoints. */
  url: string | undefined;
  close(): Promise<void>;
}

const USER = "oh-really";

/**
 * A small forward proxy that is the sandbox's only way out.
 *
 * It never decrypts traffic: HTTPS goes through CONNECT and is checked by
 * host name only. DNS is resolved here, on the host side, so the sandbox
 * needs no DNS of its own.
 */
export function startProxy(options: ProxyOptions): Promise<RunningProxy> {
  const expected = Buffer.from(
    `Basic ${Buffer.from(`${USER}:${options.token}`).toString("base64")}`,
  );
  const authorized = (req: IncomingMessage) => {
    const given = Buffer.from(req.headers["proxy-authorization"] ?? "");
    return given.length === expected.length && timingSafeEqual(given, expected);
  };
  const resolveName = options.lookup ?? systemLookup;
  /**
   * Decide, and pick the address to connect to. A name is resolved here and
   * the connection goes to that exact address, so the name cannot point
   * somewhere else a moment later (DNS rebinding). In allowlist mode a name
   * that resolves to this machine or the local network is refused: allowing
   * `example.com` must never open `localhost`. A rule that names an address
   * itself (`127.0.0.1:8080`) still allows it. `--net open` through the proxy
   * allows everything, `localhost` included, like open mode elsewhere.
   */
  const decide: Decide = async (host, port) => {
    const report = (allowed: boolean, reason?: ProxyEvent["reason"]) =>
      options.onEvent?.({ host, port, allowed, ...(reason ? { reason } : {}) });
    if (!(options.allowAll === true || isAllowed(host, port, options.allow))) {
      report(false);
      return undefined;
    }
    const family = isIP(host);
    if (family) {
      report(true);
      return [{ address: host, family }];
    }
    let addresses: Address[];
    try {
      addresses = await resolveName(host);
    } catch {
      report(true);
      return null; // could not resolve: the caller answers 502
    }
    if (!options.allowAll && addresses.some((a) => isLocalAddress(a.address))) {
      report(false, "local-address");
      return undefined;
    }
    report(true);
    return addresses.length ? addresses : null;
  };

  const open = new Set<Duplex>();
  const track = (s: Duplex) => {
    open.add(s);
    s.once("close", () => open.delete(s));
  };

  const server = createServer((req, res) => {
    if (!authorized(req)) return deny(res, 407);
    forwardHttp(req, res, decide);
  });
  server.on("connection", track);

  server.on("connect", (req: IncomingMessage, client: Duplex, head: Buffer) => {
    const reply = (status: string) => client.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    if (!authorized(req))
      return reply("407 Proxy Authentication Required\r\nProxy-Authenticate: Basic");
    const target = parseAuthority(req.url ?? "");
    if (!target) return reply("400 Bad Request");
    client.once("error", () => {}); // a client gone while the name resolves is not an error here
    void decide(target.host, target.port).then((address) => {
      if (address === undefined) return reply("403 Forbidden");
      if (address === null) return reply("502 Bad Gateway");
      if (client.destroyed) return;
      tunnel(client, head, target.port, target.host, address, reply, track);
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    const onListening = () => {
      const endpoint: ProxyListen =
        "path" in options.listen
          ? options.listen
          : { port: (server.address() as AddressInfo).port };
      resolve({
        endpoint,
        url:
          "port" in endpoint
            ? `http://${USER}:${options.token}@127.0.0.1:${endpoint.port}`
            : undefined,
        close: () =>
          new Promise<void>((done) => {
            for (const s of open) s.destroy();
            server.close(() => done());
          }),
      });
    };
    if ("path" in options.listen) server.listen(options.listen.path, onListening);
    else server.listen(options.listen.port, "127.0.0.1", onListening);
  });
}

interface Address {
  address: string;
  family: number;
}

/**
 * Where a request may go: the checked addresses to connect to, `undefined`
 * when it is refused (403), or `null` when the name could not be resolved (502).
 */
type Decide = (host: string, port: number) => Promise<Address[] | null | undefined>;

/**
 * A `lookup` for net.connect and http.request that answers with addresses
 * already checked, so nothing is resolved twice. Handing over all of them
 * keeps Node's fallback between IPv6 and IPv4 (`localhost` is ::1 first on
 * some systems).
 */
function pinned(addresses: Address[]): LookupFunction {
  return (_host, options, callback) => {
    const first = addresses[0] as Address;
    if (options.all) callback(null, addresses);
    else callback(null, first.address, first.family);
  };
}

function tunnel(
  client: Duplex,
  head: Buffer,
  port: number,
  host: string,
  addresses: Address[],
  reply: (status: string) => void,
  track: (s: Duplex) => void,
): void {
  const upstream: Socket = connect({ host, port, lookup: pinned(addresses) });
  track(upstream);
  let established = false;
  upstream.once("connect", () => {
    established = true;
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length > 0) upstream.write(head);
    upstream.pipe(client);
    client.pipe(upstream);
  });
  upstream.once("error", () => (established ? client.destroy() : reply("502 Bad Gateway")));
  client.once("error", () => upstream.destroy());
}

function forwardHttp(req: IncomingMessage, res: ServerResponse, decide: Decide): void {
  let url: URL;
  try {
    url = new URL(req.url ?? "");
  } catch {
    return deny(res, 400);
  }
  if (url.protocol !== "http:") return deny(res, 400);
  const port = Number(url.port || 80);
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  req.pause();
  void decide(hostname, port).then((address) => {
    if (address === undefined) return deny(res, 403);
    if (address === null) return deny(res, 502);
    const headers = { ...req.headers };
    delete headers["proxy-authorization"];
    delete headers["proxy-connection"];
    // Connect to the checked addresses; the Host header still names the site.
    const upstream = request(
      {
        host: hostname,
        port,
        method: req.method,
        path: url.pathname + url.search,
        headers,
        lookup: pinned(address),
      },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      },
    );
    upstream.once("error", () => deny(res, 502));
    req.pipe(upstream);
    req.resume();
  });
}

function deny(res: ServerResponse, status: number): void {
  if (res.headersSent) return void res.destroy();
  const headers: Record<string, string> = { connection: "close" };
  if (status === 407) headers["proxy-authenticate"] = "Basic";
  res.writeHead(status, headers).end();
}

/** "host:port" or "[v6]:port" -> parts, or undefined if malformed. */
function parseAuthority(authority: string): { host: string; port: number } | undefined {
  try {
    const url = new URL(`http://${authority}`);
    const port = Number(url.port);
    if (!url.hostname || !port) return undefined;
    return { host: url.hostname.replace(/^\[|\]$/g, ""), port };
  } catch {
    return undefined;
  }
}
