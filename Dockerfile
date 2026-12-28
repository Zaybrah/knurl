# syntax=docker/dockerfile:1
# Knurl: one self-contained container serving the web app, the API and WebSockets on port 8080.
# Data (SQLite) lives in /data; mount a volume there.

ARG NODE_VERSION=24

# Only the workspace manifests and the lockfile, so the dependency layer below stays cached
# until one of them changes, and new workspace packages are picked up automatically.
FROM node:${NODE_VERSION}-slim AS manifests
WORKDIR /src
COPY . .
RUN find . -type f ! -name package.json ! -name pnpm-lock.yaml ! -name pnpm-workspace.yaml -delete \
 && find . -mindepth 1 -type d -empty -delete

FROM node:${NODE_VERSION}-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /src
COPY --from=manifests /src ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm install --frozen-lockfile
# --build-arg KNURL_CAMERA_MODEL=true adds the experimental camera model, and the one that checks which number is
# the 20, to the web app, at /models/ (about 12.5 MB each). A failed download or a wrong SHA-256 fails the build. Before
# the full COPY, so the layer stays cached until model.json, check-20.json or the script changes.
ARG KNURL_CAMERA_MODEL=false
COPY packages/detector-onnx/model.json packages/detector-onnx/check-20.json packages/detector-onnx/
COPY packages/detector-onnx/scripts/fetch-model.mjs packages/detector-onnx/scripts/
RUN case "$KNURL_CAMERA_MODEL" in \
      true) node packages/detector-onnx/scripts/fetch-model.mjs --out apps/web/public/models ;; \
      false|"") ;; \
      *) echo "KNURL_CAMERA_MODEL must be true or false, not '$KNURL_CAMERA_MODEL'" >&2; exit 1 ;; \
    esac
COPY . .
# The version in client error reports: by default the commit, read from the .git files .dockerignore keeps.
# --build-arg KNURL_VERSION=<anything> overrides it.
ARG KNURL_VERSION
RUN pnpm --filter @knurl/server --filter @knurl/web build
# The server bundle includes the workspace packages; only its own third-party dependencies are needed at runtime.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm --filter @knurl/server deploy --prod --legacy /out

FROM node:${NODE_VERSION}-slim
ENV NODE_ENV=production \
    PORT=8080 \
    HOST=0.0.0.0 \
    DATABASE_PATH=/data/knurl.db \
    PUBLIC_DIR=/app/public
WORKDIR /app
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /src/apps/server/dist ./dist
COPY --from=build /src/apps/web/dist ./public
COPY LICENSE ./
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/main.js"]
