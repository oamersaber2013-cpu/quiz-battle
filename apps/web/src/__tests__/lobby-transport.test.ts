import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Server } from "socket.io";
import { io as connectClient, Socket } from "socket.io-client";

let mockApiOrigin: string;
jest.mock("@/lib/apiOrigin", () => ({ getApiOrigin: () => mockApiOrigin }));

describe("lobby transport negotiation", () => {
  const http = createServer();
  const roomId = "transport-room";
  let profile = "normal";
  let attempts: string[];
  const held: Array<() => void> = [];
  const server = new Server(http);
  let peerAuthenticatedAt = 0;
  server.engine.use((request: IncomingMessage, response: ServerResponse, next: (err?: Error) => void) => {
    const query = new URL(request.url!, "http://localhost").searchParams;
    const transport = query.get("transport")!;
    if (!query.has("sid")) attempts.push(transport);
    if ((profile === "slow polling" && transport === "polling") ||
        (profile === "stalled websocket" && transport === "websocket")) {
      held.push(() => next(new Error("fixture closed")));
      return;
    }
    if (profile === "blocked websocket" && transport === "websocket") {
      next(new Error("websocket unavailable"));
      return;
    }
    if (profile === "slow polling acknowledgement" && transport === "polling" && request.method === "GET" && query.has("sid")) {
      // Hold the response carrying the namespace CONNECT after the server has
      // authenticated the peer. The first handshake and auth POST still finish.
      const end = response.end.bind(response);
      response.end = function(data: string, ...args: any[]) {
        const finish = () => Reflect.apply(end, response, [data, ...args]);
        if (String(data).split("\x1e").some(packet => packet.startsWith("40{"))) held.push(finish);
        else finish();
        return response;
      } as typeof response.end;
    }
    next();
  });
  let client: typeof import("@/lib/socket");
  let host: Socket;
  let unsubscribe: (() => void) | undefined;

  beforeAll(async () => {
    server.on("connection", socket => {
      if (socket.handshake.auth.userId === "peer") peerAuthenticatedAt = Date.now();
      socket.on("game:join", ({ gameId }, ack) => {
        socket.join(gameId);
        socket.to(gameId).emit("game:playerJoined", socket.handshake.auth.userId);
        ack({ success: true });
      });
    });
    await new Promise<void>(ready => http.listen(0, "127.0.0.1", ready));
    mockApiOrigin = "http://127.0.0.1:" + (http.address() as AddressInfo).port;
    client = await import("@/lib/socket");
  });
  beforeEach(async () => {
    profile = "normal";
    peerAuthenticatedAt = 0;
    attempts = [];
    host = connectClient(mockApiOrigin, { transports: ["websocket"], forceNew: true, reconnection: false });
    await host.timeout(3000).emitWithAck("game:join", { gameId: roomId });
    attempts = [];
  });
  afterEach(() => {
    unsubscribe?.();
    client.disconnectSocket();
    host.disconnect();
    held.splice(0).forEach(release => release());
  });
  afterAll(async () => {
    await new Promise<void>(done => server.close(() => done()));
  });

  function nextRosterUpdate(): Promise<string> {
    return new Promise((resolve, reject) => {
      const deadline = setTimeout(() => {
        const authDuration = peerAuthenticatedAt ? Date.now() - peerAuthenticatedAt : 0;
        reject(new Error(`Host still waiting; attempted ${attempts.join(", ")}, authenticated for ${authDuration}ms`));
      }, 4900);
      host.once("game:playerJoined", id => {
        clearTimeout(deadline);
        resolve(id);
      });
    });
  }

  it.each(["slow polling", "slow polling acknowledgement", "blocked websocket", "stalled websocket"])(
    "admits the peer and updates the host before five seconds with %s", async scenario => {
      profile = scenario;
      const seen = nextRosterUpdate();
      const peer = client.connectSocket("peer", "Peer", "peer-token", true);
      const joined = new Promise<void>((resolve, reject) => {
        unsubscribe = client.subscribeGameRoom(peer, roomId, false, {
          onJoining: () => {}, onJoined: resolve, onError: message => reject(new Error(message)),
        });
      });
      const [, player] = await Promise.all([joined, seen]);
      expect(player).toBe("peer");
      expect(attempts[0]).toBe("websocket");
      expect(peer.io.engine.transport.name).toBe(scenario.startsWith("slow polling") ? "websocket" : "polling");

      if (scenario === "stalled websocket") {
        // The next network has a healthy WebSocket and a stalled polling path.
        profile = "slow polling";
        peerAuthenticatedAt = 0;
        attempts = [];
        const rejoined = nextRosterUpdate();
        peer.io.engine.close();
        expect(await rejoined).toBe("peer");
        expect(attempts[0]).toBe("websocket");
      }
    }, 12000);
});
