# The Node server and its frontend from client/.
FROM node:24-alpine AS met-hub
WORKDIR /app
# esbuild bundles are standalone (externals: pg-native only, an optional peer
# of pg) — no runtime npm install needed.
COPY esdist/be/main.js /app/
COPY web/public/ /app/html/
COPY esdist/fe/ public/ client/index.html /app/html/
RUN ln -sf /app/html/ /app/html/callback && \
    addgroup -S appgroup && adduser -S appuser -G appgroup && \
    chown -R appuser:appgroup /app
USER appuser
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8089/health || exit 1
CMD ["node", "/app/main.js"]

FROM node:24-alpine AS met-hub-store
WORKDIR /app
COPY esdist/be/store.js /app/
RUN addgroup -S appgroup && adduser -S appuser -G appgroup && \
    chown -R appuser:appgroup /app
USER appuser
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD pgrep -f store.js || exit 1
CMD ["node", "/app/store.js"]

# The Node server with the new frontend from web/.
FROM met-hub AS met-hub-new-web
USER root
RUN rm -rf /app/html
COPY web/dist/ /app/html/
RUN ln -s /app/html/ /app/html/callback && chown -R appuser:appgroup /app/html
USER appuser

# The Rust server from backend/, one program for everything. `dist/met-hub` is a static build for musl, see README.md.
FROM alpine:3 AS rust
WORKDIR /app
RUN apk add --no-cache ca-certificates && addgroup -S appgroup && adduser -S appuser -G appgroup
COPY dist/met-hub /app/met-hub
COPY web/dist/ /app/html/
RUN ln -s /app/html/ /app/html/callback
USER appuser
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 CMD ["/app/met-hub", "health", "web"]
ENTRYPOINT ["/app/met-hub"]
CMD ["all"]

FROM rust AS rust-web
CMD ["web"]

FROM rust AS rust-store
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 CMD ["/app/met-hub", "health", "store"]
CMD ["store"]
