import { BlockList, isIP } from "node:net";

/**
 * Addresses that lead to this machine or its local network: loopback,
 * private ranges, link-local (including cloud metadata at 169.254.169.254),
 * carrier-grade NAT, multicast and "this host". Built on Node's BlockList.
 */
const LOCAL = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  LOCAL.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  LOCAL.addSubnet(net, prefix, "ipv6");
}

/** Whether `address` (an IP literal) is on this machine or its local network. */
export function isLocalAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, "");
  // An IPv4 address written in IPv6 form (::ffff:127.0.0.1) is still IPv4.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (mapped) return LOCAL.check(mapped, "ipv4");
  const family = isIP(ip);
  if (family === 4) return LOCAL.check(ip, "ipv4");
  if (family === 6) return LOCAL.check(ip, "ipv6");
  return false;
}
