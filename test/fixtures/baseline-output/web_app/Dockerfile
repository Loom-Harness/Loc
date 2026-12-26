# syntax=docker/dockerfile:1
# Auto-generated.

FROM node:24-alpine AS build
WORKDIR /app
# Optional proxy CAs — drop *.crt files into ./certs/ to make npm
# trust them.  The directory always exists (with a .gitkeep), so
# this COPY is a no-op when no CAs are configured.
COPY certs/ /usr/local/share/ca-certificates/
RUN cat /usr/local/share/ca-certificates/*.crt 2>/dev/null >> /etc/ssl/cert.pem || true
ENV NODE_EXTRA_CA_CERTS=/etc/ssl/cert.pem NPM_CONFIG_CAFILE=/etc/ssl/cert.pem
COPY package.json .npmrc* ./
# Use plain "npm install" rather than "npm ci": the generator emits no
# package-lock.json so npm ci exits with EUSAGE and dumps its whole usage
# text into the build log.  --no-audit --no-fund keeps the log clean and
# skips two registry round-trips.  The fetch-retry flags ride out a transient
# ECONNRESET from the registry instead of failing the whole image build.
RUN npm install --no-audit --no-fund --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000
COPY . .
RUN npm run build

FROM node:24-alpine AS runtime
WORKDIR /app
ENV PORT=3000
COPY --from=build /app/dist ./dist
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/vite.config.ts ./vite.config.ts
COPY --from=build /app/node_modules ./node_modules
# Run unprivileged: the base image's `node` user (uid 1000), by number so a
# k8s `runAsNonRoot` check can verify it.  The app tree stays root-owned and
# read-only to it, and the server writes nothing: `--configLoader native` has Node
# load vite.config.ts itself instead of Vite bundling it to a file, so the
# container also runs with a read-only root file system.
USER 1000:1000
EXPOSE 3000
CMD ["npx", "vite", "preview", "--host", "0.0.0.0", "--port", "3000", "--configLoader", "native"]
