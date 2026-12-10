import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Server } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { ROOM_NAME } from "@lookalike/shared";
import { GameRoom } from "./GameRoom";
import { serveClient } from "./static";

const port = Number(process.env.PORT ?? 2567);

// 빌드된 게임 화면이 있으면 같은 주소에서 함께 내보낸다 (npm run build → client/dist)
const clientDist = path.resolve(
  process.env.CLIENT_DIST ?? fileURLToPath(new URL("../../client/dist", import.meta.url)),
);
const client = existsSync(path.join(clientDist, "index.html")) ? serveClient(clientDist) : null;

const server = new Server({
  transport: new WebSocketTransport({ pingInterval: 5000 }),
  greet: false,
  ...(client && {
    express: (app) => {
      app.use(client.handler);
    },
  }),
});

server.define(ROOM_NAME, GameRoom);

await server.listen(port, "0.0.0.0");
console.log(`[lookalike] game server listening on :${port}`);
if (client) {
  const files = await client.warm();
  console.log(`[lookalike] serving game client (${files} files) from ${clientDist}`);
  console.log(`[lookalike] open http://localhost:${port}/ to play`);
} else {
  console.log(`[lookalike] no client build at ${clientDist} (run "npm run build" to serve the game from this server)`);
}
