import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { middleware } from "../middleware";
import { buildCsp } from "./csp";
import { safeRedirect } from "./safe-redirect";

describe("safeRedirect", () => {
  it.each(["/", "/checkout", "/member/orders", "/products?sort=newest&page=2#top"])("允許站內路徑 %s", (p) => expect(safeRedirect(p)).toBe(p));
  it.each([null, undefined, "", "checkout", "https://evil.example", "//evil.example", "/\\evil.example", "/\t/evil.example", "/\n//evil.example", "/.//evil.example", "/x/..//evil.example", ["javascript", "alert(1)"].join(":")])(
    "拒絕 %j",
    (p) => expect(safeRedirect(p)).toBe("/"),
  );
});

describe("buildCsp", () => {
  const csp = buildCsp("abc", "https://api.example.com/x");
  const get = (name: string) => csp.split("; ").find((d) => d.startsWith(`${name} `))!;
  it("腳本需要 nonce，不允許 inline 與 eval", () => {
    expect(get("script-src")).toContain("'nonce-abc'");
    expect(get("script-src")).not.toMatch(/unsafe/);
  });
  it("限制連線、表單與內嵌", () => {
    expect(get("connect-src")).toBe("connect-src 'self' https://api.example.com https://accounts.google.com/gsi/");
    expect(get("form-action")).toContain("https://payment.ecpay.com.tw");
    expect(get("form-action")).not.toMatch(/\*|https:( |$)/);
    expect(get("frame-ancestors")).toBe("frame-ancestors 'none'");
  });
});

describe("測試站標示", () => {
  afterEach(() => vi.unstubAllEnvs());
  const robots = () => middleware(new NextRequest("https://example.com/")).headers.get("x-robots-tag");
  it("只有明確設為 staging 才禁止收錄，正式站不受影響", () => {
    expect(robots()).toBeNull();
    vi.stubEnv("SITE_ENV", "staging");
    expect(robots()).toBe("noindex, nofollow");
  });
});
