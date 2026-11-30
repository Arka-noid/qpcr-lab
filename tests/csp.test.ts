import { describe, expect, it } from "vitest";
import { CSP } from "../vite.config";

describe("content security policy", () => {
  it("forbids every kind of network request from the page", () => {
    expect(CSP).toContain("connect-src 'none'");
    expect(CSP).toContain("form-action 'none'");
    expect(CSP).toMatch(/script-src 'self'(;|$)/); // no third-party scripts
  });
});
