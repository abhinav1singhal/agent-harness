import type { HarnessEvent } from "@harness/protocol";
import type { ContentBlock, Message, ToolResultBlock, ToolUseBlock } from "./types";

/**
 * Rebuild the model conversation from the persisted event log, so a run can continue after a restart
 * and the event log stays the single source of truth (FR-13).
 */
export function rebuildMessages(events: HarnessEvent[]): Message[] {
  const messages: Message[] = [];
  let text = ""; // assistant text in the current turn
  let uses: ToolUseBlock[] = [];
  let results = new Map<string, ToolResultBlock>();
  // User messages sent while a tool call was still running join the same user message as its result.
  let deferred: string[] = [];

  const flushTurn = (): ToolResultBlock[] => {
    if (!text && uses.length === 0) return [];
    const content: ContentBlock[] = [];
    if (text) content.push({ type: "text", text });
    content.push(...uses);
    messages.push({ role: "assistant", content });
    // Every tool_use needs a result, even if the run was interrupted before it finished.
    const out = uses.map(
      (u) => results.get(u.id) ?? { type: "tool_result" as const, toolUseId: u.id, content: "Interrupted before this finished.", isError: true },
    );
    text = "";
    uses = [];
    results = new Map();
    return out;
  };
  const takeDeferred = (): ContentBlock[] => deferred.splice(0).map((t) => ({ type: "text" as const, text: t }));

  let pendingResults: ToolResultBlock[] = [];
  const sendResults = () => {
    if (pendingResults.length) {
      messages.push({ role: "user", content: [...pendingResults, ...takeDeferred()] });
      pendingResults = [];
    }
  };

  for (const e of events) {
    switch (e.type) {
      case "user_message": {
        if (uses.length > 0 && results.size < uses.length) {
          deferred.push(e.text);
          break;
        }
        const carried = flushTurn();
        const content: ContentBlock[] = [...pendingResults, ...carried, ...takeDeferred(), { type: "text", text: e.text }];
        pendingResults = [];
        messages.push({ role: "user", content });
        break;
      }
      case "text_delta": {
        if (results.size > 0 && results.size >= uses.length) {
          pendingResults.push(...flushTurn());
          sendResults();
        }
        text += e.text;
        break;
      }
      case "tool_call_started": {
        if (results.size > 0 && results.size >= uses.length) {
          pendingResults.push(...flushTurn());
          sendResults();
        }
        uses.push({ type: "tool_use", id: e.callId, name: e.name, input: e.args });
        break;
      }
      case "tool_call_finished":
        results.set(e.callId, { type: "tool_result", toolUseId: e.callId, content: e.output, isError: !e.ok });
        break;
      case "run_finished":
        pendingResults.push(...flushTurn());
        break;
      default:
        break;
    }
  }
  pendingResults.push(...flushTurn());
  // Leftover results only matter if a user message follows; the caller appends that.
  if (pendingResults.length || deferred.length) messages.push({ role: "user", content: [...pendingResults, ...takeDeferred()] });
  return mergeAdjacentUsers(messages);
}

/** The API needs alternating roles. Merge any two user messages in a row. */
function mergeAdjacentUsers(messages: Message[]): Message[] {
  const out: Message[] = [];
  for (const m of messages) {
    const prev = out.at(-1);
    if (prev && prev.role === "user" && m.role === "user") prev.content = [...prev.content, ...m.content];
    else out.push({ role: m.role, content: [...m.content] });
  }
  return out;
}

const OLD_RESULT_CHARS = 400;
const OLD_ARG_CHARS = 300;
const KEEP_RECENT_MESSAGES = 8;

/**
 * Cheap context trimming before every model call: old tool outputs and big file contents the model
 * wrote earlier are shortened, because the files are on disk and the model can read them again.
 */
export function compactHistory(messages: Message[], keepRecent = KEEP_RECENT_MESSAGES): Message[] {
  const cutoff = messages.length - keepRecent;
  return messages.map((m, i) => {
    if (i >= cutoff) return m;
    return {
      role: m.role,
      content: m.content.map((b): ContentBlock => {
        if (b.type === "tool_result" && b.content.length > OLD_RESULT_CHARS) {
          return { ...b, content: `${b.content.slice(0, OLD_RESULT_CHARS)}\n[older output shortened]` };
        }
        if (b.type === "tool_use") {
          const input: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(b.input)) {
            input[k] = typeof v === "string" && v.length > OLD_ARG_CHARS ? `${v.slice(0, OLD_ARG_CHARS)} [shortened]` : v;
          }
          return { ...b, input };
        }
        return b;
      }),
    };
  });
}
