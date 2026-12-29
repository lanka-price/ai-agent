# Ingestion scheduling: systemd timers in production (Inngest dormant)

Production runs the ingestion pipeline through **systemd timers** on the VM, not Inngest Cloud.

## Why

The Inngest integration (src/ingestion/inngest/index.ts) is fully implemented and stays in the
codebase, and the serve endpoint is exposed at `/api/inngest` (nginx → 127.0.0.1:3100), but the
cloud path is **dormant** as of 2026-12-25:

- `INNGEST_DEV` had been set to `true` in the production `.env`, which forced the SDK into dev
  mode; every cloud cron (disaster refresh, weekly refresh, ingestion healthcheck, session-memory
  cleanup) silently never fired. It is now emptied and the endpoint answers in cloud mode.
- An Inngest Cloud account exists and the event key is active, but registering the app URL
  (`http://<vm>/api/inngest`) from the dashboard reports "unreachable" — the dashboard's
  reachability probe does not complete against this endpoint even with CORS and unsigned-probe
  shims in place. Revisit after Inngest support clarifies the probe requirements.
- Until then, `DISASTER_CRON_ENABLED` / `AGRI_WEEKLY_CRON_ENABLED` being `true` has no effect:
  nothing invokes the Inngest functions.

## What actually runs

| Timer (VM, UTC) | Local time (Asia/Colombo) | Unit | Command |
|---|---|---|---|
| `agri-ingest-disaster.timer` — 00:00, 12:00 daily | 05:30, 17:30 | `agri-ingest-disaster.service` | `node --max-old-space-size=384 dist/ingestion/cli.js --source disaster` |
| `agri-ingest-weekly.timer` — Sat 20:30 weekly | Sunday 02:00 | `agri-ingest-weekly.service` | `node --max-old-space-size=512 dist/ingestion/cli.js --source weekly` |
| `agri-ingest-harti.timer` — 04:00 daily | 09:30 | `agri-ingest-harti.service` | `node --max-old-space-size=384 dist/ingestion/cli.js --source harti` |
| `agri-ingest-health.timer` — 04:30 daily | 10:00 | `agri-ingest-health.service` | `node dist/ingestion/cli.js --health` |

The HARTI timer retries the corpus source every day, after the 09:00 price backfill, so a renewed `harti.gov.lk` certificate is picked up without waiting for Sunday. The health timer logs a warning for a source whose last success is older than 48 hours, and for a source that has run and never succeeded. Price backfill already retries daily and emits the Datadog service check `lankaprice.job.status` for `price_backfill`. Unit files are in `ops/systemd/`. On 2026-12-29 `agri-ingest-harti.timer` and `agri-ingest-health.timer` were enabled on the production VM. The first HARTI run logged `discovery failed: fetch failed` while the certificate is expired. The health check logged stale `slgap` and never-succeeded `institute-guides` and `harti`. After the certificate renews, the daily HARTI run also indexes pinned `report_175` and `report_226`. Price backfill remains the daily cron `30 3 * * *`. Copy the weekly unit's `ingest-key.conf` drop-in onto `agri-ingest-harti.service`; systemd 245 does not expand `EnvironmentFile` values inside `ExecStartPre`.

These timers are `Persistent=true` (a missed run fires at boot), and they run the same
incremental pipeline (`src/ingestion/cli.ts`, heap caps from `src/ingestion/schedule.ts`) that
the Inngest functions would spawn. Logs: `/home/ubuntu/logs/agri-ingest-*.log` plus
`journalctl -u agri-ingest-disaster` / `-u agri-ingest-weekly`.

## Re-enabling Inngest later

1. Empty `INNGEST_DEV` (done).
2. Keep the nginx `location /api/inngest/` route (done; includes CORS and an unsigned-probe shim
   in /etc/nginx/sites-available/default).
3. Register the app in the Inngest dashboard with the serve URL; once the sync succeeds, the
   crons in src/ingestion/inngest/index.ts take over. The systemd timers can then be disabled
   (`systemctl disable --now agri-ingest-disaster.timer agri-ingest-weekly.timer`) or kept as a
   fallback — the CLI's pid-file lock (`startIngestion`) only guards the Inngest-spawned path,
   so avoid running both at the same instant; the timers and the Inngest crons are offset enough
   in practice, but pick one owner if both become live.

## Embedding budget note

Ingestion embeddings and YouTube transcription use `AGRI_INGEST_EMBEDDING_API_KEY`. Live `search_rag` queries keep using
`GEMINI_API_KEY`. The CLI refuses a non-dry run when the ingest key is unset, so a timer cannot
fall back to the live query key. Each source logs the daily cap, texts already used, and the
remaining allowance, then stops cleanly when the next document would exceed it.
A free ingest key is capped at 1,000 texts per Pacific day. Set `AGRI_INGEST_PAID_KEY=true` for a
billed ingest key; the ceiling is then 50,000 texts unless `AGRI_DAILY_TEXT_CAP` overrides it.
Already written rows stay queryable. Re-measure from `ingestion_state.last_stats.embeddingTextsToday`.
