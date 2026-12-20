import { describe, it, expect } from "vitest";
import { safeStorageName, attachmentDisposition, readJsonCapped, isTrustedSelfOrigin, resolveSelfOrigin } from "./request-safety";
import { secretsMatch } from "./secure-compare";

describe("safeStorageName", () => {
  it("keeps an ordinary filename", () => {
    expect(safeStorageName("brief-v2.pdf")).toBe("brief-v2.pdf");
  });
  it("cannot climb out of its folder", () => {
    const out = safeStorageName("../../99/7/evil.pdf");
    expect(out).not.toContain("/");
    expect(out).not.toContain("..");
  });
  it("never returns an empty name", () => {
    expect(safeStorageName("")).toBe("file");
    expect(safeStorageName("....")).toBe("file");
  });
});

describe("attachmentDisposition", () => {
  it("neutralises quotes and keeps the real name in filename*", () => {
    const h = attachmentDisposition('a"b\\c.txt');
    expect(h).toContain('filename="a_b_c.txt"');
    expect(h).toContain("filename*=UTF-8''a%22b%5Cc.txt");
  });
  it("produces a header value the Headers class accepts for non-ASCII and newline names", () => {
    expect(() => new Headers({ "Content-Disposition": attachmentDisposition("résumé\r\nX-Evil: 1.pdf") })).not.toThrow();
  });
});

describe("readJsonCapped", () => {
  const req = (body: string, headers: Record<string, string> = {}) =>
    new Request("http://localhost/x", { method: "POST", body, headers });
  it("parses a small body", async () => {
    expect(await readJsonCapped(req('{"a":1}'), 100)).toEqual({ ok: true, value: { a: 1 } });
  });
  it("refuses an oversized body", async () => {
    expect(await readJsonCapped(req(JSON.stringify({ s: "x".repeat(500) })), 100)).toEqual({ ok: false, tooLarge: true });
  });
  it("refuses on a declared content-length without reading", async () => {
    expect(await readJsonCapped(req("{}", { "content-length": "999999" }), 100)).toEqual({ ok: false, tooLarge: true });
  });
  it("reports invalid JSON as not-too-large", async () => {
    expect(await readJsonCapped(req("{nope"), 100)).toEqual({ ok: false, tooLarge: false });
  });
});

describe("isTrustedSelfOrigin", () => {
  const env = { VERCEL_URL: "vector-abc.vercel.app", NEXT_PUBLIC_APP_URL: "https://vector.quest" } as unknown as NodeJS.ProcessEnv;
  it("accepts localhost and the deployment's own hosts", () => {
    expect(isTrustedSelfOrigin("http://localhost:3001", env)).toBe(true);
    expect(isTrustedSelfOrigin("https://vector-abc.vercel.app", env)).toBe(true);
    expect(isTrustedSelfOrigin("https://vector.quest", env)).toBe(true);
    expect(isTrustedSelfOrigin("http://vector.quest", env)).toBe(false);
    expect(isTrustedSelfOrigin("http://localhost:3000", { ...env, NODE_ENV: "production" })).toBe(false);
  });
  it("rejects a forged host", () => {
    expect(isTrustedSelfOrigin("https://attacker.example", env)).toBe(false);
    expect(isTrustedSelfOrigin("https://localhost.attacker.example", env)).toBe(false);
    expect(isTrustedSelfOrigin("not a url", env)).toBe(false);
  });
});

describe("resolveSelfOrigin", () => {
  const env = { VERCEL_URL: "vector-abc.vercel.app", NEXT_PUBLIC_APP_URL: "https://vector.quest/" } as unknown as NodeJS.ProcessEnv;
  it("returns the configured origin, never the request's own string", () => {
    expect(resolveSelfOrigin("http://localhost:3001", env)).toBe("http://localhost:3001");
    expect(resolveSelfOrigin("https://VECTOR-ABC.vercel.app", env)).toBe("https://vector-abc.vercel.app");
    expect(resolveSelfOrigin("https://vector.quest", env)).toBe("https://vector.quest");
  });
  it("returns null for anything that isn't ours", () => {
    expect(resolveSelfOrigin("https://attacker.example", env)).toBeNull();
    expect(resolveSelfOrigin("http://vector.quest", env)).toBeNull();
    expect(resolveSelfOrigin("http://localhost:3000", { ...env, NODE_ENV: "production" })).toBeNull();
  });
});

describe("secretsMatch", () => {
  it("matches equal secrets only", () => {
    expect(secretsMatch("s3cret", "s3cret")).toBe(true);
    expect(secretsMatch("s3cre", "s3cret")).toBe(false);
    expect(secretsMatch(null, "s3cret")).toBe(false);
    expect(secretsMatch("", "")).toBe(false);
  });
});
