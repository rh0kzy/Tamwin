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

EXPOSE 3000
CMD ["npm", "--prefix", "apps/web", "run", "start", "--", "-p", "3000", "-H", "0.0.0.0"]
