// Fails early with a plain message instead of a stack trace on an old Node.
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`\nThis project needs Node 22.13 or newer (it uses the built-in SQLite). You have ${process.versions.node}.\nInstall the current LTS from https://nodejs.org, open a new terminal, and try again.\n`);
  process.exit(1);
}
