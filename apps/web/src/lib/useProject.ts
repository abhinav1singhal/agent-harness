import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { HarnessEvent } from "@harness/protocol";
import { Connection, wsUrl, type ConnectionStatus } from "./connection";
import { initialState, reduce, type ViewState } from "./state";

export interface ProjectLive {
  state: ViewState;
  status: ConnectionStatus;
  /** Commands. Each returns false when the connection is not live, so the screen can say so. */
  sendMessage(text: string): boolean;
  stop(): boolean;
  approve(approvalId: string): boolean;
  deny(approvalId: string): boolean;
  rejected?: string;
}

/** Everything one open project needs: its live state, and the commands. Reconnects and replays by itself. */
export function useProject(projectId: string | undefined): ProjectLive {
  const stateRef = useRef<ViewState>(initialState());
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const [status, setStatus] = useState<ConnectionStatus>("connecting");
  const [rejected, setRejected] = useState<string>();
  const connRef = useRef<Connection>();

  useEffect(() => {
    stateRef.current = initialState();
    setRejected(undefined);
    bump();
    if (!projectId) return;
    let pending = false;
    const conn = new Connection({
      url: wsUrl(projectId),
      getLastSeq: () => stateRef.current.lastSeq,
      onEvent: (e: HarnessEvent) => {
        stateRef.current = reduce(stateRef.current, e);
        // Redraw at most once per frame, so a burst of text deltas stays smooth.
        if (!pending) {
          pending = true;
          requestAnimationFrame(() => {
            pending = false;
            bump();
            if (stateRef.current.gap) {
              stateRef.current = { ...stateRef.current, gap: false };
              conn.resync();
            }
          });
        }
      },
      onStatus: setStatus,
      onRejected: setRejected,
    });
    connRef.current = conn;
    conn.start();
    return () => {
      conn.stop();
      connRef.current = undefined;
    };
  }, [projectId]);

  const send = useCallback((m: Parameters<Connection["send"]>[0]) => connRef.current?.send(m) ?? false, []);
  return {
    state: stateRef.current,
    status,
    rejected,
    sendMessage: (text) => send({ type: "send_message", text }),
    stop: () => send({ type: "stop" }),
    approve: (approvalId) => send({ type: "approve", approvalId }),
    deny: (approvalId) => send({ type: "deny", approvalId }),
  };
}
