// The exam's Sarvam engine always asks for word-for-word (verbatim) text, and never
// sends key terms (biasing wrote a listed word for speech she never said).
import { afterEach, describe, expect, it, vi } from "vitest";
import { SarvamEngine, sarvamTranscribe } from "./speech";

describe("Sarvam engine", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends X-Sarvam-Mode: verbatim and no key terms with every clip", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ transcript: " पौधे भोजन बनाते हैं ", model: "saaras:v4", mode: "verbatim" })));
    vi.stubGlobal("fetch", fetchMock);
    const heard = await new SarvamEngine().stop(new Blob([new Uint8Array(4000)], { type: "audio/webm" }));
    expect(heard.text).toBe("पौधे भोजन बनाते हैं");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(url).toBe("/api/stt");
    expect(headers["X-Sarvam-Mode"]).toBe("verbatim");
    expect(Object.keys(headers).map((h) => h.toLowerCase())).not.toContain("x-keyterms");
    expect(JSON.stringify(init)).not.toMatch(/keyterms/i);
  });

  const clip = () => new Blob([new Uint8Array(4000)], { type: "audio/webm" });
  const answer = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

  it("names why a request failed: no internet, key rejected, no key, server down, other Sarvam error", async () => {
    vi.stubGlobal("fetch", answer(502, { error: "sarvam unreachable", detail: "fetch failed" }));
    expect(await sarvamTranscribe(clip())).toEqual({ ok: false, why: "no-internet" });
    vi.stubGlobal("fetch", answer(502, { error: "sarvam error", status: 403, detail: {} }));
    expect(await sarvamTranscribe(clip())).toEqual({ ok: false, why: "key-rejected", status: 403 });
    vi.stubGlobal("fetch", answer(502, { error: "sarvam error", status: 401, detail: {} }));
    expect(await sarvamTranscribe(clip())).toMatchObject({ ok: false, why: "key-rejected" });
    vi.stubGlobal("fetch", answer(502, { error: "sarvam error", status: 429, detail: {} }));
    expect(await sarvamTranscribe(clip())).toEqual({ ok: false, why: "sarvam-error", status: 429 });
    vi.stubGlobal("fetch", answer(503, { error: "key not set" }));
    expect(await sarvamTranscribe(clip())).toEqual({ ok: false, why: "no-key" });
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    expect(await sarvamTranscribe(clip())).toEqual({ ok: false, why: "server" });
  });

  it("the exam engine: key, rate-limit and Sarvam 5xx errors are 'service'; no internet or no server is 'network'", async () => {
    const eng = new SarvamEngine();
    const service: [number, unknown][] = [
      [503, { error: "key not set" }],
      [502, { error: "sarvam error", status: 403 }],
      [502, { error: "sarvam error", status: 401 }],
      [502, { error: "sarvam error", status: 429 }],
      [502, { error: "sarvam error", status: 500 }],
      [502, { error: "sarvam error", status: 503 }],
      [429, { error: "rate limited" }], // this server's own limit
    ];
    for (const [status, body] of service) {
      vi.stubGlobal("fetch", answer(status, body));
      expect([status, body, (await eng.stop(clip())).error]).toEqual([status, body, "service"]);
    }
    vi.stubGlobal("fetch", answer(502, { error: "sarvam unreachable" }));
    expect((await eng.stop(clip())).error).toBe("network");
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    expect((await eng.stop(clip())).error).toBe("network");
  });
});
