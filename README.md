# Lanka Price — AI agent

Express + LangGraph API for Sri Lankan farmers: market prices, season context, research, and crop investigation. Deployed to the Oracle VM via GitHub Actions (`.github/workflows/deploy.yml`).

## Stack

- **Runtime:** Node.js 22, TypeScript, Express
- **Agent:** LangGraph / LangChain, DeepSeek (default) or Gemini
- **Data:** Supabase Postgres (Prisma), optional weather via OpenWeatherMap
- **Jobs:** Inngest for ingestion / async work
- **Agri knowledge corpus:** Supabase `agri_documents` (pgvector + full-text hybrid search) behind `search_rag`; see [docs/agri-corpus.md](docs/agri-corpus.md)

## Layout

```
src/
  api/                 HTTP + SSE (`/api/ai/query`, crop routes, `/health`)
  graphs/farmer/       Main farmer graph, tools, prompts, verification
  graphs/crop/         Crop investigation subgraph
  infrastructure/      Supabase, weather, embeddings, vector store
  tools/               Price and domain tools
  claims/              Atomic claim verification
  ingestion/           Agri corpus crawler, parsers, chunker, embedder, writer, CLI, schedule
docs/sql/              Reviewed additive SQL (not auto-migrated)
docs/agri-corpus.md    Agri corpus pipeline, sources, gaps and how to run it
prisma/                Schema (production migrates via reviewed SQL only)
eval/                  Offline eval corpus + runner
```

## Setup

```bash
cp .env.example .env
npm install
npm run prisma:generate
npm run build
npm start          # serves dist/api/server.js
# or
npm run dev        # tsx watch
```

### Important env

| Variable | Purpose |
|----------|---------|
| `SUPABASE_URL` / keys | Live price + DB access |
| `DATABASE_URL` / `DIRECT_URL` | Prisma |
| `MODEL_PROVIDER` | `deepseek` (prod) or `gemini` |
| `DEEPSEEK_API_KEY` / `GEMINI_API_KEY` | LLM credentials |
| `WEATHER_PROVIDER` | `openweathermap` \| `weatherapi` \| `unconfigured` |
| `WEATHER_API_KEY` | Weather API key |
| `PORT` | Local default `3000`; VM unit often forces `3100` |
| `EMBEDDING_PROVIDER` / `EMBEDDING_API_KEY` | Agri corpus embeddings (768-d; key defaults to `GEMINI_API_KEY`) |
| `COHERE_API_KEY` | Cohere key for 1024-d agri corpus embeddings when `EMBEDDING_PROVIDER=cohere` |
| `AGRI_MIN_SCORE_GEMINI` / `AGRI_MIN_SCORE_COHERE` | Minimum agri corpus relevance score per embedding provider (defaults 0.35 / 0.28) |
| `AGRI_INGEST_EMBEDDING_API_KEY` | Optional separate key for bulk ingestion |
| `DISASTER_CRON_ENABLED` / `AGRI_WEEKLY_CRON_ENABLED` | Inngest cron for disaster (12 h) and weekly corpus refresh |
| `PERSISTENT_SESSION_MEMORY_ENABLED` | Durable conversation focus + research case across restarts (docs/sql/72_agent_session_memory.sql); falls back to in-memory when the table is absent |
| `YOUTUBE_API_KEY` | YouTube Data API key for the video source |

Never commit `.env`.

## Scripts

| Command | What it does |
|---------|----------------|
| `npm run build` | `tsc` → `dist/` |
| `npm start` | Run compiled API |
| `npm run dev` | Watch mode |
| `npm test` | Vitest unit tests |
| `npm run eval` | Eval corpus runner |
| `npm run ingest:once` | One-shot ingest script |
| `npm run ingest -- --source <key\|weekly\|all>` | Agri corpus ingestion ([docs/agri-corpus.md](docs/agri-corpus.md)) |
| `npm run ingest:prod -- --source disaster` | Same, from the compiled `dist/` |

## Deep research reports

`POST /api/ai/research` accepts `{ "topic": "...", "language": "en" }` (also `si` or `ta`) and returns the research response with a structured `response.report` and a ready-to-render `response.report.markdown`. The report connects verified findings to evidence IDs and source citations, records the search queries and stop reason, and lists evidence gaps, conflicts, and limitations. The workflow checks structured records and the Supabase hybrid vector/full-text corpus before bounded external discovery; missing evidence is reported as a gap, not as proof that no source exists.

## Deploy

Push to `main` on `lanka-price/ai-agent` runs deploy: build → SCP `dist` to the VM → `systemctl restart lankaprice-agent` → `GET /health`.

Health (on the VM): `http://127.0.0.1:3100/health`

## Honesty rules

- Official **`price`** rows are observed wholesale values only.
- Do not invent future HARTI prices; forecasts stay separate and labeled when used.
