# 저장소 루트에서 빌드: docker build -f server/Dockerfile -t lookalike .
# 게임 화면(client)까지 빌드해 넣어서, 컨테이너 하나가 게임 화면과 게임 서버를 같은 주소로 내보낸다.

# 1단계: 게임 화면 빌드
FROM node:24-slim AS client
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci --workspace client --include-workspace-root=false
COPY shared shared
COPY client client
# 게임 화면을 다른 곳(GitHub Pages 등)에 따로 올릴 때만 게임 서버 주소를 넣는다. 비우면 같은 주소로 접속한다.
ARG VITE_SERVER_URL=
RUN npm run build --workspace client

# 2단계: 게임 서버 실행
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
COPY --from=client /app/client/dist client/dist
ENV NODE_ENV=production PORT=2567
EXPOSE 2567
CMD ["npm", "start", "--workspace", "server"]
