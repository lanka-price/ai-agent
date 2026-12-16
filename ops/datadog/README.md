# Datadog on Oracle

`cron.service` launches the price backfill, agricultural news scraper, official-document crawler, and forecast availability check. The Datadog Agent collects their DogStatsD metrics on local UDP port 8125. `lankaprice-agent.service` uses the VM's existing Datadog Node.js instrumentation and local APM Agent.

| Job | Schedule in Sri Lanka |
| --- | --- |
| `price_backfill` | Daily at 09:00 |
| `news_scrape` | Every six hours from 05:45 |
| `official_document_crawl` | Daily at 10:30 |
| Forecast availability | Every 30 minutes |

Filter APM by `service:lankaprice-agent env:production`. In Metrics Explorer, group `lankaprice.job.runs` or `lankaprice.job.duration_ms` by `job` and `status`. The process-level service check is `lankaprice.job.status`. Source-specific omissions or partial ingestion recorded inside a successful job remain visible in the scraper logs.

`lankaprice.forecast.active_rows` counts active forecasts for today and later, using Sri Lanka dates. The `lankaprice.forecast.available` service check reports OK when at least one row is readable, CRITICAL when there are zero, and UNKNOWN on a database error. The check reads Supabase with the existing publishable key.

Modal executes the forecast stages on demand. To track a future forecast command from the Oracle VM once its Modal CLI and credentials are configured, run it through the same wrapper from the checkout root.

```bash
/opt/lankaprice-datadog/run-job.sh forecast uvx --from modal modal run backend/ml/training/modal_forecaster.py
```

This command measures the elapsed time and exit status of the Modal invocation. The pipeline's separate publish flag controls whether it updates Supabase.

## Host files

The production scripts live in `/opt/lankaprice-datadog`. `wrap-crontab.py` converts the three existing Ubuntu cron entries while preserving their schedules and commands. Install the periodic forecast check with Node 22 and the API service's existing dotenv file. Install both scripts as root and make the job wrapper executable. Retain the original user crontab to roll back the schedule changes.
