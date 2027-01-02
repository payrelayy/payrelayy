# This build contains no runtime secret, database URL, or bot token. Every runtime target remains
# Linux/amd64-only and uses the same reviewed immutable Node base image.
# Reviewed 2026-08-08 for the London Linux/amd64 VM. Reverify this digest before a real deployment.
FROM --platform=linux/amd64 docker.io/library/node:22-bookworm-slim@sha256:a17d50af28002a160548bd4225b3cfcb12c5efcb171f79e68758f2885fb1b066 AS build-base

WORKDIR /workspace

RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps ./apps
COPY packages ./packages

RUN pnpm install --frozen-lockfile

FROM build-base AS beta-admission-build

RUN pnpm --filter @fetanagent/beta-admission... run build \
  && pnpm --filter @fetanagent/beta-admission deploy --prod /deploy/workspace/apps/beta-admission \
  && mv /deploy/workspace/apps/beta-admission/node_modules /deploy/workspace/node_modules

FROM build-base AS bot-build

RUN pnpm --filter @fetanagent/bot... run build \
  && pnpm --filter @fetanagent/bot deploy --prod /deploy/workspace/apps/bot \
  && mv /deploy/workspace/apps/bot/node_modules /deploy/workspace/node_modules

FROM build-base AS admin-build

RUN pnpm --filter @fetanagent/admin... run build \
  && pnpm --filter @fetanagent/admin deploy --prod /deploy/workspace/apps/admin \
  && mv /deploy/workspace/apps/admin/node_modules /deploy/workspace/node_modules

FROM build-base AS api-build

RUN pnpm --filter @fetanagent/api... run build \
  && pnpm --filter @fetanagent/api deploy --prod /deploy/workspace/apps/api \
  && mv /deploy/workspace/apps/api/node_modules /deploy/workspace/node_modules

FROM build-base AS customer-web-build

RUN pnpm --filter @fetanagent/customer-web... run build \
  && pnpm --filter @fetanagent/customer-web deploy --prod /deploy/workspace/apps/customer-web \
  && mv /deploy/workspace/apps/customer-web/node_modules /deploy/workspace/node_modules

FROM build-base AS executor-build

RUN pnpm --filter @fetanagent/executor... run build \
  && pnpm --filter @fetanagent/executor deploy --prod /deploy/workspace/apps/executor \
  && mv /deploy/workspace/apps/executor/node_modules /deploy/workspace/node_modules

FROM build-base AS telebirr-assignment-broker-build

RUN pnpm --filter @fetanagent/telebirr-assignment-broker... run build \
  && pnpm --filter @fetanagent/telebirr-assignment-broker deploy --prod /deploy/workspace/apps/telebirr-assignment-broker \
  && mv /deploy/workspace/apps/telebirr-assignment-broker/node_modules /deploy/workspace/node_modules

FROM build-base AS telebirr-device-state-broker-build

RUN pnpm --filter @fetanagent/telebirr-device-state-broker... run build \
  && pnpm --filter @fetanagent/telebirr-device-state-broker deploy --prod /deploy/workspace/apps/telebirr-device-state-broker \
  && mv /deploy/workspace/apps/telebirr-device-state-broker/node_modules /deploy/workspace/node_modules

FROM build-base AS telebirr-device-bridge-build

RUN pnpm --filter @fetanagent/telebirr-device-bridge... run build \
  && pnpm --filter @fetanagent/telebirr-device-bridge deploy --prod /deploy/workspace/apps/telebirr-device-bridge \
  && mv /deploy/workspace/apps/telebirr-device-bridge/node_modules /deploy/workspace/node_modules

FROM build-base AS companion-device-bridge-build

RUN pnpm --filter @fetanagent/companion-device-bridge... run build \
  && pnpm --filter @fetanagent/companion-device-bridge deploy --prod /deploy/workspace/apps/companion-device-bridge \
  && mv /deploy/workspace/apps/companion-device-bridge/node_modules /deploy/workspace/node_modules

FROM build-base AS trusted-telebirr-verifier-build

RUN pnpm --filter @fetanagent/trusted-telebirr-verifier... run build \
  && pnpm --filter @fetanagent/trusted-telebirr-verifier deploy --prod /deploy/workspace/apps/trusted-telebirr-verifier \
  && mv /deploy/workspace/apps/trusted-telebirr-verifier/node_modules /deploy/workspace/node_modules

FROM build-base AS cbe-bank-worker-build

RUN pnpm --filter @fetanagent/cbe-bank-worker... run build \
  && pnpm --filter @fetanagent/cbe-bank-worker deploy --prod /deploy/workspace/apps/cbe-bank-worker \
  && mv /deploy/workspace/apps/cbe-bank-worker/node_modules /deploy/workspace/node_modules

FROM build-base AS onewin-credit-worker-build

RUN pnpm --filter @fetanagent/onewin-credit-worker... run build \
  && pnpm --filter @fetanagent/onewin-credit-worker deploy --prod /deploy/workspace/apps/onewin-credit-worker \
  && mv /deploy/workspace/apps/onewin-credit-worker/node_modules /deploy/workspace/node_modules

FROM --platform=linux/amd64 docker.io/library/node:22-bookworm-slim@sha256:a17d50af28002a160548bd4225b3cfcb12c5efcb171f79e68758f2885fb1b066 AS runtime-base

RUN groupadd --gid 10001 fetanagent \
  && useradd --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin fetanagent \
  && groupadd --gid 10002 fetanagent-readiness-controller \
  && useradd --uid 10002 --gid 10002 --no-create-home --shell /usr/sbin/nologin fetanagent-readiness-controller \
  && groupadd --gid 10003 fetanagent-readiness-proxy \
  && useradd --uid 10003 --gid 10003 --no-create-home --shell /usr/sbin/nologin fetanagent-readiness-proxy \
  && groupadd --gid 10004 fetanagent-readiness-authorizer \
  && useradd --uid 10004 --gid 10004 --no-create-home --shell /usr/sbin/nologin fetanagent-readiness-authorizer

WORKDIR /workspace

ENV NODE_ENV=production

USER 10001:10001

FROM runtime-base AS beta-admission

ARG VCS_REF=unknown
LABEL org.opencontainers.image.title="fetanagent-beta-admission" \
      org.opencontainers.image.revision="${VCS_REF}"

COPY --from=beta-admission-build --chown=10001:10001 /deploy/workspace ./

HEALTHCHECK --interval=30s --timeout=3s --start-period=15s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:3001/readyz').then((response) => process.exit(response.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "apps/beta-admission/dist/index.js"]

FROM runtime-base AS bot

ARG VCS_REF=unknown
LABEL org.opencontainers.image.title="fetanagent-bot" \
      org.opencontainers.image.revision="${VCS_REF}"

USER root
RUN apt-get update \
  && apt-get install --yes --no-install-recommends poppler-utils tesseract-ocr tesseract-ocr-eng \
  && rm -rf /var/lib/apt/lists/*
USER 10001:10001

COPY --from=bot-build --chown=10001:10001 /deploy/workspace ./

CMD ["node", "apps/bot/dist/index.js"]

FROM runtime-base AS admin

ARG VCS_REF=unknown
LABEL org.opencontainers.image.title="fetanagent-owner-control" \
      org.opencontainers.image.revision="${VCS_REF}"

USER root

RUN install -d -o 10001 -g 10001 -m 0700 /run/fetanagent-kemerbet-session-control \
  && install -d -o root -g root -m 0755 /run/fetanagent-kemerbet-readiness-cohort-receipts

USER 10001:10001

COPY --from=admin-build --chown=10001:10001 /deploy/workspace ./

HEALTHCHECK --interval=30s --timeout=3s --start-period=15s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:3002/readyz').then((response) => process.exit(response.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "apps/admin/dist/index.js"]

FROM runtime-base AS api

ARG VCS_REF=unknown
LABEL org.opencontainers.image.title="fetanagent-api" \
      org.opencontainers.image.revision="${VCS_REF}"

COPY --from=api-build --chown=10001:10001 /deploy/workspace ./

# Preserve the established inactive-image identity contract while the dedicated beta targets use
# the equivalent numeric UID/GID form required by their Compose secret mounts.
USER fetanagent:fetanagent

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:3000/healthz').then((response) => process.exit(response.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "apps/api/dist/index.js"]

FROM runtime-base AS customer-web

ARG VCS_REF=unknown
LABEL org.opencontainers.image.title="fetanagent-customer-web" \
      org.opencontainers.image.revision="${VCS_REF}"

COPY --from=customer-web-build --chown=10001:10001 /deploy/workspace ./

HEALTHCHECK --interval=30s --timeout=3s --start-period=15s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:3003/readyz').then((response) => process.exit(response.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "apps/customer-web/dist/index.js"]

FROM runtime-base AS telebirr-assignment-broker

ARG VCS_REF=unknown
LABEL org.opencontainers.image.title="fetanagent-telebirr-assignment-broker" \
      org.opencontainers.image.revision="${VCS_REF}"

USER root

RUN install -d -o 10001 -g 10001 -m 0700 /run/fetanagent-telebirr-assignment-broker \
  && install -d -o root -g root -m 0755 /run/configs

USER 10001:10001

COPY --from=telebirr-assignment-broker-build --chown=10001:10001 /deploy/workspace ./

# The broker has no TCP health endpoint or exposed port. Runtime composition supplies the fixed
# guarded files and a writable mode-0700 tmpfs at its one private Unix-socket directory.
CMD ["node", "apps/telebirr-assignment-broker/dist/telebirr-assignment-broker-main.js"]

FROM runtime-base AS telebirr-device-state-broker

ARG VCS_REF=unknown
LABEL org.opencontainers.image.title="fetanagent-telebirr-device-state-broker" \
      org.opencontainers.image.revision="${VCS_REF}"

USER root

RUN install -d -o 10001 -g 10001 -m 0700 /run/fetanagent-telebirr-device-state \
  && install -d -o root -g root -m 0755 /run/configs

USER 10001:10001

COPY --from=telebirr-device-state-broker-build --chown=10001:10001 /deploy/workspace ./

# The device-state broker has no TCP health endpoint or exposed port. Runtime composition supplies
# only its scoped database URL, the public Supabase CA, and a mode-0700 private socket directory.
CMD ["node", "apps/telebirr-device-state-broker/dist/telebirr-device-state-broker-main.js"]

FROM runtime-base AS telebirr-device-bridge

ARG VCS_REF=unknown
LABEL org.opencontainers.image.title="fetanagent-telebirr-device-bridge" \
      org.opencontainers.image.revision="${VCS_REF}"

# The bridge must not inherit an outbound proxy path. Its only runtime transports are the two fixed
# Unix sockets; inbound plain HTTP is reachable solely from the private gateway network.
ENV HTTP_PROXY="" \
    http_proxy="" \
    HTTPS_PROXY="" \
    https_proxy="" \
    FTP_PROXY="" \
    ftp_proxy="" \
    ALL_PROXY="" \
    all_proxy=""

USER root

RUN install -d -o 10001 -g 10001 -m 0700 /run/fetanagent-telebirr-assignment-broker \
  && install -d -o 10001 -g 10001 -m 0700 /run/fetanagent-telebirr-device-state \
  && install -d -o root -g root -m 0755 /run/configs

USER 10001:10001

COPY --from=telebirr-device-bridge-build --chown=10001:10001 /deploy/workspace ./

# Do not declare or host-publish port 8084. A separately reviewed HTTPS gateway is the only
# intended ingress and reaches this listener across a private Docker network.
CMD ["node", "apps/telebirr-device-bridge/dist/telebirr-device-bridge-main.js"]

FROM runtime-base AS companion-device-bridge

ARG VCS_REF=unknown
LABEL org.opencontainers.image.title="fetanagent-companion-device-bridge" \
      org.opencontainers.image.revision="${VCS_REF}"

# Inbound HTTP is reachable only from the private gateway network. The sole outbound authority is
# a verify-full PostgreSQL connection using the function-only short-lived runtime role.
ENV HTTP_PROXY="" \
    http_proxy="" \
    HTTPS_PROXY="" \
    https_proxy="" \
    FTP_PROXY="" \
    ftp_proxy="" \
    ALL_PROXY="" \
    all_proxy=""

USER root

RUN install -d -o root -g root -m 0755 /run/configs

USER 10001:10001

COPY --from=companion-device-bridge-build --chown=10001:10001 /deploy/workspace ./

# Port 8085 is never published on the host. Caddy is the only intended caller.
CMD ["node", "apps/companion-device-bridge/dist/main.js"]

# This image contains the database-ingress-only trusted TeleBirr process. Runtime credentials,
# CA material, and pinned public keys are mounted later through the explicit opt-in Compose profile.
FROM runtime-base AS trusted-telebirr-verifier

ARG VCS_REF=unknown
LABEL org.opencontainers.image.title="fetanagent-trusted-telebirr-verifier" \
      org.opencontainers.image.revision="${VCS_REF}"

ENV HOME=/tmp \
    HTTP_PROXY= \
    http_proxy= \
    HTTPS_PROXY= \
    https_proxy= \
    NO_PROXY= \
    no_proxy= \
    FTP_PROXY= \
    ftp_proxy= \
    ALL_PROXY= \
    all_proxy=

COPY --from=trusted-telebirr-verifier-build --chown=10001:10001 /deploy/workspace ./

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:8091/readyz').then((response) => process.exit(response.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "apps/trusted-telebirr-verifier/dist/trusted-telebirr-verifier-main.js"]

# This separate target reuses only the verifier build artifacts. Its distinct entrypoint, health
# port, runtime role, and Compose profile keep the no-money shadow lane from being cross-wired to
# the live completion process.
FROM trusted-telebirr-verifier AS telebirr-shadow-verifier

ARG VCS_REF=unknown
LABEL org.opencontainers.image.title="fetanagent-telebirr-shadow-verifier" \
      org.opencontainers.image.revision="${VCS_REF}"

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:8092/readyz').then((response) => process.exit(response.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "apps/trusted-telebirr-verifier/dist/telebirr-shadow-verifier-main.js"]

FROM runtime-base AS cbe-bank-worker

ARG VCS_REF=unknown

LABEL org.opencontainers.image.title="fetanagent-cbe-bank-worker" \
      org.opencontainers.image.revision="${VCS_REF}"

ENV HOME=/tmp \
    HTTP_PROXY= \
    http_proxy= \
    HTTPS_PROXY= \
    https_proxy= \
    NO_PROXY= \
    no_proxy= \
    ALL_PROXY= \
    all_proxy=

COPY --from=cbe-bank-worker-build --chown=10001:10001 /deploy/workspace ./

CMD ["node", "apps/cbe-bank-worker/dist/production-main.js"]

# The 1win API key exists only as a protected runtime secret. This image has no
# credit authority without a dedicated database role, an enabled worker flag,
# and a separate Owner route switch admitted by the ledger.
FROM runtime-base AS onewin-credit-worker

ARG VCS_REF=unknown

LABEL org.opencontainers.image.title="fetanagent-onewin-credit-worker" \
      org.opencontainers.image.revision="${VCS_REF}"

ENV HOME=/tmp \
    HTTP_PROXY= \
    http_proxy= \
    HTTPS_PROXY= \
    https_proxy= \
    NO_PROXY= \
    no_proxy= \
    ALL_PROXY= \
    all_proxy=

COPY --from=onewin-credit-worker-build --chown=10001:10001 /deploy/workspace ./

CMD ["node", "apps/onewin-credit-worker/dist/index.js"]

# The executor uses the distribution-provided Chromium at the production-pinned
# /usr/bin/chromium path. playwright-core does not download or bundle another browser.
FROM runtime-base AS executor-runtime-base

USER root

ARG FETANAGENT_CHROMIUM_PACKAGE_VERSION
ARG FETANAGENT_DEBIAN_SECURITY_SNAPSHOT

RUN test -n "${FETANAGENT_CHROMIUM_PACKAGE_VERSION}" \
  && test -n "${FETANAGENT_DEBIAN_SECURITY_SNAPSHOT}" \
  && expr "${FETANAGENT_DEBIAN_SECURITY_SNAPSHOT}" : '[0-9]\{8\}T[0-9]\{6\}Z$' >/dev/null \
  && apt-get update \
  && apt-get install --yes --no-install-recommends ca-certificates curl \
  && curl --fail --location --silent --show-error --connect-timeout 20 --max-time 300 --retry 2 --retry-all-errors \
    --output /tmp/fetanagent-chromium.deb \
    "https://snapshot.debian.org/archive/debian-security/${FETANAGENT_DEBIAN_SECURITY_SNAPSHOT}/pool/updates/main/c/chromium/chromium_${FETANAGENT_CHROMIUM_PACKAGE_VERSION}_amd64.deb" \
  && curl --fail --location --silent --show-error --connect-timeout 20 --max-time 300 --retry 2 --retry-all-errors \
    --output /tmp/fetanagent-chromium-common.deb \
    "https://snapshot.debian.org/archive/debian-security/${FETANAGENT_DEBIAN_SECURITY_SNAPSHOT}/pool/updates/main/c/chromium/chromium-common_${FETANAGENT_CHROMIUM_PACKAGE_VERSION}_amd64.deb" \
  && printf '%s  %s\n' \
    '3c8f1f513675d8785925e67a6858407fd5461e4b1903463d127ea6e651a649de' /tmp/fetanagent-chromium.deb \
    '560f6d013d1c733d4a84e27209d80235968f3672745c27f6ecd2947ac6c12bd8' /tmp/fetanagent-chromium-common.deb \
    | sha256sum --check --strict - \
  && apt-get install --yes --no-install-recommends \
    /tmp/fetanagent-chromium.deb \
    /tmp/fetanagent-chromium-common.deb \
    fonts-liberation \
  && install -d -o 10001 -g 10001 -m 0700 /run/fetanagent-kemerbet-session-control /var/lib/fetanagent/kemerbet-sessions \
  && rm -f /tmp/fetanagent-chromium.deb /tmp/fetanagent-chromium-common.deb \
  && rm -rf /var/lib/apt/lists/*

# Docker Compose can otherwise inherit proxy authority from the Docker client's
# config.json. Keep an explicit no-proxy baseline in the executor image; the
# one-shot readiness service repeats these exact empty overrides so Compose
# cannot replace them with host-configured proxy values.
ENV HOME=/tmp \
    HTTP_PROXY= \
    http_proxy= \
    HTTPS_PROXY= \
    https_proxy= \
    NO_PROXY= \
    no_proxy= \
    FTP_PROXY= \
    ftp_proxy= \
    ALL_PROXY= \
    all_proxy=

USER 10001:10001

FROM executor-runtime-base AS executor

ARG VCS_REF=unknown
ARG FETANAGENT_CHROMIUM_PACKAGE_VERSION
ARG FETANAGENT_DEBIAN_SECURITY_SNAPSHOT
LABEL org.opencontainers.image.title="fetanagent-deposit-executor" \
      org.opencontainers.image.revision="${VCS_REF}" \
      org.opencontainers.image.chromium-package-version="${FETANAGENT_CHROMIUM_PACKAGE_VERSION}" \
      org.opencontainers.image.chromium-security-snapshot="${FETANAGENT_DEBIAN_SECURITY_SNAPSHOT}"

COPY --from=executor-build --chown=10001:10001 /deploy/workspace ./

# playwright-core is exact-pinned in the executor manifest. Refuse an image whose externally
# selected Debian Chromium package has a different major from Playwright's own Chromium contract.
RUN node -e "const fs=require('node:fs');const cp=require('node:child_process');const spec=JSON.parse(fs.readFileSync('node_modules/playwright-core/browsers.json','utf8'));const expected=spec.browsers.find((entry)=>entry.name==='chromium')?.browserVersion?.split('.')[0];const actual=cp.execFileSync('/usr/bin/chromium',['--version'],{encoding:'utf8'}).trim();if(!expected||!actual.startsWith('Chromium '+expected+'.'))process.exit(1)"

HEALTHCHECK --interval=60s --timeout=45s --start-period=120s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:8090/readyz').then((response) => process.exit(response.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "apps/executor/dist/index.js"]

# Public HTTPS is a separately selected deployment profile. This image contains only the reviewed
# gateway configuration and static landing-page assets; it receives no application secret.
FROM --platform=linux/amd64 docker.io/library/caddy:2.11.4-alpine@sha256:5f5c8640aae01df9654968d946d8f1a56c497f1dd5c5cda4cf95ab7c14d58648 AS gateway

ARG VCS_REF=unknown
LABEL org.opencontainers.image.title="fetanagent-gateway" \
      org.opencontainers.image.revision="${VCS_REF}"

COPY infra/gateway/Caddyfile /etc/caddy/Caddyfile
COPY infra/gateway/site /srv

USER 10001:10001

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 CMD ["caddy", "validate", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]

CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
