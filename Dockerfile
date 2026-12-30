FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 DATA_DIR=/data CACHE_DIR=/tmp
# node:sqlite est intégré à Node 22, qui l'annonce encore comme expérimental à chaque lancement.
ENV NODE_OPTIONS=--disable-warning=ExperimentalWarning
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server server
COPY public public
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s --start-period=90s --start-interval=1s CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
# Tas plafonné : sans limite, Node laisse grossir la mémoire avant de la nettoyer.
CMD ["node", "--max-old-space-size=192", "--max-semi-space-size=4", "server/index.js"]
