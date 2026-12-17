# ProgrammArtist's collaboration server.
#
# The base image is pinned by digest, not by tag: a tag can move, so
# `node:22-slim` could quietly become a different image than the one reviewed.
# Bump the digest deliberately, with the checks passing.
FROM node:22-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070

ENV NODE_ENV=production
WORKDIR /app

# A dependency's install script is the usual place a supply-chain attack hides,
# so none is allowed to run. There are no runtime dependencies now that accounts
# and Postgres are gone; the lock file keeps the dev tools pinned.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && npm cache clean --force

COPY . .

ENV PORT=8080
EXPOSE 8080

# The image runs as the unprivileged `node` user the base image provides.
USER node

# The healthcheck probes an /api/ path, because only those reach the container:
# a bare /healthz is answered by the hosting layer in front of it.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/index.mjs"]