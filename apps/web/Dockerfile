# Build context is the REPO ROOT (see docker-compose.yml): the web app
# imports fixture JSON from ../../../../fixtures, so the image preserves
# the repo layout at /repo (apps/web + fixtures side by side).
FROM node:22-alpine

WORKDIR /repo

COPY apps/web/package.json apps/web/package-lock.json ./apps/web/
COPY apps/web/scripts/copy-wasm.mjs ./apps/web/scripts/copy-wasm.mjs
RUN cd apps/web && npm ci

COPY apps/web ./apps/web
COPY fixtures ./fixtures

ARG NEXT_PUBLIC_TAMWIN_HUB_URL=http://localhost:8000
ENV NEXT_PUBLIC_TAMWIN_HUB_URL=$NEXT_PUBLIC_TAMWIN_HUB_URL
RUN cd apps/web && npm run build

RUN chown -R node:node /repo/apps/web
USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --retries=3 \
    CMD wget -qO- http://127.0.0.1:3000/ >/dev/null 2>&1 || exit 1

# Container-internal bind only; host exposure is controlled by the compose
# loopback bind (127.0.0.1 by default, TAMWIN_BIND opt-in widen).
CMD ["npm", "--prefix", "apps/web", "run", "start", "--", "-p", "3000", "-H", "0.0.0.0"]
