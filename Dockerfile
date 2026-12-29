# NuxPilot without a Cloudflare account. Guide: docs/user/22-docker.md
FROM node:24-slim AS build
WORKDIR /src
ENV CI=1 WRANGLER_SEND_METRICS=false NUXT_TELEMETRY_DISABLED=1
RUN npm install -g pnpm@10.33.0
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN pnpm fetch
COPY . .
RUN pnpm install --frozen-lockfile --offline
RUN pnpm --filter @nuxpilot/web build && pnpm --filter @nuxpilot/selfhost build
RUN pnpm --filter @nuxpilot/selfhost deploy --prod --legacy /out

FROM node:24-slim
# workerd makes HTTPS requests with the system's certificates.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates tini && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production DATA_DIR=/data PORT=8080
WORKDIR /app
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /src/selfhost/app ./app
COPY selfhost/package.json selfhost/server.mjs selfhost/gate.mjs selfhost/network.mjs ./
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["tini", "--"]
CMD ["node", "server.mjs"]
