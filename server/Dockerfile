FROM node:22-slim
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
USER node
CMD ["node", "--disable-warning=ExperimentalWarning", "src/gateway.ts"]
