FROM node:24-slim
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY . .
RUN npm install --omit=dev
RUN mkdir -p storage && chown node:node storage
USER node
CMD ["node", "src/server.mjs"]
