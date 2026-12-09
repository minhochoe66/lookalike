# 저장소 루트에서 빌드: docker build -f server/Dockerfile -t lookalike-server .
FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci --omit=dev --workspace server --include-workspace-root=false
COPY shared shared
COPY server/src server/src
COPY server/tsconfig.json server/
COPY tsconfig.base.json ./
ENV NODE_ENV=production PORT=2567
EXPOSE 2567
CMD ["npm", "start", "--workspace", "server"]
