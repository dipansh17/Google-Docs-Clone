import { DurableObject } from "cloudflare:workers";

const EMPTY_DOCUMENT = { ops: [] };

const isDocument = (value: unknown): value is { ops: unknown[] } =>
  typeof value === "object" &&
  value !== null &&
  "ops" in value &&
  Array.isArray(value.ops);

const send = (socket: WebSocket, message: Record<string, unknown>) => {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(message));
  }
};

export class DocumentRoom extends DurableObject {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS document_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        content TEXT NOT NULL
      )
    `);
    ctx.storage.sql.exec(
      "INSERT OR IGNORE INTO document_state (id, content) VALUES (1, ?)",
      JSON.stringify(EMPTY_DOCUMENT),
    );
  }

  fetch(request: Request): Response {
    if (
      request.method !== "GET" ||
      request.headers.get("Upgrade")?.toLowerCase() !== "websocket"
    ) {
      return new Response("Expected a WebSocket upgrade request", { status: 426 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);

    const document = this.ctx.storage.sql
      .exec<{ content: string }>("SELECT content FROM document_state WHERE id = 1")
      .toArray()[0];

    if (!document) {
      server.close(1011, "Document storage is unavailable");
      return new Response("Document storage is unavailable", { status: 500 });
    }

    send(server, { type: "load-document", data: JSON.parse(document.content) });
    this.broadcastRoomUsers();

    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): void {
    if (typeof message !== "string") {
      send(socket, { type: "error", message: "Expected a text message" });
      return;
    }

    let payload: { type?: string; delta?: unknown; data?: unknown };
    try {
      payload = JSON.parse(message);
    } catch (error) {
      console.error("Invalid collaboration message:", error);
      send(socket, { type: "error", message: "Invalid message format" });
      return;
    }

    if (payload.type === "send-changes") {
      if (!isDocument(payload.delta)) {
        send(socket, { type: "error", message: "Invalid document change" });
        return;
      }

      this.broadcast({ type: "receive-changes", delta: payload.delta }, socket);
      return;
    }

    if (payload.type === "save-document") {
      if (!isDocument(payload.data)) {
        send(socket, { type: "error", message: "Invalid document data" });
        return;
      }

      this.ctx.storage.sql.exec(
        `INSERT INTO document_state (id, content) VALUES (1, ?)
         ON CONFLICT(id) DO UPDATE SET content = excluded.content`,
        JSON.stringify(payload.data),
      );
      this.broadcast({ type: "document-saved", savedAt: Date.now() });
      return;
    }

    send(socket, { type: "error", message: "Unknown collaboration message" });
  }

  webSocketClose(): void {
    this.broadcastRoomUsers();
  }

  webSocketError(socket: WebSocket): void {
    socket.close(1011, "WebSocket error");
    this.broadcastRoomUsers();
  }

  private broadcast(
    message: Record<string, unknown>,
    except?: WebSocket,
  ): void {
    for (const socket of this.ctx.getWebSockets()) {
      if (socket !== except) send(socket, message);
    }
  }

  private broadcastRoomUsers(): void {
    const activeUsers = this.ctx
      .getWebSockets()
      .filter((socket) => socket.readyState === WebSocket.OPEN).length;
    this.broadcast({ type: "room-users", count: activeUsers });
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return Response.json({ status: "ok" });
    }

    const match = url.pathname.match(/^\/ws\/([^/]+)$/);
    if (!match) {
      return new Response("Not found", { status: 404 });
    }

    let documentId: string;
    try {
      documentId = decodeURIComponent(match[1]);
    } catch {
      return new Response("Invalid document ID", { status: 400 });
    }

    if (!/^[\w-]{1,128}$/.test(documentId)) {
      return new Response("Invalid document ID", { status: 400 });
    }

    const room = env.DOCUMENT_ROOMS.getByName(documentId);
    return room.fetch(request);
  },
} satisfies ExportedHandler<Env>;
