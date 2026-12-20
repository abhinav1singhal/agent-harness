/**
 * The server has no login (ADR 0002): it is for one person on their own machine. So it must not be
 * drivable by a web page the person happens to visit. Two checks stop that:
 * - Host must be a loopback name (defeats DNS rebinding).
 * - Origin, when a browser sends one, must be a loopback page (defeats cross-site requests and sockets).
 */
const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/i;

export function hostAllowed(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  const host = hostHeader.replace(/:\d+$/, "");
  return LOOPBACK.test(host);
}

export function originAllowed(origin: string | undefined): boolean {
  if (origin === undefined) return true; // not a browser (curl, a script on this machine)
  try {
    const u = new URL(origin);
    return (u.protocol === "http:" || u.protocol === "https:") && LOOPBACK.test(u.hostname);
  } catch {
    return false;
  }
}
