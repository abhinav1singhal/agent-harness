/**
 * Three-tier permission policy for shell commands (FR-15): allow, ask, deny.
 * File tools are already confined to the workspace by the sandbox path guard, so writes outside the
 * workspace are impossible through them. This policy covers the shell, where it is a second line of
 * defense: the container (ADR 0004) is the real boundary.
 */
export type Decision = { tier: "allow" } | { tier: "ask"; reason: string } | { tier: "deny"; reason: string };

interface Rule {
  re: RegExp;
  reason: string;
}

const DENY: Rule[] = [
  { re: /(^|[\s;&|(])sudo(\s|$)/, reason: "sudo is not allowed" },
  { re: /(^|[\s;&|(])su\s+-?\w*(\s|$)/, reason: "switching users is not allowed" },
  { re: /\brm\s+(-[a-zA-Z]*\s+)*(-[a-zA-Z]*[rf][a-zA-Z]*\s+)+(\/|~|\$HOME|\/\*|\.\.)(\s|$)/, reason: "deleting the filesystem root, home or parent folders is not allowed" },
  { re: /\b(mkfs|fdisk|mount|umount|chown\s+-R\s+\/|shutdown|reboot|halt|poweroff)\b/, reason: "system administration commands are not allowed" },
  { re: /\bdd\s+[^|;]*\bof=\/dev\//, reason: "writing to devices is not allowed" },
  { re: /:\(\)\s*\{.*\};\s*:/, reason: "fork bombs are not allowed" },
  { re: /\b(curl|wget)\b[^|;]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/, reason: "piping downloads into a shell is not allowed" },
  { re: /\b(docker|podman|kubectl|nsenter|chroot)\b/, reason: "container and cluster tools are not allowed inside the sandbox" },
  { re: /\bgit\s+(push|remote|config\s+--global)\b/, reason: "pushing and remote changes are done by the user, not the agent" },
  { re: /\b(ssh|scp|sftp|nc|ncat|telnet)\s/, reason: "remote shells and raw network tools are not allowed" },
  // Redirecting output to an absolute path outside the workspace and /tmp.
  { re: />>?\s*\/(?!tmp\/|dev\/null|workspace\/)/, reason: "writing outside the project folder is not allowed" },
  { re: /\b(tee|cp|mv|install|ln|touch|mkdir|chmod)\b[^|;&]*\s\/(?!tmp\/|dev\/null|workspace\/)\S+/, reason: "changing files outside the project folder is not allowed" },
  { re: /\bcd\s+\/(?!workspace|tmp)\S*/, reason: "leaving the project folder is not allowed" },
  { re: /\b(printenv|env)\b[^|;]*\|\s*(curl|wget|nc)\b/, reason: "sending the environment anywhere is not allowed" },
];

const ASK: Rule[] = [
  { re: /\brm\s+(-[a-zA-Z]*\s+)*-[a-zA-Z]*r[a-zA-Z]*\b(?![^;&|]*\b(node_modules|dist|build|coverage|\.cache|\.next|tmp)\b)/, reason: "recursive delete" },
  { re: /\bgit\s+(reset\s+--hard|clean\s+-[a-zA-Z]*f|checkout\s+(--\s+)?\.|restore\s+\.|rebase|branch\s+-D)/, reason: "this discards or rewrites work" },
  { re: /\b(drop\s+(table|database|index|view)|truncate\s+table|delete\s+from\s+\w+\s*(;|$|")|drop\s+schema)\b/i, reason: "destructive database statement" },
  { re: /\b(curl|wget)\b/, reason: "network request to a host that may not be on the allowlist" },
  { re: /\b(pip3?|pipx|gem|cargo|go)\s+(install|get)\b/, reason: "installs software outside the npm allowlist" },
  { re: /\bnpm\s+(publish|login|adduser|token|access|owner)\b/, reason: "publishing or account action" },
  { re: /\b(pkill|killall|kill\s+-9)\b/, reason: "kills processes" },
  { re: /\bnpx\s+(?!-y\s)?(?!(tsc|vitest|vite|tsx|prettier|eslint|playwright)\b)\S+/, reason: "runs a package that is not part of the project's tools" },
];

export function classifyCommand(command: string): Decision {
  const flat = command.replace(/\\\n/g, " ");
  for (const r of DENY) if (r.re.test(flat)) return { tier: "deny", reason: r.reason };
  for (const r of ASK) if (r.re.test(flat)) return { tier: "ask", reason: r.reason };
  return { tier: "allow" };
}
