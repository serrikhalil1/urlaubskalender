# Urlaubskalender als Container. Gebaut wird das Image automatisch von GitHub (.github/workflows/release.yml);
# zum Ausprobieren lokal: docker build -t urlaubskalender .
# Basis-Image mit fester Prüfsumme; Dependabot schlägt neue Fassungen als Pull Request vor.
FROM node:24-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4

LABEL org.opencontainers.image.source="https://github.com/serrikhalil1/urlaubskalender" \
      org.opencontainers.image.licenses="AGPL-3.0-only"

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && npm cache clean --force

COPY server ./server
COPY public ./public

# Der Dienst läuft als Benutzer node (ID 1000) ohne Administratorrechte und kann sein eigenes Programm nicht verändern.
USER 1000:1000

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

CMD ["node", "server/index.js"]
