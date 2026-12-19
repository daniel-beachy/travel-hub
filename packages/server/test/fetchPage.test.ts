import { describe, expect, it } from "vitest";
import { checkPublic, fetchPage, isPrivateAddress } from "../src/fetchPage.ts";

describe("fetching watched pages", () => {
  it("never reaches this Mac or the home network", async () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.1.1", "172.20.0.1", "169.254.1.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"]) expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ["93.184.216.34", "172.32.0.1", "2606:2800:220:1::1"]) expect(isPrivateAddress(ip), ip).toBe(false);
    await expect(fetchPage("http://127.0.0.1:5210/api/trips")).rejects.toThrow(/public site/);
    await expect(fetchPage("http://[::1]/")).rejects.toThrow(/public site/);
    await expect(checkPublic(new URL("file:///etc/hosts"))).rejects.toThrow(/http/);
  });
});
