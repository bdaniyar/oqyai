import type { components, paths } from "./wire.generated";

type Schemas = components["schemas"];

export type Pack = Schemas["Pack"];
export type Task = Pack["tasks"][number];
export type Passage = Pack["passages"][number];
export type Skill = Task["skill"];
export type Language = Schemas["Language"];
export type GuestRequest = Schemas["GuestRequest"];
export type Guest = Schemas["Guest"];
export type Attempt = Schemas["Attempt"];
export type SyncRequest = Schemas["SyncRequest"];
export type SyncReceipt = Schemas["SyncReceipt"];
export type ApiError = Schemas["ApiError"];
export type ApiErrorCode = ApiError["error"]["code"];
export type CoachDemoRequest = Schemas["CoachDemoRequest"];
export type CoachDemoResponse = Schemas["CoachDemoResponse"];
export type ConflictDetails = Schemas["ConflictDetails"];

type PackLanguage = paths["/api/v1/demo/pack"]["get"]["parameters"]["query"]["language"];

export interface ApiClient {
  readonly mode: "mock" | "real";
  getDemoPack(language: PackLanguage): Promise<Pack>;
  createGuest(request: GuestRequest): Promise<Guest>;
  sync(accessToken: string, request: SyncRequest): Promise<SyncReceipt>;
}
