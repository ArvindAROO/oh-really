import { describe, expect, it } from "vitest";
import { isLocalAddress } from "../../src/net/local-address.js";

describe("isLocalAddress", () => {
  it.each([
    "127.0.0.1",
    "127.255.255.254",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254", // cloud metadata service
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.251",
    "::1",
    "::",
    "fe80::1",
    "fd12:3456::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::FFFF:10.0.0.1",
    "[::1]",
  ])("%s is local", (address) => {
    expect(isLocalAddress(address)).toBe(true);
  });

  it.each([
    "93.184.215.14",
    "1.1.1.1",
    "172.32.0.1",
    "192.169.0.1",
    "2606:4700::1111",
    "::ffff:8.8.8.8",
  ])("%s is not local", (address) => {
    expect(isLocalAddress(address)).toBe(false);
  });

  it("is false for names; the proxy resolves names first", () => {
    expect(isLocalAddress("localhost")).toBe(false);
  });
});
