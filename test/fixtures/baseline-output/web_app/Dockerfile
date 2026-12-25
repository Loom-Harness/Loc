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
# npm retries a TLS certificate error like a network fault, which looks like a
# hang.  Check the registry's certificate first, so a build behind a
# TLS-intercepting proxy fails at once and says what to do.
RUN NODE_USE_ENV_PROXY=1 node -e "const url = process.argv[1]; setTimeout(() => process.exit(0), 20000); fetch(url).then(() => process.exit(0), (e) => { const code = String(e.cause?.code); if (!/CERT|ISSUER|SIGNATURE/.test(code)) process.exit(0); console.error('npm cannot verify the TLS certificate of ' + url + ' (' + code + '). Behind a TLS-intercepting proxy, copy its CA certificate (*.crt) into certs/ and build again.'); process.exit(1); })" "$(npm config get registry)"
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
EXPOSE 3000
CMD ["npx", "vite", "preview", "--host", "0.0.0.0", "--port", "3000"]
