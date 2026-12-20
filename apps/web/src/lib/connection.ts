import type { ClientMessage, HarnessEvent, ServerMessage } from "@harness/protocol";

export type ConnectionStatus = "connecting" | "live" | "offline";

export interface WebSocketLike {
  readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export interface ConnectionOptions {
  url: string;
  /** The last sequence number the screen has, asked for again on every (re)connect. */
  getLastSeq: () => number;
  onEvent: (e: HarnessEvent) => void;
  onStatus: (s: ConnectionStatus) => void;
  onReady?: (info: { lastSeq: number; running: boolean }) => void;
  onRejected?: (reason: string) => void;
  /** Injectable for tests. */
  createSocket?: (url: string) => WebSocketLike;
  minDelayMs?: number;
  maxDelayMs?: number;
}

const OPEN = 1;

/**
 * One project's live connection. On every (re)connect it says hello with the last sequence number
 * it has and the server replays the rest, so a reload or a dropped Wi-Fi loses nothing (ADR 0005).
 */
export class Connection {
  private socket?: WebSocketLike;
  private closed = false;
  private attempt = 0;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private o: ConnectionOptions) {}

  start(): void {
    this.closed = false;
    this.open();
  }

  stop(): void {
    this.closed = true;
    clearTimeout(this.timer);
    const s = this.socket;
    this.socket = undefined;
    if (s) {
      s.onclose = s.onmessage = s.onerror = s.onopen = null;
      s.close();
    }
  }

  /** Drop the socket and connect again; used when the screen notices a gap. */
  resync(): void {
    const s = this.socket;
    if (s) {
      s.onclose = s.onmessage = s.onerror = s.onopen = null;
      s.close();
      this.socket = undefined;
    }
    clearTimeout(this.timer);
    if (!this.closed) this.open();
  }

  send(msg: ClientMessage): boolean {
    if (!this.socket || this.socket.readyState !== OPEN) return false;
    this.socket.send(JSON.stringify(msg));
    return true;
  }

  private open(): void {
    this.o.onStatus("connecting");
    const make = this.o.createSocket ?? ((u: string) => new WebSocket(u) as unknown as WebSocketLike);
    const s = make(this.o.url);
    this.socket = s;
    s.onopen = () => {
      this.send({ type: "hello", lastSeq: this.o.getLastSeq() });
    };
    s.onmessage = (ev) => {
      let msg: ServerMessage;
      try {
        msg = JSON.parse(String(ev.data)) as ServerMessage;
      } catch {
        return;
      }
      if (msg.type === "event") this.o.onEvent(msg.event);
      else if (msg.type === "ready") {
        this.attempt = 0;
        this.o.onStatus("live");
        this.o.onReady?.({ lastSeq: msg.lastSeq, running: msg.running });
      } else if (msg.type === "rejected") this.o.onRejected?.(msg.reason);
    };
    s.onclose = () => {
      if (this.closed || this.socket !== s) return;
      this.socket = undefined;
      this.o.onStatus("offline");
      const min = this.o.minDelayMs ?? 500;
      const max = this.o.maxDelayMs ?? 5000;
      const delay = Math.min(max, min * 2 ** this.attempt++);
      this.timer = setTimeout(() => this.open(), delay);
    };
    s.onerror = () => {
      /* onclose follows */
    };
  }
}

export function wsUrl(projectId: string, loc: { protocol: string; host: string } = window.location): string {
  return `${loc.protocol === "https:" ? "wss" : "ws"}://${loc.host}/ws/projects/${encodeURIComponent(projectId)}`;
}
