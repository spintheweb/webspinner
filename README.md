# Webspinner

Webspinner is an open-source (`AGPL-3.0-or-later`) Node.js runtime for **systems orchestration through portals**. It loads a declarative **WBOL** (Webbase Ontology Language) Webbase and coordinates autonomous databases, APIs, services, and AI agents through a unified, role-governed web interface.

*Figure 1*: Webspinner portal with Spin the Web Studio active.

![Webspinner Studio screenshot](./public/media/stwStudio.png)

## Core Concepts

- **Webbase:** A declarative WBOL `1.1` model defining portal structure, navigation, localization, role-based visibility (RBV), governance metadata, connector bindings, and layouts.
- **Webbaselet:** A reusable, independently versioned WBOL module (such as a domain suite or built-in `Common` / `Studio`) linked into a host portal.
- **Connector:** An adapter binding portal contents and actions to external SQL/NoSQL databases, REST/OData APIs, mail servers, read-only filesystems, Node launchers, or in-process runtime resources.

## Database connectors and data actions

Database connector types are adapters, not the connector model itself. The runtime supports MySQL (`mysql`), PostgreSQL (`postgres`), SQL Server (`mssql`), and MongoDB (`mongodb`), alongside API and Node connectors.

SQL connector commands, including `stwsubmit`, are expanded with WBPL before execution. Quote and validate values according to the SQL dialect; unquoted placeholders insert raw SQL and must be restricted to trusted values.

SQL `stwinsert`, `stwupdate`, and `stwdelete` buttons must specify a connector and command explicitly, and the layout must specify the key with `\s('key="..."')`. The command may be either:

- A single-table `SELECT` with simple column names (or `*`). Webspinner executes it as a zero-row derived query to discover writable fields; the configured key is also allowed even if not selected. Submitted fields outside this set are ignored. Update and delete require a nonempty submitted key. Insert omits an empty key and lets the database apply its default; values are bound as strings and conversion errors come from the database.
- A complete connector-specific stored-procedure invocation (`CALL` for MySQL/PostgreSQL, `EXEC` or `EXECUTE` for SQL Server). Submitted fields are available as WBPL placeholders in the command. Quote placeholders according to the SQL dialect; WBPL escapes values inside quoted placeholders. Update and delete still require a nonempty submitted key. Insert procedures must return the new key as the first column of the first result row.

The SELECT used for field discovery must be valid as a derived query in the connector's dialect. Its WHERE clause does **not** constrain generated updates or deletes: those match only the configured key. Enforce row-level write authorization independently.

For either SQL insert path, the resulting key is available to an action redirect parameter such as `p('id;@@stwkeyvalue')`. A keyed form with no result row shows its insert action; with a nonempty key it shows its update and delete actions.
SQL tables do not generate an implicit bulk-update button; provide an explicit action button with its connector and command.

SQL content uses native SQL. For MongoDB, content queries use JSON Extended JSON with a collection name and optional query options, for example:

```json
{"collection":"customers","filter":{"status":"active"},"projection":{"name":1},"limit":50}
```

MongoDB CRUD actions use the query's `collection` and optional `filter`, plus submitted form fields. Update and delete actions target the configured key field (default `_id`); updates apply submitted fields with `$set`. A 24-character hexadecimal `_id` submitted by a form is treated as an ObjectId.

Users with the `root` or `leaddeveloper` role can force a full connector reload and reconnect all configured databases with `POST /wbol/connectors/reconnect`. This reconnects every configured database connector, not only failed ones; failures are returned in the response.

## Run Webspinner

Webspinner requires Node.js 22.18 or later. From this repository:

```bash
npm ci
npm start
```

The server listens on port 8000 by default. Set `PORT`, `HOST`, and optionally `CERTFILE` and `KEYFILE` in the environment or `.env` file to configure the listener.

`SESSION_TIMEOUT` is the inactivity timeout in hours (default `1`; fractional values of at least one millisecond are accepted). HTTP requests, WebSocket messages, and heartbeat responses keep a session active. Sessions without a WebSocket also expire; inactive sessions are swept at least every 30 seconds, and an expired session cannot be reused in the meantime. After the last WebSocket closes, the session is removed after 30 seconds unless it reconnects sooner or times out first. Expiration releases Studio locks and reservations; memory is reclaimed by the JavaScript garbage collector.

Set `TRUST_PROXY=true` only behind a trusted reverse proxy that overwrites
`X-Forwarded-Proto` and prevents clients from directly reaching Webspinner.
This lets Webspinner use the external HTTP or HTTPS scheme; it defaults to `false`.

For local development, run `npm run dev:tasks` to watch and merge styles and
sync `../schemas/wbol.xsd` to `public/schemas/wbol.xsd`.

Set `ALLOW_DEV=true` to enable developer access and `ALLOW_ROOT=true` to enable root access. Both default to `false`; disabled roles are removed from authenticated sessions. `ALLOW_DEV=false` removes the `developer`, `leaddeveloper`, and `seo` roles and prevents Studio from loading. `ALLOW_AI` also defaults to `false`; set it to `true` to enable Studio assistant requests and proposal application.

Successful logins with an effective `developer` role automatically open Studio at `/stws`, including LeadDeveloper and root accounts when developer access is enabled. Other accounts retain the form's normal login redirect.

Content rendering errors are logged. Developer sessions see an error dialog and rendering continues; other sessions do not see error details and rendering stops for the current request.

`DEPLOYED` defaults to `true`. In deployed installations, the Studio webbaselet is hidden from the webbase tree and the Common webbaselet is visible but read-only. Both project-managed webbaselets are protected from editing because updates overwrite them. Set `DEPLOYED=false` for local development to view and edit both webbaselets; Studio still requires `ALLOW_DEV=true`. Restart after changing these settings.

With `DEPLOYED=false`, Node connector scripts run directly with Webspinner's OS permissions and environment, without a launcher or timeout. They can access Webspinner's credentials and files; use this mode only in a trusted development environment. Deployed installations require a restricted launcher.

When Studio is enabled, its controls stay in the top-level page while the live
portal preview runs in a same-origin iframe. This separates their DOM and styles;
it is not a security boundary.

Root can read and update the active environment file through `GET /wbol/configuration` and `PATCH /wbol/configuration` (a JSON object of environment names and string values). The configuration page edits `HOST` and `ALLOW_DEV`. Changes require a restart; existing process environment variables take precedence over the file. Docker stores `.env.docker` in its persistent `.data` volume.

## Studio assistant

The optional Spin the Web Assistant runs separately on the same host (`127.0.0.1`) and supports a local/configured Ollama model or the Gemini Interactions API (when `GEMINI_API_KEY` is configured and cloud use is permitted). Set a shared random `STW_ASSISTANT_TOKEN` of at least 32 characters in both services; `STW_ASSISTANT_PORT` defaults to 11435. Set `ALLOW_AI=true` and enable developer access to use the AI Assistant tab in the sidebar. The assistant UI is ordinary Studio content (see `webbaselets/stwStudio.wbol`) backed by the reserved in-process `assistant` connector, so the token never reaches the browser.
Enter an element UUID, confirm context sharing, and send a question or edit request. The conversation is stored in the session and shown by the Conversation content. Review the Proposed changes content before selecting **Apply proposal**.

The assistant can propose updates to an element's `name`, `slug`, `metadata`, `query`, `layout`, `params`, `cssClass`, or `targetUuid`, as well as new child `Area`, `Page`, and `Content` elements via `creates`. It writes only to uniquely identified elements in the configured local Webbase, Common or Studio WBOL sources; remote, downloaded and ambiguous sources cannot be saved. If the running element or source changed since the proposal, request a new proposal. Queries are never executed by the assistant, but a saved query or layout can execute when the portal renders. Generated WBOL, layouts and queries require careful developer review. Saving checks WBOL round-tripping and uses Webspinner's layout parser; it does not perform full XSD validation. This version does not delete or move existing elements.

## License

Webspinner is licensed under the [GNU Affero General Public License v3.0 or later (`AGPL-3.0-or-later`)](./LICENSE).

Running an unmodified Webspinner does not place AGPL terms on your own WBOL webbases, data, or external backend services. If you modify Webspinner itself and distribute it or make the modified version available over a network, you must make the corresponding source code available under the same license.

## Learn more
Explore WBOL and the Webspinner architecture:

- Book: https://github.com/spintheweb/book
- Wiki: https://github.com/spintheweb/webspinner/wiki
- Schemas: https://github.com/spintheweb/schemas
