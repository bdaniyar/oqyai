import type { components, paths } from "./wire.generated";

type Schemas = components["schemas"];

export type Pack = Schemas["Pack"];
export type GuestRequest = Schemas["GuestRequest"];
export type Guest = Schemas["Guest"];
export type SyncRequest = Schemas["SyncRequest"];
export type SyncReceipt = Schemas["SyncReceipt"];
export type ApiError = Schemas["ApiError"];

type PackLanguage = paths["/api/v1/demo/pack"]["get"]["parameters"]["query"]["language"];

export interface ApiClient {
  getDemoPack(language: PackLanguage): Promise<Pack>;
  createGuest(request: GuestRequest): Promise<Guest>;
  sync(accessToken: string, request: SyncRequest): Promise<SyncReceipt>;
}
