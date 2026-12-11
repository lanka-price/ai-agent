# Lanka Price — Agentic Agriculture Intelligence Platform

A stateful, agentic agricultural intelligence platform engineered specifically for Sri Lankan farmers, agronomists, and commodity traders.

Built from scratch using **Node.js**, **TypeScript**, **Express**, **LangGraph.js**, **LangChain**, **Prisma ORM (Supabase PostgreSQL + pgvector)**, **Cheerio**, **Inngest**, **Pino**, and **Vitest**.

---

## Architecture Overview

```text
                                WEB / SSE CLIENT
                                       │
                                       ▼
                                  Express API
                   (/api/ai/query, /api/ai/crop/*, /api/ai/research)
                                       │
                                       ▼
                                ROOT LANGGRAPH
               (Understand Request → Plan → Route → Subgraphs)
                                       │
            ┌──────────────────────────┼──────────────────────────┐
            ▼                          ▼                          ▼
      Market Graph                 Crop Graph               Research Graph
  (DB → Analytics →          (Human-In-The-Loop,         (Plan → Query Gen →
   Explanation → Verify)     Interrupt/Resume,            Discovery → Fetch →
                             Hypotheses & 0.95 Target)    Cheerio → Evidence)
            │                          │                          │
            └──────────────────────────┼──────────────────────────┘
                                       ▼
                           LangChain Deterministic Tools
                     (Price DB, Weather, Search, RAG pgvector)
                                       │
                        ┌──────────────┴──────────────┐
                        ▼                             ▼
             Supabase PostgreSQL + pgvector     Web Documents
             (Prisma Schema & Hybrid FTS)     (Custom Fetch/Cheerio)
                                                      │
                                                      ▼
                                              Inngest Ingestion
                                         (Durable Background Jobs)
```

---

## Critical Architectural Invariants

1. **Price Hallucination Rate = 0**: Price data originates strictly from verified database records. If missing, the platform returns `"No verified price data available."` without inventing figures.
2. **Crop Investigation Question Budget**: Clarifications strictly capped at 3–5 typical turns (soft max 6, 7th only for safety-critical cases). Never loops or asks endless questions.
3. **Genuine $\ge 0.95$ Case Understanding**: Case understanding represents diagnostic completeness (not disease probability), and is never artificially inflated.
4. **Duplicate Question Target = 0**: Previously asked questions are actively excluded via the deterministic scoring engine.
5. **Deterministic Code for Arithmetic**: Pure TypeScript handles percentages, moving averages, standard deviation, Z-score anomalies, unit normalization, and market spread.
6. **Correlation vs. Causation Guard**: An assertion that weather caused price rises requires verified market supply constriction evidence; otherwise marked `PARTIAL`.
7. **No Commercial Search APIs**: Fully self-contained discovery provider with a Sri Lankan agriculture domain registry, undici fetch engine with size bounds and rate limits, and Cheerio DOM heuristics.

---

## Vertical Slices Verified

- **Slice A (Direct Price Lookup)**: `"What is today's chilli price in Dambulla?"` → DB tool → Structured price response (no research agent invoked).
- **Slice B (Price Explanation)**: `"Why did tomato prices rise this month?"` → DB lookup → Analytics → Research graph → Claim verification → Structured trend explanation.
- **Slice C (Crop Investigation)**: `"My chilli new leaves are curling and small white insects are underneath."` → Structured observations → Differential hypotheses → 1 discriminating question → Interrupt → User responds → Resume → Case understanding reaches $\ge 0.95$ → Interactive diagnosis result with immediate actions and action affordances.
- **Slice D (Sinhala Crop Case)**: `"මගේ මිරිස් අලුත් කොළ ටික වකුටු වෙලා. කොළ යට පොඩි සුදු මැස්සො වගේ ඉන්නවා."` → Complete interaction maintained strictly in Sinhala.
- **Slice E (Agriculture Research)**: `"Research recent Sri Lankan factors affecting onion prices."` → Research plan → Source discovery → Fetch → HTML extraction → Evidence synthesis → Source-backed report.

---

## Quick Start

### 1. Install Dependencies
```bash
npm install
```

### 2. Generate Prisma Client
```bash
npm run prisma:generate
```

### 3. Run All Vitest Tests
```bash
npm test
```
Runs 37 automated tests across 11 test suites covering all analytics, HTML parser fixtures, claim verification, integration, and vertical slices.

### 4. Run Evaluation Harness
```bash
npm run eval
```
Evaluates critical invariants (price hallucination = 0, schema-invalid responses = 0, budget violations = 0, duplicate questions = 0).

### 5. Start Development Server
```bash
npm run dev
```
Starts Express API on port 3000.
