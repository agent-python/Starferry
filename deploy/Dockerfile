FROM node:24-alpine
WORKDIR /srv/starferry
COPY --chown=node:node relay.cjs THIRD_PARTY_NOTICES.txt ./
COPY --chown=node:node web/ ./web/
USER node
ENV NODE_ENV=production STAR_BIND=127.0.0.1 STAR_PORT=43827
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD ["node","-e","fetch('http://127.0.0.1:43827/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node","relay.cjs"]
