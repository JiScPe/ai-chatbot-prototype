# WMS Text-to-SQL Assistant & Chatbot

This Warehouse Management System (WMS) prototype turns inventory questions into read-only SQLite queries and uses the results to answer through a web chat. The project also contains a LINE integration prototype.

- [Run the web chat](#run-the-web-chat)
- [Project structure](#project-structure)
- [How a question becomes an answer](#how-a-question-becomes-an-answer)
- [Web chat API](#web-chat-api)
- [LINE integration prototype](#line-integration-prototype)

## Run the web chat

Use Node.js 18.17 or later. The app uses Express, SQLite via `better-sqlite3`, the OpenAI SDK with an OpenRouter endpoint, and a plain HTML, CSS, and JavaScript client.

1. From the project root, install dependencies with `npm install`.
2. Create `.env` from [`.env.example`](.env.example). Run `Copy-Item .env.example .env` in PowerShell or `cp .env.example .env` in Bash when setting up a new environment. Set `OPENROUTER_API_KEY` in `.env`. The example file lists the database path, port, model, endpoint, and timeout settings.
3. Run `npm run seed` to initialize the sample database. Seeding replaces the inventory tables and sample data at the configured `DB_PATH`. If you previously made the database file read-only on a Unix system, restore write permission before seeding.
4. Run `npm start` and open <http://localhost:3000>. Use your configured `PORT` if it differs from the default.

[`run.ps1`](run.ps1) and [`run.sh`](run.sh) also install dependencies, reseed the database, and start the web server.

## Project structure

| Path | Role |
| --- | --- |
| [`package.json`](package.json) | Dependencies and the seed and start commands |
| [`public/`](public/) | Web client in `index.html`, `app.js`, and `styles.css` |
| [`db/schema.sql`](db/schema.sql), [`db/seed.sql`](db/seed.sql) | SQLite schema and sample inventory |
| [`scripts/seed.js`](scripts/seed.js) | Creates or resets the database in one transaction |
| [`data/wms.db`](data/wms.db) | Default local SQLite database |
| [`src/server.js`](src/server.js), [`src/config.js`](src/config.js) | Web server started by `npm start` and its configuration |
| [`src/prompts.js`](src/prompts.js), [`src/llm.js`](src/llm.js) | SQL generation prompt and the two model calls |
| [`src/sqlValidator.js`](src/sqlValidator.js), [`src/db.js`](src/db.js) | SQL validation and read-only query execution |
| [`src/server_v2.js`](src/server_v2.js), [`src/config_v2.js`](src/config_v2.js), [`src/chatService.js`](src/chatService.js) | Prototype web and LINE server, draft settings, and shared chat pipeline |
| [`src/line/`](src/line/) | Prototype webhook, message formatting, API client, in-memory state, and test files |

## How a question becomes an answer

```mermaid
flowchart LR
    WEB["Web client"] -->|"POST /api/chat"| HTTP["Express"]
    HTTP --> GEN["Generate SQL"]
    GEN -->|"Clarification or out of scope"| RESULT["JSON response"]
    GEN -->|"SQL"| CHECK["Validate and prepare"]
    CHECK -->|"One retry for a repairable error"| GEN
    CHECK -->|"Read-only query"| DB[("SQLite")]
    DB --> ANSWER["Summarize rows"]
    ANSWER --> RESULT
```

1. The web endpoint accepts JSON bodies up to 16 KB. It strips control characters, limits questions to 500 characters, and keeps up to six recent history entries.
2. The first model receives the schema, sample queries, live warehouse zones and categories, and the question. It can ask for clarification or return an out-of-scope response before running a query.
3. The SQL validator accepts a single `SELECT` or `WITH` statement and checks table names against the inventory allow-list. SQLite prepares the statement and checks that it reads data and is read-only. The connection opens the existing database in read-only mode with `query_only` enabled and `trusted_schema` disabled. A repairable validation or execution error can trigger one regeneration attempt. The server writes structured audit logs for SQL execution and failures.
4. The query returns up to 200 rows. For an empty result, fixed database lookups may supply near-match hints. The second model receives up to 50 rows inside a data wrapper and turns them into a short answer. If that call fails, the server returns a fallback answer with the result table.

### Inventory schema

```mermaid
erDiagram
    PRODUCTS ||--o{ INVENTORY : "stocked as"
    LOCATIONS ||--o{ INVENTORY : "holds"

    PRODUCTS {
        int id PK
        text sku
        text name
        text category
        text unit_of_measure
        int reorder_level
    }

    LOCATIONS {
        int id PK
        text warehouse_zone
        text aisle
        text shelf
        text location_code
    }

    INVENTORY {
        int id PK
        int product_id FK
        int location_id FK
        int quantity
        text last_updated
    }
```

See [`db/schema.sql`](db/schema.sql) for the table constraints, generated location code, and indexes. [`example2.sql`](example2.sql) shows a reorder query for products stocked in Zone B.

## Web chat API

Send JSON to `POST /api/chat` with a `question` string and optional `history` entries with `role` and `content`.

```json
{
  "question": "How many units of SKU-1002 are left?",
  "history": []
}
```

An HTTP 200 response has type `answer`, `clarification`, or `out_of_scope`. An `answer` includes the executed SQL and result set. The model ID, request ID, wording, and timing below are examples.

```json
{
  "requestId": "3f0c1d8e-6a8b-4f3e-9d0e-2b1f7f0a9c11",
  "type": "answer",
  "answer": "There are 140 units of SKU-1002 in stock.",
  "options": [],
  "sql": "SELECT p.sku, SUM(i.quantity) AS total_on_hand FROM products p JOIN inventory i ON i.product_id = p.id WHERE p.sku = 'SKU-1002' GROUP BY p.sku",
  "data": {
    "columns": ["sku", "total_on_hand"],
    "rows": [{ "sku": "SKU-1002", "total_on_hand": 140 }],
    "rowCount": 1,
    "truncated": false,
    "hints": []
  },
  "meta": { "model": "gpt-4o-mini", "repairAttempts": 0, "latencyMs": 1840 }
}
```

A clarification supplies suggested follow-ups in `options`. Clarification and out-of-scope responses use `null` for `sql` and `data`.

```json
{
  "requestId": "b9777763-0c9a-496c-b7dd-4d0a4323add0",
  "type": "clarification",
  "answer": "Which item are you looking for? You can give a SKU, product name, or category.",
  "options": [
    "Locations of a specific SKU (e.g. SKU-1002)",
    "Everything stored in a zone (A, B or C)",
    "All products in a category (e.g. Packaging)"
  ],
  "sql": null,
  "data": null,
  "meta": { "model": "gpt-4o-mini", "repairAttempts": 0, "latencyMs": 690 }
}
```

`data.rowCount` counts the returned rows. `data.truncated` indicates whether the row limit cut the result short, and `data.hints` contains optional near-match suggestions. `meta` reports the model, repair attempts, and latency in milliseconds. Error responses from the chat handler use an `error` object with `code` and `message` plus a request ID. Rejected SQL returns HTTP 422.

## LINE integration prototype

`npm start` serves the web chat only. The LINE prototype currently fails to start. [`webhook.js`](src/line/webhook.js) imports module names that differ from the checked-in filenames, and [`server_v2.js`](src/server_v2.js) imports `config.js` while the LINE settings live in [`config_v2.js`](src/config_v2.js). The LINE unit test file also refers to paths that do not resolve in this checkout.

The prototype defines `POST /webhooks/line` and routes accepted questions to the same `chatService.js` function used by the prototype web endpoint.

1. Verify the `x-line-signature` header using HMAC-SHA256 over the raw request body. Acknowledge accepted requests with HTTP 200 before processing events.
2. Queue events per chat, deduplicate by `webhookEventId`, and check allow-lists and per-user rate limits for questions. In groups, address the bot with a mention or the `/wms` prefix. One-to-one chats can show a loading animation.
3. Run the shared SQL pipeline and format its response as text, an optional Flex table, or quick replies. Use the Reply API first when a reply token is available. The Push API fallback supplies `X-Line-Retry-Key`.

The draft settings use `LINE_CHANNEL_SECRET` and `LINE_CHANNEL_ACCESS_TOKEN` to enable the webhook. User and group access, SQL visibility, and rate limits are defined in [`config_v2.js`](src/config_v2.js).
