FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --omit=dev --no-audit --no-fund
COPY --chown=node:node definition.js server.mjs ./
USER node
EXPOSE 8080 9090
HEALTHCHECK --interval=2s --timeout=2s --retries=30 CMD ["node", "-e", "fetch('http://127.0.0.1:9090/calls',{headers:{authorization:'Bearer '+process.env.BLACKBOX_MOCK_TOKEN}}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "server.mjs"]
