import type { CoachDemoRequest, CoachDemoResponse } from "./types";
import { isCoachDemoResponse } from "./validate";

export type DemoProfile = CoachDemoRequest["profile_id"];

export async function getCoachDemo(profileId: DemoProfile): Promise<CoachDemoResponse> {
  const response = await fetch("/api/v1/coach/recommendation", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    credentials: "omit",
    cache: "no-store",
    signal: AbortSignal.timeout(12_000),
    body: JSON.stringify({ profile_id: profileId } satisfies CoachDemoRequest),
  });
  if (!response.ok) throw new Error("Study Coach unavailable");
  const body: unknown = await response.json();
  if (!isCoachDemoResponse(body) || body.profile_id !== profileId) {
    throw new Error("Invalid Study Coach recommendation");
  }
  return body;
}
