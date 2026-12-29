#!/usr/bin/env sh
set -eu

DATA_DIR="/app/.data"
SAMPLE_DIR="$DATA_DIR/.sample"
DATA_SEED_DIR="/app/.seed/data"
SAMPLE_SEED_DIR="/app/.seed/sample"
ENV_FILE="$DATA_DIR/.env.docker"
PGDATA="${PGDATA:-$DATA_DIR/pgdata}"
POSTGRES_DB="${POSTGRES_DB:-adventureworkslt}"
POSTGRES_USER="${POSTGRES_USER:-webspinner}"
ADVENTUREWORKSLT_URL="${ADVENTUREWORKSLT_URL:-https://github.com/openentity/adventureworksltdb/archive/bc049b7eef201118ce96fe71d67f88a72972a116.tar.gz}"
EMBEDDED_POSTGRES="${EMBEDDED_POSTGRES:-true}"
PG_SOCKET_DIR="/tmp/pg-socket"
PG_LOG="$DATA_DIR/postgres.log"
NODE_PID=""
PG_STARTED=false
STOP_REQUESTED=false

mkdir -p "$DATA_DIR" "$SAMPLE_DIR"

# Seed missing files on a fresh volume without overwriting existing data.
for f in webbase.wbol users.json connectors.json; do
  if [ ! -e "$DATA_DIR/$f" ] && [ -f "$DATA_SEED_DIR/$f" ]; then
    cp "$DATA_SEED_DIR/$f" "$DATA_DIR/$f"
  fi
  if [ ! -e "$SAMPLE_DIR/$f" ] && [ -f "$SAMPLE_SEED_DIR/$f" ]; then
    cp "$SAMPLE_SEED_DIR/$f" "$SAMPLE_DIR/$f"
  fi
done

if [ ! -e "$ENV_FILE" ]; then
  cp /app/deployment/docker.env "$ENV_FILE"
fi

# Ensure an internal AI Assistant token is persisted in .env.docker unless supplied via environment.
if [ -z "${STW_ASSISTANT_TOKEN:-}" ]; then
  EXISTING_TOKEN="$(grep -E '^STW_ASSISTANT_TOKEN=' "$ENV_FILE" | tail -n 1 | cut -d= -f2- | tr -d '\r"' || true)"
  if [ -z "$EXISTING_TOKEN" ]; then
    GENERATED_TOKEN="$(node --input-type=module -e "import { randomBytes } from 'node:crypto'; console.log(randomBytes(32).toString('hex'))")"
    if grep -qE '^STW_ASSISTANT_TOKEN=' "$ENV_FILE"; then
      sed -i "s|^STW_ASSISTANT_TOKEN=.*|STW_ASSISTANT_TOKEN=$GENERATED_TOKEN|" "$ENV_FILE"
    else
      if [ -s "$ENV_FILE" ] && [ -n "$(tail -c 1 "$ENV_FILE")" ]; then
        printf '\n' >> "$ENV_FILE"
      fi
      printf 'STW_ASSISTANT_TOKEN=%s\n' "$GENERATED_TOKEN" >> "$ENV_FILE"
    fi
    chmod 600 "$ENV_FILE"
    echo "Generated internal STW_ASSISTANT_TOKEN in $ENV_FILE"
  fi
fi

start_postgres() {
  mkdir -p "$PG_SOCKET_DIR"
  chmod 700 "$PG_SOCKET_DIR"

  if [ ! -f "$PGDATA/PG_VERSION" ]; then
    echo "Initializing embedded PostgreSQL cluster in $PGDATA..."
    mkdir -p "$PGDATA"
    chmod 700 "$PGDATA"
    initdb -D "$PGDATA" --auth=scram-sha-256 --auth-local=trust --username=postgres --encoding=UTF8 --locale=C.UTF-8 >/dev/null

    cat >> "$PGDATA/postgresql.conf" <<'PGCONF'
listen_addresses = '127.0.0.1'
port = 5432
unix_socket_directories = '/tmp/pg-socket'
shared_buffers = 64MB
PGCONF

    pg_ctl -D "$PGDATA" -l "$PG_LOG" -o "-k $PG_SOCKET_DIR" -w start
    PG_STARTED=true

    i=0
    until pg_isready -h "$PG_SOCKET_DIR" -U postgres >/dev/null 2>&1; do
      i=$((i + 1))
      if [ "$i" -ge 30 ]; then
        echo "Error: Embedded PostgreSQL failed to become ready." >&2
        exit 1
      fi
      sleep 1
    done

    if [ -n "${POSTGRES_PASSWORD:-}" ]; then
      DB_PASS="$POSTGRES_PASSWORD"
    else
      DB_PASS="$(node --input-type=module -e "import { randomBytes } from 'node:crypto'; console.log(randomBytes(24).toString('hex'))")"
    fi

    psql -v ON_ERROR_STOP=1 -h "$PG_SOCKET_DIR" -U postgres \
      -v db_user="$POSTGRES_USER" -v db_name="$POSTGRES_DB" -v db_pass="$DB_PASS" <<'SQL'
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', :'db_user', :'db_pass') \gexec
SELECT format('CREATE DATABASE %I OWNER %I', :'db_name', :'db_user') \gexec
SQL

    echo "Downloading AdventureWorksLT PostgreSQL dataset..."
    AW_TMP="$(mktemp -d)"
    AW_TAR="$AW_TMP/adventureworkslt.tar.gz"
    node --input-type=module - "$ADVENTUREWORKSLT_URL" "$AW_TAR" <<'NODE'
import { writeFileSync } from "node:fs";
const [url, dest] = process.argv.slice(2);
const res = await fetch(url);
if (!res.ok) throw new Error(`Failed to download AdventureWorksLT (${res.status} ${res.statusText})`);
writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
NODE
    tar -xzf "$AW_TAR" -C "$AW_TMP" --strip-components=1
    AW_PG_DIR="$AW_TMP/postgres18"
    AW_SQL="$AW_TMP/install-adventureworkslt.sql"
    node --input-type=module - "$AW_PG_DIR" "$AW_SQL" <<'NODE'
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [pgDir, outPath] = process.argv.slice(2);
const raw = readFileSync(join(pgDir, "init.sql"), "utf8").replace(/\r\n/g, "\n");
const rewritten = raw.replace(
  /COPY\s+("SalesLT"\."\w+")\s+FROM\s+'\/docker-entrypoint-initdb\.d\/([^']+)'\s+WITH\s+([^;]+);/g,
  (_, table, csv, opts) => {
    const csvPath = join(pgDir, csv).replace(/\\/g, "/");
    return `\\copy ${table} FROM '${csvPath}' WITH ${opts.replace(/\s+/g, " ").trim()}`;
  }
);
const setvals = [
  ['"SalesLT"."Address"', "AddressID"],
  ['"SalesLT"."Customer"', "CustomerID"],
  ['"SalesLT"."ProductCategory"', "ProductCategoryID"],
  ['"SalesLT"."ProductModel"', "ProductModelID"],
  ['"SalesLT"."ProductDescription"', "ProductDescriptionID"],
  ['"SalesLT"."Product"', "ProductID"],
  ['"SalesLT"."SalesOrderHeader"', "SalesOrderID"]
].map(([t, c]) => `SELECT setval(pg_get_serial_sequence('${t}', '${c}'), COALESCE((SELECT MAX("${c}") FROM ${t}), 1));`).join("\n");
writeFileSync(outPath, `${rewritten}\n\n${setvals}\n`, "utf8");
NODE
    echo "Loading AdventureWorksLT schema and data into '$POSTGRES_DB'..."
    PGPASSWORD="$DB_PASS" psql -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 5432 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f "$AW_SQL" >/dev/null
    rm -rf "$AW_TMP"

    STW_CONNECTORS_FILES="$DATA_DIR/connectors.json,$SAMPLE_DIR/connectors.json" \
    STW_DB_HOST="127.0.0.1" \
    STW_DB_PORT="5432" \
    STW_DB_NAME="$POSTGRES_DB" \
    STW_DB_USER="$POSTGRES_USER" \
    STW_DB_PASSWORD="$DB_PASS" \
    node --input-type=module <<'NODE'
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
const files = (process.env.STW_CONNECTORS_FILES || "").split(",").filter(Boolean);
const connection = `postgres://${encodeURIComponent(process.env.STW_DB_USER)}@${process.env.STW_DB_HOST}:${Number(process.env.STW_DB_PORT)}/${encodeURIComponent(process.env.STW_DB_NAME)}`;
for (const path of files) {
  let connectors = [];
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    if (Array.isArray(parsed)) connectors = parsed;
  } catch {}
  if (!connectors.some((c) => c && c.id === "adventureworkslt")) {
    connectors.push({
      id: "adventureworkslt",
      name: "AdventureWorksLT",
      connection,
      password: process.env.STW_DB_PASSWORD
    });
    writeFileSync(path, JSON.stringify(connectors, null, 2) + "\n", { mode: 0o600 });
  }
  chmodSync(path, 0o600);
}
NODE
    unset DB_PASS
    echo "Embedded PostgreSQL initialized and registered in .data/connectors.json and .data/.sample/connectors.json."
  else
    echo "Starting existing embedded PostgreSQL cluster in $PGDATA..."
    pg_ctl -D "$PGDATA" -l "$PG_LOG" -o "-k $PG_SOCKET_DIR" -w start
    PG_STARTED=true

    i=0
    until pg_isready -h "$PG_SOCKET_DIR" -U postgres >/dev/null 2>&1; do
      i=$((i + 1))
      if [ "$i" -ge 30 ]; then
        echo "Error: Embedded PostgreSQL failed to become ready." >&2
        exit 1
      fi
      sleep 1
    done
  fi
}

cleanup() {
  STOP_REQUESTED=true
  if [ -n "$NODE_PID" ] && kill -0 "$NODE_PID" 2>/dev/null; then
    kill -TERM "$NODE_PID" 2>/dev/null || true
    wait "$NODE_PID" 2>/dev/null || true
  fi
  if [ "$PG_STARTED" = true ] && [ -f "$PGDATA/PG_VERSION" ]; then
    PG_STARTED=false
    pg_ctl -D "$PGDATA" -m fast -w stop >/dev/null 2>&1 || true
  fi
}

trap cleanup TERM INT

if [ "$EMBEDDED_POSTGRES" != "false" ]; then
  start_postgres
fi

EXIT_CODE=0
while true; do
  node stwSpinner.js &
  NODE_PID=$!
  EXIT_CODE=0
  wait "$NODE_PID" || EXIT_CODE=$?
  NODE_PID=""
  if [ "$STOP_REQUESTED" = true ] || [ "$EXIT_CODE" -ne 42 ]; then
    break
  fi
  echo "Restarting Webspinner..."
done
cleanup
exit "$EXIT_CODE"
