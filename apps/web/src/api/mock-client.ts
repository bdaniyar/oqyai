import demoPack from "../../../../contracts/fixtures/packs/reading-ru-demo.v1.json";
import guest from "../../../../contracts/fixtures/guest/guest.v1.json";
import lostAck from "../../../../contracts/fixtures/sync/lost-ack.v1.json";

import type { ApiClient, ApiError, Pack, SyncReceipt, SyncRequest } from "./types";

export class ApiResponseError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: ApiError,
  ) {
    super(body.error.code);
  }
}

type SyncExchange = {
  request: SyncRequest;
  receipt_lost: boolean;
} & ({ status: 200; response: SyncReceipt } | { status: 409; response: ApiError });

function matches(expecting: SyncRequest, actual: SyncRequest) {
  return (
    expecting.events.length === actual.events.length &&
    expecting.events.every((expected, index) => {
      const event = actual.events[index];
      return (
        event?.attempt_id === expected.attempt_id &&
        event.sequence === expected.sequence &&
        event.pack_id === expected.pack_id &&
        event.pack_version === expected.pack_version &&
        event.task_id === expected.task_id &&
        event.selected_option_id === expected.selected_option_id &&
        event.hint_used === expected.hint_used
      );
    })
  );
}

export function createMockClient(): ApiClient {
  // Vitest validates the shared JSON against the same source used for the types.
  const pack = demoPack as Pack;
  const exchanges = lostAck.exchanges as SyncExchange[];
  let nextExchange = 0;

  return {
    async getDemoPack(language) {
      if (language !== pack.language) {
        throw new ApiResponseError(404, { error: { code: "pack_unavailable" } });
      }

      return structuredClone(pack);
    },

    async createGuest(request) {
      if (request.pack_id !== pack.pack_id || request.pack_version !== pack.pack_version) {
        throw new ApiResponseError(404, { error: { code: "pack_unavailable" } });
      }

      return structuredClone(guest);
    },

    async sync(accessToken, request) {
      if (accessToken !== guest.access_token) {
        throw new ApiResponseError(401, { error: { code: "guest_unauthorized" } });
      }

      const exchange = exchanges[nextExchange];
      if (!exchange || !matches(exchange.request, request)) {
        throw new Error("Запрос не соответствует следующему шагу mock-сценария синхронизации.");
      }

      nextExchange += 1;
      if (exchange.receipt_lost) {
        throw new TypeError("Mock: соединение прервано до получения подтверждения.");
      }

      if (exchange.status !== 200) {
        throw new ApiResponseError(exchange.status, structuredClone(exchange.response));
      }

      return structuredClone(exchange.response);
    },
  };
}
