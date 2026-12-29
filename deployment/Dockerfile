# syntax=docker/dockerfile:1.6

ARG NODE_VERSION=26
FROM node:${NODE_VERSION}-bookworm-slim

LABEL org.opencontainers.image.source="https://github.com/spintheweb/webspinner" \
      org.opencontainers.image.description="Webspinner Node.js runtime for Spin the Web WBOL portals" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later"

RUN apt-get update \
    && apt-get install -y --no-install-recommends postgresql postgresql-client ca-certificates \
    && ln -sfn "$(dirname "$(find /usr/lib/postgresql -maxdepth 3 -name initdb -print -quit)")" /usr/local/pgsql-bin \
    && rm -rf /var/lib/apt/lists/* /var/lib/postgresql/*

ENV PATH="/usr/local/pgsql-bin:${PATH}"

WORKDIR /app
COPY package.json package-lock.json ./
ENV NODE_ENV=production
RUN npm uninstall msnodesqlv8 --package-lock-only --ignore-scripts --offline --no-audit --no-fund \
    && npm ci --omit=dev
COPY stwSpinner.js ./
COPY stwComponents ./stwComponents
COPY stwContents ./stwContents
COPY stwElements ./stwElements
COPY public ./public
COPY webbaselets ./webbaselets
COPY --from=assistant server.js assistant.js log.js package.json LICENSE README.md ./assistant/
COPY deployment/entrypoint.sh deployment/docker.env ./deployment/
COPY deployment/AdventureWorksLT/AdventureWorksLT2025.postgresql.sql ./deployment/AdventureWorksLT/
COPY .data/connectors.json .data/users.json .data/webbase.wbol ./.seed/data/
COPY .sample/connectors.json .sample/users.json .sample/webbase.wbol ./.seed/sample/
COPY .data/connectors.json .data/users.json .data/webbase.wbol ./.data/
COPY .sample/connectors.json .sample/users.json .sample/webbase.wbol ./.data/.sample/
COPY LICENSE README.md ./

RUN mkdir -p .cert \
    && cp deployment/docker.env .data/.env.docker \
    && chown -R node:node /app \
    && chmod +x /app/deployment/entrypoint.sh

USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://localhost:' + (process.env.PORT || '8080')).then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENV PORT=8080
ENV STW_ASSISTANT_SCRIPT=/app/assistant/server.js
ENV STW_ASSISTANT_LOG=/app/.data/assistant-interactions.jsonl
ENV SPINNER_ENV=docker
ENV PGDATA=/app/.data/pgdata
ENV POSTGRES_DB=adventureworkslt
ENV POSTGRES_USER=webspinner

ENTRYPOINT ["/app/deployment/entrypoint.sh"]
