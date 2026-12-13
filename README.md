# MAMS — Matrix Agentic Money System

Scaffold de un sistema multi-agente en **Node.js + TypeScript** con un dashboard web para monitoreo. El objetivo del repo es demostrar una orquestación de agentes (director + agentes especializados), bus de mensajes en memoria, memoria compartida y una capa opcional de enriquecimiento por LLM.

> **Importante:** este proyecto es una **simulación/scaffold**. Las métricas de “revenue” provienen de un ledger simulado (reglas/datos generados por el propio sistema) salvo que integres fuentes reales. No conecta con plataformas externas por defecto ni ejecuta transacciones reales.

## Qué incluye

- **Orquestador** (`src/orchestrator.ts`) que inicializa agentes, ejecuta un loop de salud/dashboard y enruta tareas.
- **Director** (`src/director.ts`) para planificación, evaluación de oportunidades, aprobación humana/automática y seguimiento de objetivos.
- **Agentes especializados** (`src/agents.ts`): researcher, creator, marketer, sales, analyst, quality, compliance, finance.
- **Bus de mensajes en memoria** (`src/messageBus.ts`) con asignación de tareas y cola por agente.
- **Memoria compartida en memoria** (`src/memory.ts`) para coordinación rápida entre agentes.
- **Persistencia SQLite** (`src/persistence.ts`) para sobrevivir reinicios (tareas, decisiones, revenue, alertas y snapshots).
- **API HTTP + dashboard** (`server.ts`, `public/index.html`).

## Requisitos

- Node.js >= 20
- npm

## Inicio rápido

```bash
npm install
cp .env.example .env
npm run dev
```

Luego abre `http://localhost:3000`.

## Scripts

```bash
npm run dev        # servidor + orquestador en modo desarrollo (tsx)
npm run typecheck  # verificación de tipos (incluye tests)
npm test           # tests (node:test + tsx)
npm run build      # compila a dist/ y copia public/
npm start          # ejecuta dist/server.js
```

## Variables de entorno

Ver `.env.example`. Variables soportadas:

| Variable | Descripción | Default |
|---|---|---|
| `PORT` | Puerto HTTP del servidor/dashboard | `3000` |
| `LOG_LEVEL` | Nivel de log (informativo) | `INFO` |
| `OPENAI_API_KEY` | API key para endpoint OpenAI-compatible (opcional) | vacío |
| `OPENAI_BASE_URL` | Base URL OpenAI-compatible (opcional) | vacío |
| `OPENROUTER_MODEL` | Modelo a usar cuando el LLM está habilitado | `openai/gpt-4o-mini` |
| `AUTO_APPROVAL_LIMIT` | Límite de auto-aprobación del director | `100` |
| `MAX_DAILY_SPEND` | Presupuesto diario máximo (simulado) | `500` |
| `REVENUE_TARGET` | Objetivo mensual de revenue (simulado) | `10000` |
| `MAMS_DB_PATH` | Ruta del archivo SQLite para persistencia local | `data/mams.db` |
| `MAMS_DB_DRIVER` | Driver de persistencia (`sqlite` o `postgres`) | auto |
| `MAMS_DATABASE_URL` | Connection string Postgres (o usar `DATABASE_URL`) | vacío |
| `MAMS_API_TOKEN` | Token opcional para proteger endpoints mutantes (`Bearer` / `x-api-key`) | vacío |
| `TICK_SECRET` | Secreto opcional para `/api/tick` (también acepta `MAMS_API_TOKEN`) | vacío |
| `MAMS_RATE_LIMIT_WINDOW_MS` | Ventana de rate limit en memoria (mutaciones) | `60000` |
| `MAMS_RATE_LIMIT_MAX` | Máximo de requests mutantes por ventana/IP/ruta | `120` |

Si `OPENAI_API_KEY` y `OPENAI_BASE_URL` no están configurados, el sistema corre en modo **rules-only** (determinista, sin llamadas externas).

## API

- `GET /api/health` — estado básico del servicio.
- `GET /api/status` — estado del orquestador y agentes.
- `GET /api/dashboard` — payload agregado para el dashboard.
- `GET /api/revenue` — ledger de revenue (simulado).
- `POST /api/tasks` — encola una tarea para un agente.
  - body: `{ "task_type": "...", "agent_id": "...", "description": "...", "input_data": {} }`
- `POST /api/strategies/:name` — ejecuta una estrategia (`content_scale`, `market_expansion`, `conversion_boost`, `full_growth`).
- `GET /api/approvals` — decisiones pendientes de aprobación humana.
- `POST /api/approvals/:id/approve` — aprueba una decisión.
- `POST /api/approvals/:id/reject` — rechaza una decisión.
- `POST /api/tick` — ejecuta un ciclo on-demand (útil en serverless). Si `TICK_SECRET`/`CRON_SECRET` o `MAMS_API_TOKEN` están configurados, requiere secreto/token (`x-tick-secret`, `x-api-key`, `Authorization: Bearer ...` o `?secret=` para tick).

## Deploy

### Camino 1: proceso Node persistente (recomendado)

Este es el modo que mejor encaja con el diseño actual (estado en memoria + loops del orquestador).

**Docker / Docker Compose**

```bash
cp .env.example .env
docker compose up --build
```

Dashboard/API en `http://localhost:3000`.

**Render / Railway / VPS / cualquier host Node**

- Build: `npm install && npm run build`
- Start: `npm start`
- Health check: `/api/health`

Se incluye `render.yaml` (Render Blueprint) y `Procfile` como base.

> Nota: en planes que "duermen" el servicio (free tiers), el estado en memoria se pierde al reiniciar.

### Camino 2: Vercel (serverless / demo)

Se incluye `vercel.json` + `api/index.ts` para desplegar la API/dashboard en Vercel.

- El dashboard estático (`public/`) se sirve desde CDN.
- Las rutas `/api/*` se atienden por la función serverless.
- El orquestador corre en modo **on-demand** (sin `setInterval` en background), porque el entorno serverless es efímero.
- Para procesar tareas/actualizar estado en este modo, llamá `POST /api/tick` (manualmente, desde un cron externo, o con Vercel Cron si tu plan lo permite).
- Para persistencia en Vercel/stateless, configurá `MAMS_DATABASE_URL` (o `DATABASE_URL`) con Postgres (Neon/Supabase/Vercel Postgres). Si no, se usa SQLite local y puede perderse en cold starts.

Limitaciones de este camino (por diseño actual):
- Sin DB externa configurada, el estado en filesystem serverless puede perderse entre cold starts/instancias.
- No hay worker persistente en background; el procesamiento depende de invocaciones/ticks.

Para producción en Vercel: API stateless + Postgres + cron/tick (o worker dedicado).

## Estructura

```text
.
├── api/index.ts              # Entrypoint serverless para Vercel
├── server.ts                 # API HTTP + arranque del servidor Node
├── public/index.html         # Dashboard
├── src/
│   ├── agents.ts             # Agentes especializados
│   ├── baseAgent.ts          # Clase base de agentes
│   ├── config.ts             # Configuración/env
│   ├── director.ts           # Agente director (decisiones/revenue goals)
│   ├── llmService.ts         # Enriquecimiento opcional vía LLM
│   ├── memory.ts             # Memoria compartida en memoria
│   ├── messageBus.ts         # Bus de mensajes/tareas
│   ├── orchestrator.ts       # Orquestador del sistema
│   ├── persistence.ts        # Persistencia SQLite
│   └── revenue.ts            # Ledger de revenue (simulado)
├── tests/                    # Tests (node:test)
├── Dockerfile
├── docker-compose.yml
├── render.yaml
├── vercel.json
└── .env.example
```

## Notas de diseño / limitaciones conocidas

- **Persistencia pluggable:** por defecto SQLite local (`MAMS_DB_PATH`). Para entornos stateless/serverless se puede usar Postgres configurando `MAMS_DATABASE_URL` (o `DATABASE_URL`) / `MAMS_DB_DRIVER=postgres`. La memoria de trabajo en proceso sigue siendo efímera.
- **Simulación:** no hay integraciones reales con canales de pago/publicidad/CRM; los resultados de agentes son reglas deterministas (con enriquecimiento opcional por LLM).
- **Seguridad:** los endpoints mutantes soportan auth por token (`MAMS_API_TOKEN`) y rate limit en memoria. Si vas a exponer la API, configurá `MAMS_API_TOKEN` (y `TICK_SECRET` para cron), además de controles de red/WAF según el entorno. RBAC multiusuario/almacenamiento de secretos queda fuera de scope.
- **Aprobaciones:** las decisiones que superan el umbral humano quedan en estado `awaiting_human_approval` y se resuelven vía API.

## Desarrollo

Antes de dar un cambio por listo:

```bash
npm run typecheck
npm test
npm run build
```
