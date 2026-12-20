import websocket from "@fastify/websocket";
import { parseClientMessage, type HarnessEvent, type ServerMessage } from "@harness/protocol";
import type { Store } from "@harness/store";
import Fastify, { type FastifyInstance } from "fastify";
import type { WebSocket } from "ws";
import type { CommandHandler } from "./handler.js";
import { registerApi, type ApiServices } from "./api.js";
import { hostAllowed, originAllowed } from "./guard.js";

export const LOCALHOST = "127.0.0.1";
const HELLO_TIMEOUT_MS = 5000;
const REPLAY_BATCH = 500;
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;

export interface ServerOptions {
  store: Store;
  handler: CommandHandler;
  api?: ApiServices;
}

export async function buildServer(opts: ServerOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  await app.register(websocket, { options: { maxPayload: 256 * 1024 } });

  // Local-only guard on every request, including the WebSocket upgrade.
  app.addHook("onRequest", async (req, reply) => {
    if (!hostAllowed(req.headers.host)) return reply.code(403).send({ error: "Only localhost may use this server." });
    if (!originAllowed(req.headers.origin)) return reply.code(403).send({ error: "Cross-site requests are not allowed." });
  });

  app.get<{ Params: { projectId: string } }>("/ws/projects/:projectId", { websocket: true }, (socket, req) => {
    void serveSocket(socket, req.params.projectId, opts);
  });

  registerApi(app, opts.api ?? {});

  return app;
}

function send(socket: WebSocket, msg: ServerMessage): boolean {
  if (socket.readyState !== socket.OPEN) return false;
  if (socket.bufferedAmount > MAX_BUFFERED_BYTES) {
    // A client that cannot keep up reconnects and replays from its last sequence number.
    socket.close(1013, "slow consumer");
    return false;
  }
  socket.send(JSON.stringify(msg));
  return true;
}

async function serveSocket(socket: WebSocket, projectId: string, { store, handler }: ServerOptions) {
  if (!store.getProject(projectId)) {
    socket.close(4404, "unknown project");
    return;
  }

  // 1. Subscribe first and hold live events back, so nothing that arrives during replay is lost or doubled.
  let live = false;
  let sentUpTo = 0;
  const held: HarnessEvent[] = [];
  const off = store.onAppend((pid, event) => {
    if (pid !== projectId) return;
    if (!live) held.push(event);
    else if (event.seq > sentUpTo) {
      sentUpTo = event.seq;
      send(socket, { type: "event", event });
    }
  });
  socket.on("close", off);

  let greeted = false;
  const helloTimer = setTimeout(() => {
    if (!greeted) socket.close(4400, "hello expected");
  }, HELLO_TIMEOUT_MS);
  socket.on("close", () => clearTimeout(helloTimer));

  const reject = (reason: string) => send(socket, { type: "rejected", reason });

  socket.on("message", async (data: Buffer) => {
    const parsed = parseClientMessage(data.toString());
    if (!parsed.ok) return void reject(`Invalid message: ${parsed.error}`);
    const msg = parsed.value;

    if (msg.type === "hello") {
      if (greeted) return void reject("Already greeted.");
      greeted = true;
      clearTimeout(helloTimer);
      // 2. Replay everything after the client's last sequence number, in order, in batches.
      let after = msg.lastSeq;
      for (;;) {
        const batch = store.eventsAfter(projectId, after, REPLAY_BATCH);
        for (const event of batch) if (!send(socket, { type: "event", event })) return;
        if (batch.length) after = batch.at(-1)!.seq;
        if (batch.length < REPLAY_BATCH) break;
        await new Promise((r) => setImmediate(r)); // let other work run between batches
      }
      sentUpTo = after;
      // 3. Release what arrived meanwhile (only events not already sent), then go live.
      for (const event of held.splice(0)) {
        if (event.seq > sentUpTo) {
          sentUpTo = event.seq;
          send(socket, { type: "event", event });
        }
      }
      live = true;
      send(socket, { type: "ready", lastSeq: sentUpTo, running: handler.isRunning(projectId) });
      return;
    }

    if (!greeted) return void reject("Send hello first.");
    try {
      const result =
        msg.type === "send_message" ? await handler.sendMessage(projectId, msg.text)
        : msg.type === "stop" ? await handler.stop(projectId)
        : await handler.resolveApproval(projectId, msg.approvalId, msg.type === "approve" ? "approved" : "denied");
      if (!result.ok) reject(result.reason);
    } catch (e) {
      reject(e instanceof Error ? e.message : "Something went wrong handling that command.");
    }
  });
}

export async function listen(app: FastifyInstance, port = 0): Promise<number> {
  await app.listen({ port, host: LOCALHOST }); // loopback only (ADR 0002)
  return (app.server.address() as { port: number }).port;
}
