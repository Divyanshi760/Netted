#!/usr/bin/env bash
# Run the edge reverse proxy and the ngrok tunnel together on the stable hostname.
# Usage: bash scripts/edge.sh      (Ctrl-C stops both)
set -euo pipefail

PROXY_PORT="${PROXY_PORT:-8787}"
DOMAIN="${NGROK_DOMAIN:-seventh-growl-swept.ngrok-free.dev}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

echo "starting edge-proxy on :${PROXY_PORT} …"
PROXY_PORT="$PROXY_PORT" node --import tsx "$ROOT/scripts/edge-proxy.ts" &
PROXY_PID=$!
cleanup() { kill "$PROXY_PID" 2>/dev/null || true; }
trap cleanup EXIT INT TERM

# wait for the proxy to accept connections
for _ in $(seq 1 20); do
  if curl -fsS "http://127.0.0.1:${PROXY_PORT}/agent/health" >/dev/null 2>&1 || nc -z 127.0.0.1 "$PROXY_PORT" 2>/dev/null; then break; fi
  sleep 0.5
done

echo "starting ngrok tunnel on https://${DOMAIN} -> :${PROXY_PORT} …"
# Not exec'd: keep this shell so the EXIT trap tears the proxy down when ngrok stops.
ngrok http "$PROXY_PORT" --domain="$DOMAIN"
