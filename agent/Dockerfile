# Ahead agent: indexer, underwriter and HTTP API. Build from the repo root (it needs the pnpm workspace and packages/aevum):
#   docker compose build agent
FROM node:24-slim
ENV NODE_ENV=production PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable && corepack prepare pnpm@10.8.1 --activate
WORKDIR /app

# Dependencies first, so code changes don't reinstall them.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/aevum/package.json packages/aevum/
COPY agent/package.json agent/
RUN pnpm install --frozen-lockfile --prod --filter agent...

COPY packages/aevum/src packages/aevum/src
COPY agent/src agent/src
COPY agent/tsconfig.json agent/

WORKDIR /app/agent
RUN mkdir -p /data && chown node:node /data
USER node
ENV DB_PATH=/data/ahead.sqlite PORT=8787 ERRORS_LOG=/data/logs/errors.jsonl
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--import", "tsx", "src/main.ts"]
