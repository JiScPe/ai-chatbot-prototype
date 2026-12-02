# WMS Text-to-SQL Assistant & Chatbot

This Warehouse Management System (WMS) prototype answers Thai and English inventory questions in Thai. Use the web chat or LINE to look up stock, storage locations, and reorder status in a read-only SQLite database.

- [Run the web chat](#run-the-web-chat)
- [Project structure](#project-structure)
- [How a question becomes an answer](#how-a-question-becomes-an-answer)
- [Web chat API](#web-chat-api)
- [Run the LINE integration](#run-the-line-integration)
- [Maintain the warehouse vocabulary](#maintain-the-warehouse-vocabulary)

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
| [`src/server.js`](src/server.js), [`src/config.js`](src/config.js) | HTTP server and configuration for web chat and LINE |
| [`src/prompts.js`](src/prompts.js), [`src/llm.js`](src/llm.js) | SQL generation prompt and the two model calls |
| [`src/sqlValidator.js`](src/sqlValidator.js), [`src/db.js`](src/db.js) | SQL validation and read-only query execution |
| [`src/chatService.js`](src/chatService.js) | Shared chat pipeline for web chat and LINE |
| [`src/line/`](src/line/) | LINE webhook, message formatting, API client, and in-memory state |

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
2. The first model receives the schema, sample queries, live warehouse values, the Thai and English warehouse vocabulary, and the question. It can ask for clarification or return an out-of-scope response before running a query.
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
  "question": "เช็กสต็อก SKU-1002",
  "history": []
}
```

An HTTP 200 response has type `answer`, `clarification`, or `out_of_scope`. An `answer` includes the executed SQL and result set. The model ID, request ID, wording, and timing below are examples.

```json
{
  "requestId": "3f0c1d8e-6a8b-4f3e-9d0e-2b1f7f0a9c11",
  "type": "answer",
  "answer": "SKU-1002 มียอดคงเหลือ 140 หน่วย",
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
  "answer": "ต้องการค้นหาสินค้ารายการไหน ระบุ SKU ชื่อสินค้า หรือหมวดสินค้าได้เลย",
  "options": [
    "ตำแหน่งจัดเก็บ SKU-1002",
    "สินค้าที่จัดเก็บในโซน B",
    "สินค้าหมวดบรรจุภัณฑ์"
  ],
  "sql": null,
  "data": null,
  "meta": { "model": "gpt-4o-mini", "repairAttempts": 0, "latencyMs": 690 }
}
```

`data.rowCount` counts the returned rows. `data.truncated` indicates whether the row limit cut the result short, and `data.hints` contains optional near-match suggestions. `meta` reports the model, repair attempts, and latency in milliseconds. Error responses from the chat handler use an `error` object with `code` and `message` plus a request ID. Rejected SQL returns HTTP 422.

## Run the LINE integration

1. Set `LINE_CHANNEL_SECRET` and `LINE_CHANNEL_ACCESS_TOKEN` in `.env`.
2. Add permitted user IDs to `LINE_ALLOWED_USER_IDS` and permitted group or room IDs to `LINE_ALLOWED_GROUP_IDS`. Separate IDs with commas. In groups and rooms, both the chat ID and the sender ID must be allowed. For a test channel, `LINE_ALLOW_ALL=true` grants access to all users.
3. Run `npm start` and register the public HTTPS URL ending in `/webhooks/line` in the LINE Developers Console. Select **Verify** to check the connection.
4. In a direct chat, send `เช็กสต็อก SKU-1002`. In a group, mention the bot or send `/wms เช็กสต็อก SKU-1002`. Replies use Thai in both conversations.

Send `ช่วยเหลือ` or `help` to see examples. Send `ล้างประวัติ` or `reset` to clear the current chat's conversation context. Both commands accept an optional leading slash. In a group, use `/wms` or mention the bot before the command.

Run `node --test` to exercise the web API and webhook with a temporary sample database and simulated model and LINE APIs.

## Maintain the warehouse vocabulary

The [warehouse ontology](data/wms-ontology.json) defines Thai and English labels for the terms in the [WMS glossary](GLOSSARY.md). For example, users can ask for `สินค้าหมวดบรรจุภัณฑ์` to find products in the `Packaging` category.

1. Find the concept by its `id`. Keep existing IDs stable. Set its main labels in `preferred.th` and `preferred.en`. Add other terms people use in `aliases.th` and `aliases.en`.
2. If you add a relationship, set its `type` and use the related concept's ID as its `target`. For a category, set `categoryValue` to the exact category value in SQLite. A category concept participates in matching when that value exists in the database.
3. Run `node --test` and try a question that uses the new term. Restart the server to load the file after an edit.

Users can identify a product by SKU or the name stored in SQLite. If a name cannot be mapped to a product with confidence, the assistant asks for the SKU or name in the system before running a lookup.
