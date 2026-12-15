# Lanka Price — AI agent

Express + LangGraph API for Sri Lankan farmers: market prices, season context, research, and crop investigation. Deployed to the Oracle VM via GitHub Actions (`.github/workflows/deploy.yml`).

## Stack

- **Runtime:** Node.js 22, TypeScript, Express
- **Agent:** LangGraph / LangChain, DeepSeek (default) or Gemini
- **Data:** Supabase Postgres (Prisma), optional weather via OpenWeatherMap
- **Jobs:** Inngest for ingestion / async work

## Layout

```
src/
  api/                 HTTP + SSE (`/api/ai/query`, crop routes, `/health`)
  graphs/farmer/       Main farmer graph, tools, prompts, verification
  graphs/crop/         Crop investigation subgraph
  infrastructure/      Supabase, weather, embeddings, vector store
  tools/               Price and domain tools
  claims/              Atomic claim verification
docs/sql/              Reviewed additive SQL (not auto-migrated)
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

## Deploy

Push to `main` on `lanka-price/ai-agent` runs deploy: build → SCP `dist` to the VM → `systemctl restart lankaprice-agent` → `GET /health`.

Health (on the VM): `http://127.0.0.1:3100/health`

## Honesty rules

- Official **`price`** rows are observed wholesale values only.
- Do not invent future HARTI prices; forecasts stay separate and labeled when used.
