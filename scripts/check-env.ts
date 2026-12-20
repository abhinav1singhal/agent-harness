/** The harness needs Node with the built-in node:sqlite module (22.13 or newer). */
export function nodeVersionOk(version: string): boolean {
  const [major = 0, minor = 0] = version.replace(/^v/, "").split(".").map(Number);
  return major > 22 || (major === 22 && minor >= 13);
}

if (process.argv[1]?.endsWith("check-env.ts")) {
  if (!nodeVersionOk(process.version)) {
    console.error(`Node ${process.version} is too old. Install Node 22.13 or newer.`);
    process.exit(1);
  }
  console.log(`Node ${process.version} is fine.`);
}
