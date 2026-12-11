// The exam's Sarvam engine always asks for word-for-word (verbatim) text.
import { afterEach, describe, expect, it, vi } from "vitest";
import { SarvamEngine } from "./speech";

describe("Sarvam engine", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends X-Sarvam-Mode: verbatim and the key terms with every clip", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ transcript: " पौधे भोजन बनाते हैं ", model: "saaras:v4", mode: "verbatim" })));
    vi.stubGlobal("fetch", fetchMock);
    const heard = await new SarvamEngine(["क्लोरोफिल"]).stop(new Blob([new Uint8Array(4000)], { type: "audio/webm" }));
    expect(heard.text).toBe("पौधे भोजन बनाते हैं");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(url).toBe("/api/stt");
    expect(headers["X-Sarvam-Mode"]).toBe("verbatim");
    expect(decodeURIComponent(headers["X-Keyterms"])).toBe('["क्लोरोफिल"]');
  });
});
