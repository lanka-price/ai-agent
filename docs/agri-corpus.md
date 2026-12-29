# Agri knowledge corpus (hybrid RAG)

`search_rag` answers farming questions from a Supabase vector corpus first and falls back to the
older `document_chunks` archive. The corpus is filled by an offline ingestion CLI. Nothing here touches
the price lane, the LangGraph flow, dose/price/date verification in `verify.ts`, or `prompt.ts`.

## Storage

Migrations: `docs/sql/70_agri_documents.sql`, then `docs/sql/71_agri_match_lexical.sql` (both applied to `lanka-price`).

| Object | Purpose |
|--------|---------|
| `agri_documents` | `content`, `metadata` (jsonb), `embedding vector(768)` with an HNSW cosine index, generated `fts` (`simple` config), `content_hash = md5(content)` and `source_url`. Unique on `(content_hash, source_url)`, so a rerun cannot duplicate a chunk. |
| `match_documents(query_embedding, query_text, match_count, filter)` | Score = 0.7 × cosine similarity + 0.3 × lexical coverage. Lexical coverage (71) is the share of the query's IDF weight a chunk contains, in [0, 1]: any query word can match, words of 5+ characters match as prefixes so Sinhala inflections meet their stem (කුඩිත්තන් → කුඩිත්තා), and question words (කොහොමද, how, எப்படி…) and words in over half the corpus are ignored. `search_rag` asks for 24 rows when a crop is named and keeps 8 after the crop gate. Filter keys: `crop`, `district`, `doc_type`, `language`, `published_after`. Service role only. |
| `ingestion_state` | Last run, last success and stats per source. The CLI uses `last_success_at − 3 days` as the default `--since`. |
| Storage bucket `agri-images` (public) | Images at `{source}/{doc-slug}/{n}.{ext}`. Images under 20 KB, under 150×120, extreme aspect ratios, tracking pixels and images repeated on 3+ PDF pages are skipped. Up to 40 per document; for a PDF, pictures on pages about pests and diseases are kept first. Each picture is tagged with the pests and diseases its caption names (`src/ingestion/pest-topics.ts`): the numbered caption above or below a PDF figure (positions from `pdftohtml -xml`), else the text beside it, else a web image's `figcaption`/alt, else the document title when it names exactly one. A chunk gets a tagged picture only when it names the same pest, and an untagged picture only when it names none; `metadata.image_topics` lists each picture's tags in `image_urls` order. When the farmer names a pest, `search_rag` passes on only pictures tagged with it, so a weevil photo never illustrates an aphid answer. Cover-page figures and figures on certificate pages are dropped. Chunk metadata carries `image_version` (a fingerprint of the image set) and URLs end in `?v=<version>`; when the set changes, a refresh re-uploads the pictures and re-links unchanged chunks in place without re-embedding them. |

Chunk metadata: `source_name, source_url, doc_title, crop, district, language (si|ta|en), published_date,
doc_type (guide|research|disaster_warning|textbook|video_transcript|product_guide), image_urls[]`, plus
`section`, `page`, `chunk_index`, `quality` (`ok`, `low_ocr_confidence`, `garbled_text_layer`) and, for
videos, `video_url`, `video_duration_seconds`, `channel`, `thumbnail_url`. Disaster rows add `event_key`, `event_type`, `issued_at`,
`valid_until`, `severity` (`low|moderate|high|critical|null`).

## Pipeline (`src/ingestion/`)

| File | Role |
|------|------|
| `crawler.ts` | robots.txt (our group, else `*`, longest match), one request per host at a time, ≥ 2 s apart or the site's `Crawl-delay`, size caps, SSRF guard, form POST, resumable Range downloads for slow servers, and a host circuit breaker after 3 network failures. A host that ignores Range and leaves the stream open is accepted once the declared byte count has arrived. |
| `parsers/html.ts` | Readability-style main-content extraction (cheerio), headings → sections, images per section. |
| `parsers/pdf.ts` | poppler `pdftohtml -xml` per 15-page batch, FM legacy Sinhala font conversion (`parsers/fm-sinhala.ts`), running header/footer removal, heading detection, `pdfimages` extraction. pdf.js fallback if poppler is missing. |
| `parsers/ocr.ts` | Scanned or garbled pages: `pdftoppm` 300 dpi → tesseract.js `sin+eng` (`tam` for Tamil). Pages under confidence 60 are flagged `low_ocr_confidence`. |
| `parsers/disaster.ts` | DMC landslide (NBRO), situation, water-level and Met forecast/advisory PDFs → one event per district/station, ≤ 300 characters, normalized severity when present, and district for single-district weather text. |
| `parsers/youtube.ts` | YouTube Data API search + Gemini transcription from the video URL. |
| `chunker.ts` | 500–800 characters, 100-character sentence-boundary overlap, heading-first, short sections merged. |
| `embedder.ts` | `EMBEDDING_PROVIDER` adapter: Gemini `gemini-embedding-001` (768-d, unit-normalised, document/query task types, up to 100 texts per request; free-tier quota still counts each text) or Cohere `embed-multilingual-v3.0` (1024-d, `search_document`/`search_query`, 96 texts per request, 429 backoff honouring `Retry-After`). Token-per-minute budget, retries; a daily-quota error stops the run cleanly. |
| `reembed.ts` | Fills the Cohere column for existing rows (`npm run reembed -- --run`), resuming from `.cache/reembed-cohere.json`. |
| `supabaseWriter.ts` | Per document: unchanged chunks keep their rows, new chunks are embedded and inserted in batches of 100, vanished chunks are deleted. Per event: a newer bulletin for the same `event_key` replaces the row; warnings 2 days past `valid_until` are removed. |
| `pipeline.ts`, `sources.ts`, `cli.ts` | Source definitions, incremental runs, CLI. |
| `schedule.ts`, `inngest/index.ts` | Inngest cron: disaster every 12 h, weekly sources Sunday 02:00 Asia/Colombo, plus a daily stale-source check (>48 h) that logs a warning with source, age, and last error. Ingestion runs as detached heap-capped CLI processes with PID locks. |

## Sources

| Key | What | Notes |
|-----|------|-------|
| `slgap` | DOA SL-GAP farmer guides and codes of practice (PDF) | Application forms and record books are skipped. |
| `doa` | doa.gov.lk pages for paddy (RRDI pest, disease, weed, fertilizer, variety pages), onion, beans, banana, plus reviewed PDFs | The 18 `read_crop_guide` crops are not re-crawled. Read via the WordPress REST API; "under construction" stubs are skipped. Crawl-delay 5 s. Existing banana page images can be tagged when captions identify aphids; there is no separate, verified DOA aphid-gallery source or coverage inventory. Reviewed PDFs: `Paddy-disease-1.pdf`, `3.-pest_Risk_Analysis.pdf`, the NSF IPM paper `Integrated Pest Management of food crops`, `technoguide-book.pdf`, `VegetableBook-2-2018.pdf`, `Wet-zone-Leaflet.pdf`, `Agtech_book.pdf`, `Ratakaju.pdf`, and `IPM_vegetable_Sinhala.pdf`. No public 2019 fertilizer-recommendations PDF was found; `https://doa.gov.lk/rrdi_fertilizerrecomendation/` is an HTML page with no file link. The 2019 recommendations book on doa.gov.lk is the pesticide guide, not a fertilizer book. |
| `disaster` | DMC situation reports, Met forecasts and advisories, NBRO landslide warnings, irrigation water levels | `alwaysReload`; freshness via `event_key` replacement and `valid_until`. |
| `harti` | HARTI research reports (Sinhala), policy briefs, research reports since 2023 | First 24 pages per report; older HARTI reports are in the fallback archive. `report_175` and `report_226` stay pinned so the next successful crawl after the expired certificate is renewed indexes them. |
| `textbooks` | Grade 10–11 Agriculture and Food Technology, Sinhala and Tamil (Educational Publications Department) | Long transfers stall, so books are fetched as 256 KB Range requests (a 6 MB book takes about 4 minutes). FM-font text; the Grade 10 Sinhala book gives about 465 chunks. |
| `nie` | NIE Grade 12 and 13 Agricultural Science teachers' guides and practical guides, Sinhala first | PDFs under `nie.lk/pdffiles`. robots.txt allows `/` and sets `ai-train=no`. These guides replace the unpublished Grade 12/13 textbooks. Tamil guides are scans; a run OCRs up to 280 pages per book. |
| `safe` | DOA–JICA SAFE project: per-crop pest and disease pages (bean, brinjal, cabbage, potato, tomato), pesticide manual, fertilizer booklet, sticky traps, yellow bulbs | Pages come from `?rest_route` (pretty permalinks 404) 20 at a time (the server's PHP limit is 30 s). SAFE PDFs skip OCR on the VM. An image-only PDF is logged `pending_ocr`. OCR those 14 files locally with `scripts/ocr-safe-pending.py`. |
| `hayleys` | Hayleys Agriculture farmer guides and crop-solution pages | `product_guide`. |
| `cic` | CIC Holdings crop protection, nutrition and seed pages, plus any product URL linked under `/crop-solution/` | `product_guide`. Blocker: `https://www.cic.lk/crop-solution/` is a Gatsby section page. `sitemap.xml` lists `/crop-solution/` and `/crop-guard/` only. `page-data/crop-solution/page-data.json` has an empty `pageContext`, and the crop-solution JS chunk has no `/crop-solution/<slug>` paths. Product pages are not crawlable from the public site, so only the seven section pages are indexed. |
| `lankem` | Lankem Agro crop-protection, seed and home-garden pages and leaflet PDFs | `product_guide`. Product URLs come from the product sitemap. Sinhala leaflets are kept first. |
| `institute-guides` | TRI, CRI, RRISL, Sugarcane Research Institute, Department of Export Agriculture, DAPH and the Coconut Cultivation Board | Advisory circulars, handbooks, downloads and extension pages. Tenders, annual reports, journals, monthly returns and application forms are skipped. Sinhala pages are kept first. CRI asks for a 20 s crawl delay. `dea.gov.lk` and `daph.gov.lk` are local-only. Both share `43.224.126.115`; the production VM cannot open TCP 443 or 80 to that address, while `doa.gov.lk` from the same VM succeeds. Discovery skips those two hosts unless `AGRI_INGEST_LOCAL_HOSTS=true`. From the ingest workstation, with the local `.env` pointing at Supabase: `AGRI_INGEST_LOCAL_HOSTS=true npm run ingest -- --source institute-guides`. The DAPH leaflet page currently lists no files, so DAPH keeps numbered circulars plus breeding guidelines and skips poultry monthly bulletins, outlooks, forecasts, livestock statistical bulletins and annual reports, including filenames such as `ar_2015_new.pdf`. DEA `/technicalbooks/` PDFs and `CinnamonPests_sn.pdf` currently return HTTP 404. A missing institute PDF is skipped and counted; it does not fail the run. RRISL publication pages are a Next.js shell; the advisory and handbook PDFs are read from `rrisl-backend.77.42.26.240.sslip.io`. Crop pages named in a listing, such as the DEA cinnamon pages, stay in the run when the per-host cap is already full of PDFs. |
| `fao` | FAO Sri Lanka publications on OpenKnowledge | Item pages are HTML. `citation_pdf_url` points at `/bitstreams/<uuid>/download`, which now returns that HTML shell. The loader rewrites it to `/server/api/core/bitstreams/<uuid>/content`, which robots.txt allows and which returns the PDF. First 16 pages. |
| `youtube` | Sinhala videos for කුඹුරු වගා, පළිබෝධ පාලනය, කාබනික වගා, මිරිස් වගා | Needs `YOUTUBE_API_KEY`. Captioned videos of 1–20 minutes only. The title filter accepts පැල and පැළ, and ගෝවා and ගොවා, and skips cooking, land-sale and aloe titles. `--youtube-batch 3` searches ගෝවා වගාව, පොල් වගාව, තේ වගාව, කුඹුරු වගාව and කුරුඳු වගාව, plus captioned uploads from DOA Krushi TV, the Department of Export Agriculture, TRI and CRI, keeps a cultivation title, and selects at most 30. `--youtube-batch 4` searches බතල වගාව, බීට් වගාව, පතෝල වගාව and සෝයා වගාව, plus the matching English cultivation terms, keeps a grow/plant/cultivation title for those four crops, and selects at most 40 so videos with no usable transcript can be replaced. පතෝල is the corpus name for snake gourd; වැල් දොඩම් is passion fruit. |

`weekly` = every source except `disaster`; `all` = every source.

## Paid ingest key

Ingestion and YouTube transcription use `AGRI_INGEST_EMBEDDING_API_KEY`. Live queries stay on `GEMINI_API_KEY`. With `AGRI_INGEST_PAID_KEY=true` the daily ceiling is 50,000 texts; `AGRI_DAILY_TEXT_CAP` overrides it. A free ingest key stays at 1,000 texts per Pacific day.

Corpus on 2026-12-28 after the paid-key backlog run: 4,548 chunks. Disaster warnings 87, guides 1,927, product guides 219, research 185, textbooks 1,762, video transcripts 368. CIC, Hayleys and SAFE were added in that run. HARTI stayed at 2 reports because `harti.gov.lk` presented an expired certificate. FAO stored nothing: both downloads were the HTML repository shell, not the PDFs. Aphid-tagged images: 14.

## Corpus build handoff (2026-12-29)

The corpus build phase is complete. On 2026-12-29 the corpus held 14,441 chunks, of which 9,528 had no `metadata.crop`. Crop tags are an enhancement, not a blocker. Untagged chunks, including generic NIE chapters and multi-crop DOA guides that name no single crop, stay in the corpus; vector retrieval still finds them. DEA and DAPH remain local-only. HARTI stays on the daily retry until `harti.gov.lk` renews its expired certificate.

### Known gaps

- **NAICC books** (doa.gov.lk/naicc-books) are Google Drive links; Drive's robots.txt disallows `/uc` downloads.
- **meteo.gov.lk** is a single-page app whose `/api/` is disallowed; the same bulletins come from the DMC mirror.
- **NBRO** direct pages are not parsed; NBRO landslide warnings come through the DMC mirror.
- Direct meteo/NBRO source discovery and saved real-page HTML parser fixtures remain unimplemented; their hostnames could not be resolved during this change, so no fixtures were fabricated.
- **Grade 12–13 agriculture textbooks** are not on edupub.gov.lk. The NIE teachers' guides are indexed by `nie`. **CropLife Sri Lanka** blocks AI crawlers in robots.txt (`ai-train=no`, named AI bots disallowed). croplifesrilanka.com was also down (HTTP 522) when checked.
- **JICA** is covered through the SAFE project site; openjicareport.jica.go.jp is not crawled.
- **YouTube** search needs `YOUTUBE_API_KEY` (YouTube Data API v3 enabled). The Gemini key cannot call that API, and youtube.com robots.txt disallows scraping search results and caption tracks.
  Discovery prioritizes the Department of Agriculture's Krushi TV channel and Sinhala agriculture
  searches. The source attempts at most 50 captioned videos per run, filters entertainment and
  videos outside 60–1200 seconds, and labels generated transcripts `gemini_video` in metadata.
  Transcription uses `AGRI_INGEST_EMBEDDING_API_KEY`, including on dry runs, and fails when that key is unset.
  Run `npm run ingest -- --source youtube --limit 5 --dry-run` to inspect counts without writes
  or embedding calls. For a first ingest use `npm run ingest -- --source youtube --limit 50`.
  Every source stops before a document whose new chunks would exceed the remaining daily ingest
  budget. A free ingest key allows 1,000 texts per Pacific day. A paid ingest key
  (`AGRI_INGEST_PAID_KEY=true`) allows 50,000 unless `AGRI_DAILY_TEXT_CAP` is set. Each run logs
  the cap, texts used today, and the remaining allowance. `--max-embedding-texts N` can lower a
  YouTube run's allowance. Partial runs save a stop marker and leave the success checkpoint in place.
- **Gemini embeddings**: counted per text. A free key allows 1,000 texts per day per project, so a full crawl finishes over several daily runs. A paid ingest key removes that free-tier stop; the software ceiling remains as billing protection. Give ingestion and live queries keys from different Google projects: `AGRI_INGEST_EMBEDDING_API_KEY` for the CLI, `AGRI_QUERY_EMBEDDING_API_KEY` for `search_rag` (both fall back to `EMBEDDING_API_KEY`, then `GEMINI_API_KEY`). Each run logs `embedded N texts in M requests` per source and an `[embedding usage]` total, and stores the per-source numbers in `ingestion_state.last_stats.embedding`.

## Moving to Cohere embeddings

1. Deploy this code with `EMBEDDING_PROVIDER` still on Gemini. It writes Gemini vectors to `embedding_gemini` once that column exists.
2. Apply `docs/sql/73_embedding_cohere.sql`. Gemini vectors move to `embedding_gemini` and `embedding` becomes `vector(1024)`. `match_documents` searches the column that matches the query vector's size.
3. Run `npm run reembed` for the estimate, then `npm run reembed -- --run`.
4. Check retrieval quality, rerun the backfill for rows added meanwhile, then set `EMBEDDING_PROVIDER=cohere` with `COHERE_API_KEY`.

Cohere trial keys allow 1,000 API calls a month, and each farmer query embedding is one call.

## Running

```bash
npm run ingest -- --source slgap --since 2026-01-01   # one source, documents published since a date
npm run ingest -- --source disaster --all             # ignore state, refresh everything
npm run ingest -- --source doa,harti                  # several sources
npm run ingest -- --source weekly                     # every non-disaster source
npm run ingest -- --source safe --dry-run --limit 5   # parse and chunk only; no embeddings or writes
npm run ingest -- --source slgap --url <pdf-url> --refresh
AGRI_INGEST_LOCAL_HOSTS=true npm run ingest -- --source institute-guides   # DEA and DAPH, workstation only
npm run ingest:prod -- --source disaster              # compiled CLI (dist/ingestion/cli.js)
```

Flags: `--since YYYY-MM-DD`, `--all` (implies `--refresh`), `--refresh` (re-read documents already indexed;
unchanged chunks are still not re-embedded), `--limit N`, `--url`, `--no-ocr`, `--no-images`, `--dry-run`.

Needs poppler-utils (`pdftohtml`, `pdftotext`, `pdfimages`, `pdftoppm`) on the machine. tesseract.js
downloads `sin`/`tam`/`eng` traineddata into `.tessdata/` on first OCR.

### Scheduling

Set `DISASTER_CRON_ENABLED=true` (and `AGRI_WEEKLY_CRON_ENABLED=true`) where Inngest is connected. On the
1 GB VM, keep weekly runs (OCR-heavy) off and run them from a larger machine; the disaster job is light
(`pdftotext` only, heap capped at 384 MB). Without Inngest, a crontab works the same way:

```cron
0 */12 * * * cd /home/ubuntu/Price2New/PriceIntelligence/LankaPrice && node --max-old-space-size=384 dist/ingestion/cli.js --source disaster >> ~/logs/agri-disaster.log 2>&1
```

## How `search_rag` uses it

`src/graphs/farmer/agri-search.ts`, called from the `search_rag` case in `production-tools.ts`. The tool
schema the model sees is unchanged.

1. Price questions go straight to the archive path (`PRICE_QUESTION`).
2. Embed the query, call `match_documents` for 8 hits, keep scores at or above the provider's cutoff (`AGRI_MIN_SCORE_GEMINI` 0.35, `AGRI_MIN_SCORE_COHERE` 0.28). Each search logs the cutoff it applied.
3. Drop hits for another crop or district than the farmer named.
4. Questions about current conditions (today, now, warning…) are filtered to recent disaster-warning documents and require a warning whose `valid_until` is still in the future; otherwise fall back (`FRESH_DATA_NEEDED`).
5. The evidence judge (when available) drops background and irrelevant hits.
6. Return up to 3 blocks in the usual envelope (`id agri:<row>`, `title`, `source`, `text`, `url`, `relevanceType`) plus `image_urls` (≤ 3 per answer), `video_url`, `video_title`, `thumbnail_url`, duration metadata, dates and quality. Presented `videos[]` is capped at two and only tool-result video/thumbnail URLs pass provenance checks.
7. `get_weather_data` adds active, non-expired corpus warnings for a resolved district after weather observations; if none match, the weather response has no warning section.
8. When a farmer asks for a landslide or flood warning, none is active for the district and a current DMC situation report exists for it, the answer opens by saying so and shows that report with its date.

Any fallback runs the previous RAG path unchanged and records the reason as `meta.corpusMiss`.
Image URLs reach the answer through `presentation.ts`, which accepts `image_urls` keys.

## Tests

`tests/unit/agri_ingestion.test.ts` (chunker, robots, token budget, FM fonts, crops, disaster parsers,
source helpers, migration safety), `tests/unit/agri_writer.test.ts` (writer idempotency and metadata,
event replacement, repository with a mocked client, daily-quota stop), `tests/unit/agri_search.test.ts`
(vector hit, expiry filtering, RPC filters, active weather warnings and image/video passthrough through `search_rag`),
`tests/unit/agri_images_verify.test.ts` (answer video bounds/provenance and pest provenance languages),
and `tests/unit/agri_health.test.ts` (stale-source warning details).
