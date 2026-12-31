# Spin the Web — Deployment

This folder contains Docker and native server tooling for deploying the Webspinner runtime.

## Quick start (Docker — local only)

Build the image locally (no registry push) and run it:

```bash
# 1) Build locally and load into your Docker engine
bash deployment/build-docker.sh

# 2) Run the ready-to-go image with persistent data (or pass --run to build-docker.sh)
docker run -d \
	--name webspinner-adventureworks \
	--restart unless-stopped \
	-p 127.0.0.1:8080:8080 \
	-v webspinner-data:/app/.data \
	ghcr.io/spintheweb/webspinner:latest
```

Notes:
- Images are tagged locally as `ghcr.io/spintheweb/webspinner:latest` by default (single local architecture for `--load`). They are not pushed anywhere unless you explicitly use `--push` (which defaults to `linux/amd64,linux/arm64`). Pass `--run` (and optionally `--port <port>`) to start the container right after building.
- A new empty volume receives the clean **Webspinner** starter webbase in `/app/.data` (default), the **AdventureWorksLT** sample webbase in `/app/.data/.sample`, embedded PostgreSQL cluster (`/app/.data/pgdata`) with the `adventureworkslt` database (loaded on first boot from the bundled `AdventureWorksLT2025.ddl`), auto-generated `STW_ASSISTANT_TOKEN`, and Gemini-ready Docker settings. Existing volume files and databases are preserved on restart and never overwritten.
- Open `http://localhost:8080` to browse the starter Welcome page (Top bar, Hero, Menus, Breadcrumbs, Users, Configuration), and `http://localhost:8080/ai-setup` for the guided Gemini AI Assistant setup page.
- To switch between **Portal (`.data`)** and **AdventureWorksLT (`.sample`)** or restart Webspinner, sign in as `root`, open Studio (`Alt+F12`), and go to **Settings → Server**.
- Starter demo accounts (all password-protected accounts use password `password`): `root`, `john.a` (administrator), `john.h` (lead developer), `john.d` (developer), `john` (user). AdventureWorksLT sample accounts (also password `password`): `root`, `admin`, `leaddev`, `dev`, `employee`, `customer` (Catherine Abel, ID `29485`).
- Embedded PostgreSQL listens only on container loopback (`127.0.0.1:5432`) and registers the `adventureworkslt` connector (database `adventureworkslt`, role `webspinner`) in both `/app/.data/connectors.json` and `/app/.data/.sample/connectors.json` on first boot. Set `EMBEDDED_POSTGRES=false` if you want to connect to an external database instead. Set `ADVENTUREWORKSLT_SQL` to override the bundled `AdventureWorksLT2025.ddl` seed script path.
- Docker settings are stored in `/app/.data/.env.docker` and survive container recreation (`ALLOW_DEV=true`, `ALLOW_ROOT=true`, `ALLOW_AI=true`, `STW_ASSISTANT_PROVIDER=gemini`, `STW_ASSISTANT_MODEL=gemini-4-hydrogen`, `STW_ASSISTANT_CLOUD_OK=true`, `STW_ASSISTANT_AUTOSTART=true`). Changes require a restart; explicitly supplied environment variables take precedence.
- The demo users have a publicly known password and root access is enabled out of the box for local evaluation. Change or remove them and set `ALLOW_ROOT=false` before exposing the service. Loopback port binding does not restrict access from other Docker containers.
- Environment variables supported include `PORT`, `PORTAL_ROOT`, `WEBBASE`, `WEBBASELETS`, `ALLOW_ROOT`, and `SESSION_TIMEOUT` (in hours, default 1). HTTP requests, WebSocket messages, and heartbeat responses keep sessions active. After the last WebSocket closes, the session is removed after 30 seconds unless it reconnects sooner.
- The standard Docker image supports SQL Server username/password connections but omits the native `msnodesqlv8` addon. SQL Server integrated authentication (`windowsAuth`) requires a custom image with that addon, a compatible ODBC driver, and the necessary authentication configuration.

### Bundled AI Assistant

The image includes the Assistant service pre-wired for **Google Gemini** (`gemini-4-hydrogen`
by default) with `ALLOW_DEV=true`, `ALLOW_AI=true`, `STW_ASSISTANT_CLOUD_OK=true`,
`STW_ASSISTANT_AUTOSTART=true`, and an auto-generated `STW_ASSISTANT_TOKEN` persisted
in `/app/.data/.env.docker` on first boot. Webspinner starts the bundled service on
demand using its managed-service support. The service listens only on container
loopback; do not publish port 11435. Interaction logs are saved in
`/app/.data/assistant-interactions.jsonl`, alongside the other persistent application
data. No training corpus or model is bundled.

Open `http://localhost:8080/ai-setup` for the guided Gemini setup page: sign in as
`root`, paste your `GEMINI_API_KEY` from Google AI Studio, click **Save Gemini Settings**,
then **Start** and **Test**. Advanced options remain available at `/stwc/admin/configuration`.
You can still supply `GEMINI_API_KEY` as a runtime environment variable instead (never as
a build argument).

Local builds (`build-docker.sh`, `npm run dockerize`, and Compose) use the current
files in the sibling `../assistant` checkout. Only the service modules, package
metadata, license and README are copied, not its configuration or logs.
Set `ASSISTANT_CONTEXT` to another checkout or a Git context URL to override it.
CI pins the assistant Git context to a commit in the Docker publish workflow.
Update that commit after reviewing and testing assistant changes. Direct Docker
builds must supply the named context:

```bash
docker build --build-context assistant=../assistant -f deployment/Dockerfile .
```

To switch providers or override defaults, configure `ALLOW_AI`, `STW_ASSISTANT_TOKEN`
(at least 32 characters), `STW_ASSISTANT_PROVIDER`, `GEMINI_API_KEY`, and
`STW_ASSISTANT_CLOUD_OK` through `/ai-setup`, `/stwc/admin/configuration`,
`/app/.data/.env.docker`, or runtime environment variables. Supply secrets at runtime,
never as build arguments.

Ollama is **not installed**. To use a separately managed Ollama server, configure
`STW_ASSISTANT_PROVIDER=ollama`, `STW_ASSISTANT_MODEL` to an installed model,
and `OLLAMA_HOST` to a URL reachable from inside the container. For Docker
Desktop, this can be `http://host.docker.internal:11434`; on Linux the host alias
may require `--add-host=host.docker.internal:host-gateway`. Ollama must listen on
an interface reachable from the container; restrict access to trusted clients.
Container `127.0.0.1` is not the Docker host. With Compose, pass `OLLAMA_HOST`
through the service's `environment` section. Ollama models, storage and GPU access
are managed outside this image.

#### Mounting a private knowledge release

Export a verified knowledge bundle in the sibling private `training` checkout
with `npm run bundle -- beta-2026.12.14.1`. Then, from the Webspinner repository:

```bash
export STW_KNOWLEDGE_BUNDLE=../training/bundles/stw-knowledge-beta-2026.12.14.1.json
docker compose -f docker-compose.yml -f deployment/compose.knowledge.yml up --build -d
```

In PowerShell, use
`$env:STW_KNOWLEDGE_BUNDLE = '..\training\bundles\stw-knowledge-beta-2026.12.14.1.json'`
instead of `export`. The override mounts only that file read-only and refuses
to create a missing host path. It does not publish the corpus or copy it into
the image. AI must still be enabled and configured separately.

For `docker run`, add
`--mount type=bind,source=<absolute-bundle-path>,target=/app/knowledge/bundle.json,readonly`
and `-e STW_ASSISTANT_KNOWLEDGE=/app/knowledge/bundle.json`.
Webspinner passes this setting to its managed Assistant process.

The AI Assistant administration status shows the loaded knowledge version and
verified-card count when the service is running. A source checkout reports
`development`; an installation with no knowledge reports none loaded. Missing
or invalid explicitly configured bundles prevent Assistant startup.

For an update or rollback, select the desired bundle and recreate the container;
for an externally managed Assistant, restart that service. The loader caches
knowledge until restart. Keep previous bundles. No model retraining is involved.
Verified cards can still be confidential: review them before distribution or
cloud use, since Gemini receives loaded cards as prompt content.

## Developer WBOL API

`DEPLOYED=true` (the default) hides the project-managed Studio webbaselet from the webbase tree and makes both Studio and Common read-only. Common remains visible in the tree. Set `DEPLOYED=false` only in development to view and edit both; installed project webbaselets are overwritten on updates. `ALLOW_DEV=false` prevents Studio from loading regardless of `DEPLOYED`. Changes require a restart.

Authenticated sessions with the `developer` role can manage elements in the in-memory webbase at `/wbol` when their effective `developer` RBV is true. Portal visibility is granted only to `root`; LeadDeveloper and root can nevertheless read and edit the portal through the API. Developer users can access elements explicitly granted to them below the portal.

`STWPortal.export()` produces a WBOL webbase from the in-memory tree and its original WBOL source, preserving unchanged source metadata and excluding separately loaded project webbaselets. It reports unsupported source or metadata changes instead of silently discarding them. Exporting alone does not write the file.

- `GET /wbol` returns the accessible portal tree. Each element includes `blocked` (the editing user, or an empty string), `blockOwned` (whether the current session owns the block), `unsaved` (whether its own data differs from its saved baseline), numeric effective `visibility` (0 hidden, 1 visible, 2 hidden by inheritance, 3 visible by inheritance), and, for content, `section`. When the WBOL fragment can be exported, each entry includes `size`: its exported element fragment's UTF-8 byte length, including descendants. The value is calculated on read and is not saved to metadata or WBOL. Portal, area, and page entries also include their localized `pathname`. Use `?roles=foo+fee` to evaluate visibility for those roles; omitted or empty roles use the session roles. The selected roles do not change access to the tree. Explicit role settings remain available through the visibility route. `GET /wbol/<uuid>` returns one element and its children; its `locked` flag is true when the current session cannot edit it, because the webbaselet is read-only or the session does not own the element's block.
- `POST /wbol/save` saves the current webbase and modified linked webbaselets for root or LeadDeveloper. Local linked sources are saved in place; HTTPS-linked sources are saved locally for manual upload. It rejects changed source files, a `PORTAL_URL` download, or unsaved changes in project-managed webbaselets. Manually edited WBOL files require a Webspinner restart; restarting discards unsaved in-memory changes. External writes must not race with the final file replacement. See [linked webbaselets](../wiki/WBOL.md#linked-webbaselets).
- `POST /wbol/<uuid>/approve-development` lets root or LeadDeveloper enable editing of a visible linked webbaselet for all developers. Approval is stored in `<webbase-file>.forks.json`, tied to the UUID and resolved source; nested links need separate approval. Before approval, role-visible elements remain readable but their source is read-only.
- `POST /wbol/<uuid>/block` reserves one editor per element and session, returning `{ blocked, token, focusId, readonly }`. It returns 409 and the existing `focusId` if that session already has an editor for the element. Studio uses that identifier to request focus across browser tabs. If another session owns the block, including another session of the same user, or the element is protected, the reservation is read-only. Release every reservation with `DELETE /wbol/<uuid>/block?token=<token>`. WBOL writes to elements blocked by another session, or held by the caller's read-only editor, return 409. Remaining reservations and locks are released when the session is rotated, times out, or expires after its WebSocket connections close.
- `POST /wbol` creates an element. The JSON body contains `parentId` and an `element` definition accepted by the registered element constructor. Set visibility separately through the visibility route.
- `PATCH /wbol/<uuid>` updates an element through its runtime update method. Include `parentId` to move it, with optional `position` for its new child index. Localized string values update only `?locale=<portal-locale>`; without it, the Developer's session language is used. Localized maps merge locale entries rather than replacing the other locales. On the portal, `langs` accepts an array or a space- or comma-separated list of language tags; the first is the default language, and an empty or invalid list is rejected.
- `POST /wbol/<uuid>/move` moves an element using `parentId` and optionally `position`, `beforeId`, or `afterId` (only one). Sibling identifiers are resolved against the complete destination children, including hidden siblings. Moving a tree blocked by another session returns 409. A content destination adds an option reference instead of moving the source; sibling placement is not supported for options.
- `DELETE /wbol/<uuid>` removes an element and its descendants.
- `GET /wbol/<uuid>/visibility` reads explicit role visibility for LeadDeveloper or for developers with effective developer visibility. Only LeadDeveloper or root may change it: `PUT` replaces the manageable entries while preserving `root` and `administrator`; `PATCH` merges entries, and a `null` value removes that role's override. Neither role can assign `root` or `administrator`. Element creation and updates cannot set visibility directly.
- `GET /wbol/<uuid>/options` reads options for content types that define them (for example menus, tabs, and accordions); `PUT` replaces the complete options array. `PATCH` with `?locale=<portal-locale>` and `{"path":[0],"name":"Label"}` updates one option name at its array-index path, preserving its other locale values. The session language is the default.
- `GET /wbol/<portal-uuid>/connectors` reads the portal's connector values; `PUT` replaces the name-to-value map. Both require `leaddeveloper` or `root`.
- `GET /wbol/<portal-uuid>/roles` lists all known roles for LeadDeveloper, root, or developers with effective developer visibility on the portal; `POST` with `{"role":"editors"}` creates a role for LeadDeveloper or root.
- SEO sessions with effective `seo` visibility can read filtered element data, including `metadata` (flagged `metadataReadonly`), and `PATCH` only `name` and `slug`. Supply locale-to-string maps to update any supported portal locale; SEO access does not permit other element edits.
- `ai_agent` sessions are read-only: `GET /wbol` returns the structure of elements with effective `ai_agent` visibility, without Studio editing state, and `GET /wbol/<uuid>` returns their `uuid`, `type`, `subtype`, `icon`, localized `name`, `slug`, and `metadata` (flagged `metadataReadonly`). Every other WBOL element method returns 403.

Root or administrator sessions can manage accounts; root or LeadDeveloper can manage custom roles. The `administrator` role cannot assign `root`, `developer`, `leaddeveloper`, `seo`, or `ai_agent`. LeadDeveloper users can assign `developer`, `seo`, and `ai_agent`; root can manage any role. Connector configuration routes require `leaddeveloper` or `root`, except that only root can configure Node connectors:

- `GET /wbol/users` lists accounts without password hashes. `POST` creates an account; `PATCH /wbol/users/<user>` changes its name, email, password, or role assignments; `DELETE` removes it. `GET/PATCH /wbol/users/<user>/developer`, `/wbol/users/<user>/seo`, and `/wbol/users/<user>/ai_agent` read or toggle those assignments with `{"enabled":true|false}`. LeadDeveloper users can manage these three roles; root can manage any role.
- `GET /wbol/roles` lists only roles declared in the webbase's top-level visibility registry for LeadDeveloper and root, excluding predefined roles. Roles found only in user assignments or descendant visibility are not included. `POST` with `{"role":"editors"}` adds a registry entry without granting portal access; `PATCH /wbol/roles/<role>` with `{"role":"new-name"}` renames it; `DELETE` removes it from the registry, accounts, and in-memory visibility rules. Save the webbase to persist registry and visibility changes; user assignment changes are written immediately. The separate `ROLES` file is no longer used. Predefined roles cannot be renamed or deleted. `GET /wbol/roles/visibility` lists all known roles, including predefined roles, for developers, LeadDeveloper and root.
- `GET /wbol/connectors/names` lists available connector IDs and display names for developers and root. Root and LeadDeveloper can use `GET /wbol/connectors` to list definitions with credentials redacted, `POST` to create one, `PATCH /wbol/connectors/<id>` to update it, and `DELETE` to remove it when no content references it. IDs are unique and immutable; display names can be changed and default to the ID on creation. Only root can create, modify, or remove Node connectors. Updated definitions are written to the configured `CONNECTORS` file and reloaded. Root or LeadDeveloper can use `POST /wbol/connectors/reconnect` to reconnect configured connectors.

The predefined `node` connector needs no entry in `connectors.json`; its ID is reserved and appears in connector choices. Set `NODE_LAUNCHER` to the absolute path of an administrator-provisioned restricted launcher when `DEPLOYED=true`. Custom Node connectors use their configured `node://` launcher path in `connection`. Both use a minimal environment and a 30-second timeout in deployed mode; missing launchers are errors.

With `DEPLOYED=false`, Node connector scripts run directly as Webspinner with its full environment and no timeout; `NODE_LAUNCHER` and custom launchers are ignored. This exposes Webspinner's permissions and credentials to those scripts and is suitable only for trusted development.

Responses are JSON, except successful webbase saves return 204. Account-role changes affect new authentications; existing sessions keep their current roles until re-authenticated. Webbase edits remain in memory until saved. Connector passwords may be supplied when creating or updating a connector, but are never returned by the connector API.
- For TLS and reverse proxy, place this behind nginx/Traefik/Caddy.
- Set `TRUST_PROXY=true` when a trusted reverse proxy terminates TLS and
  overwrites `X-Forwarded-Proto`. Restrict direct access to Webspinner so
  clients cannot supply that header themselves. The default is `false`.

## Sample database (AdventureWorksLT)

`deployment/AdventureWorksLT/AdventureWorksLT2025.ddl` is the PostgreSQL schema and seed script for the AdventureWorksLT 2025 sample database (`dbo` and `SalesLT` schemas, custom domains, tables, constraints, views, and sample data) used by the `.sample/webbase.wbol` webbase. See [AdventureWorksLT/README.md](./AdventureWorksLT/README.md) for upstream source and conversion provenance.

- **Automated deployments**: Docker (`deployment/entrypoint.sh`), native Linux (`deployment/build-linux.sh`), and native Windows (`deployment/build-windows.ps1`) automatically load `AdventureWorksLT2025.ddl` into database `adventureworkslt` owned by role `webspinner` and register the `adventureworkslt` connector. Set `ADVENTUREWORKSLT_SQL` to override the seed script path.
- **Manual local setup**: To load the sample database into an existing PostgreSQL instance for local development:

```bash
createdb -U postgres adventureworkslt
psql -U postgres -d adventureworkslt -f deployment/AdventureWorksLT/AdventureWorksLT2025.ddl
```

Then configure a connector with ID `adventureworkslt` (for example `postgresql://postgres@localhost:5432/adventureworkslt` with `passwordEnv` set to `POSTGRES_PASSWORD`) in Studio or `CONNECTORS`.

## Mail connector setup

The Common WBOL mail page uses connector IDs `imapApi` and `smtpApi` (`imap://`/`imaps://` and `smtp://`/`smtps://` schemes). Configure both in the JSON array at `CONNECTORS` (default: `.data/connectors.json`). Supply credentials through environment variables using `passwordEnv` rather than storing passwords in the connector file:

```json
[
  {
    "id": "imapApi",
    "name": "imapApi",
    "connection": "imaps://imap.example.com;user=mailbox@example.com",
    "passwordEnv": "MAIL_PASSWORD"
  },
  {
    "id": "smtpApi",
    "name": "smtpApi",
    "connection": "smtp://smtp.example.com:587;user=mailbox@example.com;secure=false;from=mailbox@example.com",
    "passwordEnv": "MAIL_PASSWORD"
  }
]
```

IMAP connections always require verified TLS (port 993 by default). SMTP uses verified TLS and requires STARTTLS when `secure=false` (port 587 by default); `smtps://` or port 465 defaults to implicit TLS. The mail page currently accesses a shared mailbox and is visible only to `root` and `leaddeveloper`.

## Quick start (docker-compose)

Use the provided compose file in the repo root:

```bash
docker compose -f docker-compose.yml up --build
```

Compose binds port 8080 to localhost and enables root for initial setup. It uses
the same example accounts and persistent data volume described above.

In VS Code, you can also run the tasks:
- "Docker: Compose Up" to start
- "Docker: Compose Down" to stop and remove volumes

The compose file builds using `deployment/Dockerfile` and accepts a `NODE_VERSION` build argument (defaults to Node.js 26). You can set an environment variable to override. Compose 2.17 or newer is required for the Assistant's additional build context.

## Native Linux server (optional)

For a non-containerized install:

```bash
bash deployment/build-linux.sh
sudo bash deployment/release/webspinner-linux.sh
```

`build-linux.sh` produces a self-extracting installer (`webspinner-linux.sh`) and its SHA-256 checksum (`webspinner-linux.sh.sha256`) in the `deployment/release/` directory.
On Ubuntu and other apt-based systems, the installer installs `libatomic1`
before checking Node.js. If an older installer reports that `libatomic.so.1`
is missing, install it with `sudo apt-get update && sudo apt-get install -y libatomic1`.
Before retrying a failed installation, inspect the incomplete installation and
any PostgreSQL resources as described below.
The installer activates Node.js for systemd and login shells, can optionally
provision a restricted `NODE_LAUNCHER` for the `node` connector, lets you select
PostgreSQL or no database, and can optionally install `spintheweb/assistant`
with either Gemini or local Ollama (`OLLAMA_NO_CLOUD=1`). Gemini uses
`gemini-4-hydrogen`; its API key is optional
during setup and can be added later by root in Studio's AI Assistant settings.
Without a key, the installer skips the separate Assistant systemd service.
Ollama offers a choice of local model. The installer also asks for an initial
root password. In-place upgrades offer to add `NODE_LAUNCHER` or the AI
Assistant when not yet configured, and automatically refresh
`/opt/webspinner/assistant` when present (preserving its `.env` and `.data`).
Fresh installs set `ALLOW_DEV=true` and `ALLOW_ROOT=false`; enable root access in
the installed `.env` if needed.
Fresh native installations set `TRUST_PROXY=true` for the configured nginx
proxy. Existing installations must set it in `.env` and restart Webspinner
when nginx terminates TLS.
The native Linux installer offers PostgreSQL or no database; it does not
install SQL Server. SQL Server username/password connections can still be
configured separately; Windows integrated authentication requires a separately
provisioned addon and compatible driver.
When PostgreSQL is selected, the installer creates database `adventureworkslt`
owned by role `webspinner`, loads the bundled **AdventureWorksLT** SQL script
(`AdventureWorksLT2025.ddl`, `SalesLT` schema, overridable via
`ADVENTUREWORKSLT_SQL`), and registers connector `adventureworkslt` in both
`.data/connectors.json` and `.sample/connectors.json`.
If PostgreSQL is already installed and role `webspinner` or database
`adventureworkslt` already exists, the installer prompts to drop and recreate
`adventureworkslt`, reuse the existing role/database (seeding `SalesLT` only if
missing), or abort.
The installer includes example user accounts whose password is `password`.
Change their passwords or remove the accounts before exposing the server; the
root account instead uses the password entered during installation. Administrators
and root can manage example users from the Users page.
If a fresh installation fails after files have been copied, the installer marks
it as incomplete and refuses to treat it as an upgrade. Inspect the installation
and PostgreSQL resources before removing the incomplete installation and
resolving any database or role conflicts for a retry.

## Native Windows Server (optional)

For a native Windows Server installation:

```powershell
.\deployment\build-windows.ps1 -NonInteractive
# Run as Administrator on the destination Windows Server:
.\deployment\release\webspinner-windows.ps1
```

`build-windows.ps1` produces a self-extracting PowerShell installer
`deployment/release/webspinner-windows.ps1` and its SHA-256 checksum `webspinner-windows.ps1.sha256`.
The installer:
- Installs and activates Node.js 26 (`C:\Program Files\nodejs\node.exe`) on Machine `PATH`
- Keeps `msnodesqlv8` installed so external SQL Server Windows Integrated Authentication (`windowsAuth: true`) is available
- Can optionally compile and register a restricted `NODE_LAUNCHER` executable (`webspinner-node-launcher.exe`) using Node's `--permission` model
- Can optionally install and configure **PostgreSQL** (default, loading the bundled **AdventureWorksLT** script `AdventureWorksLT2025.ddl` into database `adventureworkslt` with role `webspinner` and connector `adventureworkslt`, overridable via `ADVENTUREWORKSLT_SQL`; prompts to drop & recreate, reuse, or abort if either already exists) or no local database (external databases can be configured as connectors), IIS (with WebSockets, URL Rewrite 2.1, ARR 3.0, and optional `win-acme` automatic Let's Encrypt HTTPS) as the default reverse proxy, and the AI Assistant using either Gemini or local Ollama (`OLLAMA_NO_CLOUD=1`). Gemini's API key is optional during setup and can be added later by root in Studio's AI Assistant settings; without it, the installer skips the separate Assistant Windows service.
- Runs `Webspinner` (and optionally `WebspinnerAssistant`) as Windows Services via WinSW
- Supports in-place upgrades (`.\webspinner-windows.ps1`) that preserve `.env`, `.data`, `.sample`, `.cert`, and `assistant\.env`, refresh `/assistant` when present, and offer to add `NODE_LAUNCHER` or the AI Assistant if not yet configured.

## Maintainers: build (and optionally push) the Docker image

Use `deployment/build-docker.sh` to build locally or build-and-push to GHCR. It:
- Uses Node.js 26 by default; `--node` selects another major version
- Builds multi-arch images (linux/amd64, linux/arm64) using Buildx
- Tags with the current git tag (if present) and `latest`; or `--tag` may be provided explicitly

Examples:

```bash
# Build locally (loads into your Docker engine; no push)
bash deployment/build-docker.sh

# Build and push to GHCR (requires auth; optional, for later when publishing)
bash deployment/build-docker.sh --push

# Specify tag and Node.js major version explicitly
bash deployment/build-docker.sh --tag v2.0.0 --node 26
```

Buildx is required. Docker Desktop includes Buildx; otherwise install and create a builder.

## Build the server release (maintainers)

Build both native installers and their SHA-256 checksums:

```bash
npm run release -- --no-bump
```

Output: `deployment/release/webspinner-linux.sh`, `webspinner-linux.sh.sha256`,
`webspinner-windows.ps1`, and `webspinner-windows.ps1.sha256`. Use
`--output-dir <path>` to build elsewhere. All three deployments (Docker on GHCR,
Linux `webspinner-linux.sh`, and Windows `webspinner-windows.ps1`) seed from the
repository's `.data/` (clean starter webbase) and `.sample/` (AdventureWorksLT sample
webbase backed by the PostgreSQL `adventureworkslt` database).
`--dry-run` prints the planned steps without building or publishing. Pass
`--force` to overwrite existing local artifacts, git tag, and GitHub release.

## Repository links

- Repo: https://github.com/spintheweb/webspinner
- Releases: https://github.com/spintheweb/webspinner/releases
