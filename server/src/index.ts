import { Server } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { ROOM_NAME } from "@lookalike/shared";
import { GameRoom } from "./GameRoom";

const port = Number(process.env.PORT ?? 2567);

const server = new Server({
  transport: new WebSocketTransport({ pingInterval: 5000 }),
  greet: false,
});

server.define(ROOM_NAME, GameRoom);

await server.listen(port, "0.0.0.0");
console.log(`[lookalike] game server listening on :${port}`);
