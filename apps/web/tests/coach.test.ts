import { afterEach, describe, expect, it, vi } from "vitest";

import { getCoachDemo } from "../src/api/coach";

const sample = {
  profile_id: "inference_practice",
  source: "gemini",
  focus_skill: "inference",
  summary: "Собери подсказки и сделай вывод.",
  reason: "Такой навык выбран для примера.",
  strategies: ["Проверь вывод по тексту."],
};

afterEach(() => vi.unstubAllGlobals());

describe("Study Coach transport", () => {
  it("posts only a built-in profile name and omits cookies and guest credentials", async () => {
    const fetch = vi.fn(async () => Response.json(sample));
    vi.stubGlobal("fetch", fetch);
    await expect(getCoachDemo("inference_practice")).resolves.toEqual(sample);
    expect(fetch).toHaveBeenCalledWith("/api/v1/coach/recommendation", expect.objectContaining({
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      body: '{"profile_id":"inference_practice"}',
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      signal: expect.any(AbortSignal),
    }));
  });

  it.each([
    { ...sample, profile_id: "information_practice" },
    { ...sample, source: "local" },
    { ...sample, focus_skill: "unsupported_skill" },
    { ...sample, strategies: [] },
    { ...sample, extra: "unexpected" },
  ])("rejects a mismatched or invalid demo response", async (body) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(body)));
    await expect(getCoachDemo("inference_practice")).rejects.toThrow("Invalid Study Coach recommendation");
  });

  it.each([429, 503])("reports HTTP %s without pretending to have a Gemini response", async (status) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status })));
    await expect(getCoachDemo("inference_practice")).rejects.toThrow("Study Coach unavailable");
  });
});
