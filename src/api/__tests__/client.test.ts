import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  apiFetch,
  buildTunnelHeaders,
  downloadJobResultWithProgress,
  resetResolvedBaseForTest,
} from "../client";

describe("api client", () => {
  beforeEach(() => {
    resetResolvedBaseForTest();
    localStorage.clear();
    (window as unknown as { UNCENS_CONFIG?: Record<string, unknown> }).UNCENS_CONFIG = {
      apiBase: "http://127.0.0.1:8000",
      localPort: 8000,
      gistId: "",
      gistUser: "",
      gistFile: "uncens.json",
    };
    vi.restoreAllMocks();
  });

  it("adds X-Pinggy-No-Screen only for pinggy hosts", () => {
    expect(buildTunnelHeaders("https://abc.a.free.pinggy.link")).toEqual({
      "X-Pinggy-No-Screen": "1",
    });
    expect(buildTunnelHeaders("https://gvctx-31-171-131-74.run.pinggy-free.link")).toEqual({
      "X-Pinggy-No-Screen": "1",
    });
    expect(buildTunnelHeaders("https://wmpbf-178-83-31-11.free.pinggy.net")).toEqual({
      "X-Pinggy-No-Screen": "1",
    });
    expect(buildTunnelHeaders("https://wolf.trycloudflare.com")).toEqual({});
    expect(buildTunnelHeaders("http://127.0.0.1:8000")).toEqual({});
  });

  it("fetches Gist with cache no-store and strips BOM on raw fallback", async () => {
    (window as unknown as { UNCENS_CONFIG?: Record<string, unknown> }).UNCENS_CONFIG = {
      apiBase: "",
      localPort: 8000,
      gistId: "gist123",
      gistUser: "lusty1337",
      gistFile: "uncens.json",
    };

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("rate limited", { status: 403 }))
      .mockResolvedValueOnce(
        new Response(`\uFEFF${JSON.stringify({ api: "https://fresh.free.pinggy.net" })}`, { status: 200 }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: "ok" }), { status: 200 }));

    vi.stubGlobal("fetch", fetchMock);
    const resp = await apiFetch("/health", { method: "GET" });
    expect(resp.status).toBe(200);
    expect((fetchMock.mock.calls[0][1] as RequestInit)?.cache).toBe("no-store");
    expect((fetchMock.mock.calls[1][1] as RequestInit)?.cache).toBe("no-store");
    expect(fetchMock.mock.calls[2][0]).toBe("https://fresh.free.pinggy.net/health");
  });

  it("retries Gist discovery and request on 530/502/503/504/404", async () => {
    (window as unknown as { UNCENS_CONFIG?: Record<string, unknown> }).UNCENS_CONFIG = {
      apiBase: "",
      localPort: 8000,
      gistId: "gist123",
      gistUser: "egor",
      gistFile: "uncens.json",
    };

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            files: { "uncens.json": { content: JSON.stringify({ api: "https://old.trycloudflare.com" }) } },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response("error 1033", { status: 530 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            files: { "uncens.json": { content: JSON.stringify({ api: "https://fresh.trycloudflare.com" }) } },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: "ok" }), { status: 200 }));

    vi.stubGlobal("fetch", fetchMock);
    const resp = await apiFetch("/health", { method: "GET" });
    expect(resp.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls[3][0]).toBe("https://fresh.trycloudflare.com/health");
  });

  it("does not re-query Gist on legitimate application/json 404 from FastAPI", async () => {
    (window as unknown as { UNCENS_CONFIG?: Record<string, unknown> }).UNCENS_CONFIG = {
      apiBase: "",
      localPort: 8000,
      gistId: "gist123",
      gistUser: "lusty1337",
      gistFile: "uncens.json",
    };

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            files: { "uncens.json": { content: JSON.stringify({ api: "https://live.trycloudflare.com" }) } },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: "Задача не найдена" }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        }),
      );

    vi.stubGlobal("fetch", fetchMock);
    const resp = await apiFetch("/api/jobs/missing/result", { method: "GET" });
    expect(resp.status).toBe(404);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("retries Gist on non-JSON 404 from dead tunnel", async () => {
    (window as unknown as { UNCENS_CONFIG?: Record<string, unknown> }).UNCENS_CONFIG = {
      apiBase: "",
      localPort: 8000,
      gistId: "gist123",
      gistUser: "lusty1337",
      gistFile: "uncens.json",
    };

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            files: { "uncens.json": { content: JSON.stringify({ api: "https://dead.trycloudflare.com" }) } },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response("<html>404 Not Found</html>", { status: 404, headers: { "Content-Type": "text/html" } }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            files: { "uncens.json": { content: JSON.stringify({ api: "https://fresh.trycloudflare.com" }) } },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: "ok" }), { status: 200 }));

    vi.stubGlobal("fetch", fetchMock);
    const resp = await apiFetch("/health", { method: "GET" });
    expect(resp.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("sends ACK only after downloaded PNG blob matches expected byte size and magic header", async () => {
    const validPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(
        new Response(validPng, {
          status: 200,
          headers: { "Content-Length": String(validPng.byteLength), "Content-Type": "image/png" },
        }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: "wiped" }), { status: 200 }));

    vi.stubGlobal("fetch", fetchMock);
    const progressValues: number[] = [];
    const blob = await downloadJobResultWithProgress("job42", validPng.byteLength, (p) =>
      progressValues.push(p),
    );
    expect(blob.size).toBe(validPng.byteLength);
    expect(progressValues.at(-1)).toBe(100);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe("http://127.0.0.1:8000/api/jobs/job42/ack");
  });

  it("I8: returns validated PNG blob even if POST /ack network response drops", async () => {
    const validPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7]);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(
        new Response(validPng, {
          status: 200,
          headers: { "Content-Length": String(validPng.byteLength), "Content-Type": "image/png" },
        }),
      )
      .mockRejectedValueOnce(new Error("ack drop 1"))
      .mockRejectedValueOnce(new Error("ack drop 2"));

    vi.stubGlobal("fetch", fetchMock);
    const blob = await downloadJobResultWithProgress("job77", validPng.byteLength, () => {});
    expect(blob.size).toBe(validPng.byteLength);
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes("/result"))).toHaveLength(1);
  });
});
