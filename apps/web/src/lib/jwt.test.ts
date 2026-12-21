import { describe, expect, it } from "bun:test";
import { decodeJwtPayload } from "./jwt";

function toBase64Url(input: string): string {
  return btoa(input).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

describe("decodeJwtPayload", () => {
  it("decodes base64url JWT payloads containing - and _ without padding", () => {
    const payload = {
      teamSlug: "acme-team",
      projectSlug: "web_app",
      marker: "subjects?>~",
    };
    const encodedHeader = toBase64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
    const encodedPayload = toBase64Url(JSON.stringify(payload));
    expect(encodedPayload.includes("+")).toBe(false);
    expect(encodedPayload.includes("/")).toBe(false);
    expect(encodedPayload.includes("=")).toBe(false);

    const token = `${encodedHeader}.${encodedPayload}.signature`;
    const decoded = decodeJwtPayload<typeof payload>(token);
    expect(decoded).toEqual(payload);
  });

  it("returns null for malformed tokens", () => {
    expect(decodeJwtPayload("")).toBeNull();
    expect(decodeJwtPayload("not-a-jwt")).toBeNull();
    expect(decodeJwtPayload("a.!!!invalid!!!.c")).toBeNull();
  });
});
