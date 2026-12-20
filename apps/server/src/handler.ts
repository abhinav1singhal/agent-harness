/** What the WebSocket layer asks the rest of the server to do. Implemented by the run orchestrator. */
export type CommandResult = { ok: true } | { ok: false; reason: string };

export interface CommandHandler {
  sendMessage(projectId: string, text: string): Promise<CommandResult>;
  stop(projectId: string): Promise<CommandResult>;
  resolveApproval(projectId: string, approvalId: string, decision: "approved" | "denied"): Promise<CommandResult>;
  isRunning(projectId: string): boolean;
}
