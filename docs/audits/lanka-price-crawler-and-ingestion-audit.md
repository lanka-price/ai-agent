# Lanka Price crawler and ingestion audit

15 December 2026. [Database evidence](lanka-price-database-and-api-audit.md)

| Pipeline | Status | Evidence |
| --- | --- | --- |
| HARTI and CBSL price backfill | LIVE_VM_VERIFIED with data-quality exceptions | Daily cron dispatched at 09:00 Sri Lanka time. Same-day cron explicitly skipped CBSL. HARTI inserted 87 rows over two dates and matched 221 of 300 sampled PDF comparisons. The source-specific samples were 64/84 on 17 Nov, 82/113 on 25 Aug and 75/103 on 13 Oct. The 79 unmatched comparisons require triage. The current production table has HARTI observations through 14 Dec and CBSL through 10 Dec. |
| Agricultural news | LIVE_VM_VERIFIED | Eight dispatches in the 48-hour cron sample. Two 15 Dec runs each logged 19 of 19 upserts in about 14.4 seconds. Supabase returned 32 approximate rows and a 15 Dec publication timestamp. |
| Scheduled official crawl | LIVE_VM_VERIFIED with failures | Daily dispatch at 10:30 Sri Lanka time. Latest completed summary recorded 80 discovered, 9 ingested, 58 unchanged, 13 failed and 42 chunks created. Supabase run logs from the same run reached `FINALIZE`. |
| Source policy and fetching | IMPLEMENTED | Source allowlist and trust policy, URL deduplication, bounded fetching, HTML parser, same-site discovery and revision persistence. The controlled VM smoke requests to the DOA root and both configured legacy HARTI hubs returned fetch errors within the bounded request. |
| PDF and OCR | IMPLEMENTED, persistence LIVE_VM_VERIFIED | Production Supabase contains a 38-page HARTI weekly bulletin. PDF.js text extraction passes page information into chunks. Low-text pages can go through bounded OCR and confidence checks. A read-only download of the stored 2.72 MB HARTI English Week 32 bulletin was re-extracted by the application. It produced text on 37 of 38 pages, 988 candidate table rows and 1,046 chunks. Page 37 OCR was rejected at confidence 37. Table-row accuracy and Sinhala/Tamil scanned OCR remain unverified. |
| Inngest enrollment through public proxy | BROKEN | Live public-path 502, loopback app path 200. Cron and Inngest are distinct paths. |

## Inventory and evidence quality

Configured official crawl seeds cover DOA, HARTI root and bulletin, DMC, Department of Meteorology, Ministry of Agriculture, Agrarian Development, Export Agriculture, Irrigation, CRI, TRI, Department of Census and Statistics, FAO Sri Lanka, Peradeniya and Ruhuna. The source-status follow-up below records individual checks that completed. Sources absent from those samples lack a fresh per-source verification.

The official [HARTI Daily Food Commodities Bulletin](https://www.harti.gov.lk/daily-price.php) and [CBSL Daily Price Report](https://www.cbsl.gov.lk/en/statistics/economic-indicators/price-report) are separately documented public entry points. Persistent ingestion stores source identity, raw content and extracted revisions, chunks and embeds documents, and activates a revision after indexing. Last-run totals and stored records establish ingestion activity. Per-source extraction quality and whether a failed fetch can be recovered later remain open.

## Source smoke checks

| Source | Where and what happened |
| --- | --- |
| DOA root | VM fetch engine returned status 0 / `fetch_error` at 6.8 seconds. |
| DOA HORDI Tomato | From the workspace, app FetchEngine returned HTTP 200. The application parser extracted 9,024 characters, 14 tables and 8 links. This was an extraction-only check. [Source page](https://doa.gov.lk/hordi-crop-tomato) |
| HARTI legacy home and legacy bulletin | VM fetch engine returned status 0 / `fetch_error` at about 6.6 seconds for both. |
| HARTI current daily index and CBSL price index | Direct requests from the workspace received 403. The pages were independently identified through their official URLs, and production records exist for both sources. |
| Workspace HTTP 200 across configured seeds | DOA root, both legacy HARTI seeds, DMC, Meteorology, Ministry of Agriculture, CRI, TRI, Census and Statistics, FAO Sri Lanka, and Peradeniya responded. This check measured HTTP availability only. |
| Workspace source failures | Agrarian Development and Ruhuna failed certificate validation. Irrigation returned 403. Export Agriculture returned a 301 before the redirect chain hit the 8-second deadline. The VM parser sample hit its run deadline before covering these individually. |
