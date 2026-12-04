#!/usr/bin/env bash
# HTTP smoke test of a deployed OqyAI release.
#   scripts/verify-release.sh https://<service>.onrender.com [expected-ru-pack-version]
#
# Kazakh state (KK_STATE, default "auto"):
#   pending   KK must NOT be published: GET /api/v1/demo/pack?language=kk -> 404
#   approved  KK must be published: reading-kk-demo v1, language kk, KK_TASKS (12) tasks,
#             three level-2 diagnostics, and a guest can be created for it
#   pilot_approved  require the same pack as approved and a pilot-labelled frontend
#   auto            read the status from the manifest in this checkout.
#                   Set the state explicitly if the deployed SHA differs.
# Creates demo guests (no attempts). Read-only otherwise.
set -euo pipefail
base="${1:?usage: verify-release.sh <https-base-url> [ru-pack-version]}"
base="${base%/}"
want_version="${2:-2}"

has() { case "$1" in *"$2"*) ;; *) echo "FAIL: expected '$2' in the response" >&2; exit 1 ;; esac; }
code() { curl -s -o /dev/null -w '%{http_code}' --max-time 90 "$base$1"; }
headers() { curl -fsS --max-time 90 -D - -o /dev/null "$base$1" | tr -d '\r' | tr '[:upper:]' '[:lower:]'; }

[ "${ALLOW_HTTP:-0}" = 1 ] || case "$base" in https://*) ;; *) echo "FAIL: the PWA needs HTTPS (got $base)" >&2; exit 1 ;; esac
echo "· waking the service (free tier may take ~1 min)…"
has "$(curl -fsS --max-time 120 --retry 6 --retry-delay 10 --retry-all-errors "$base/healthz")" '"status":"ok"'
has "$(curl -fsS --max-time 90 "$base/readyz")" '"status":"ready"'
pack=$(curl -fsS --max-time 90 "$base/api/v1/demo/pack?language=ru")
version=$(printf '%s' "$pack" | python3 -c 'import json,sys; p=json.load(sys.stdin); print(p["pack_version"], len(p["tasks"]))')
echo "· RU pack: version/tasks = $version"
read -r ru_version ru_tasks <<<"$version"
test "$ru_version" = "$want_version" || { echo "FAIL: expected RU version $want_version" >&2; exit 1; }
if [ "$want_version" = 2 ]; then
  test "$ru_tasks" = 14 || { echo "FAIL: expected 14 tasks in RU v2" >&2; exit 1; }
fi

kk_state="${KK_STATE:-auto}"
if [ "$kk_state" = auto ]; then
  manifest="$(dirname "$0")/../content/reviews/reading-kk-demo.v1.review.json"
  kk_state=$(python3 -c 'import json,sys; status=json.load(open(sys.argv[1])).get("status"); print(status if status in ("approved","pilot_approved") else "pending")' "$manifest")
fi
case "$kk_state" in pending|approved|pilot_approved) ;; *) echo "FAIL: KK_STATE must be pending, approved, pilot_approved or auto (got $kk_state)" >&2; exit 1 ;; esac
echo "· Kazakh state: $kk_state"
if [ "$kk_state" = pending ]; then
  test "$(code '/api/v1/demo/pack?language=kk')" = 404 || { echo "FAIL: KK is not approved but its pack is published" >&2; exit 1; }
else
  kk_tasks="${KK_TASKS:-12}"
  kk=$(curl -fsS --max-time 90 "$base/api/v1/demo/pack?language=kk") || { echo "FAIL: KK is approved but its pack is not published" >&2; exit 1; }
  kk_facts=$(printf '%s' "$kk" | python3 -c '
import json,sys
p=json.load(sys.stdin)
diag=[t for t in p["tasks"] if t["phase"]=="diagnostic"]
print(p["pack_id"], p["pack_version"], p["language"], len(p["tasks"]), len(diag), all(t["difficulty"]==2 for t in diag))')
  echo "· KK pack: $kk_facts"
  has "$kk_facts" "reading-kk-demo 1 kk $kk_tasks 3 True"
  has "$(curl -fsS --max-time 90 -X POST "$base/api/v1/guest" -H 'Content-Type: application/json' -d '{"pack_id":"reading-kk-demo","pack_version":1}')" '"access_token"'
fi
has "$(headers /learn)" 'content-type: text/html'
has "$(headers /sw.js)" 'cache-control: no-cache'
test "$(code /assets/missing.js)" = 404
test "$(code /api/v1/missing)" = 404
index=$(curl -fsS --max-time 90 "$base/")
pilot_marker='<meta name="oqyai-kk-release" content="pilot_approved">'
if [ "$kk_state" = pilot_approved ]; then
  case "$index" in *"$pilot_marker"*) ;; *) echo "FAIL: KK pilot label is missing from the release build" >&2; exit 1 ;; esac
else
  case "$index" in *"$pilot_marker"*) echo "FAIL: pilot frontend served for state $kk_state" >&2; exit 1 ;; esac
fi
asset=$(printf '%s' "$index" | grep -oE '/assets/index-[A-Za-z0-9_-]+\.js' | head -1)
has "$(headers "$asset")" 'immutable'
bundle=$(curl -fsS --max-time 90 "$base$asset")
case "$bundle" in
  *'__oqyaiMock'*|*'mock-client-'*) echo "FAIL: mock code in the release bundle" >&2; exit 1 ;;
esac
guest=$(curl -fsS --max-time 90 -D - -X POST "$base/api/v1/guest" -H 'Content-Type: application/json' \
  -d "{\"pack_id\":\"reading-ru-demo\",\"pack_version\":$want_version}" | tr -d '\r')
has "$(printf '%s' "$guest" | tr '[:upper:]' '[:lower:]')" 'cache-control: no-store'
has "$guest" '"access_token"'
echo "OK: $base passes the release smoke test"
