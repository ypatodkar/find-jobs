// Supervise both local servers without another runtime dependency.
const { spawn } = require("node:child_process");
const path = require("node:path");

function start(commands, launch = spawn, signals = process) {
  const children = [];
  let stopping = false;
  function stop(code = 0) {
    if (stopping) return;
    stopping = true;
    process.exitCode = code;
    for (const child of children) if (child.exitCode === null) child.kill();
  }
  for (const signal of ["SIGINT", "SIGTERM"]) signals.once(signal, () => stop());
  for (const args of commands) {
    const child = launch(process.execPath, args, { stdio: "inherit" });
    children.push(child);
    child.once("error", error => { console.error(error.message); stop(1); });
    child.once("exit", code => stop(code || 0));
  }
  return { children, stop };
}

if (require.main === module) {
  const root = path.resolve(__dirname, "..");
  start([[path.join(root, "scripts/dev-server.js")], [path.join(root, "web/node_modules/vite/bin/vite.js"), "--config", path.join(root, "web/vite.config.js"), path.join(root, "web")]]);
}
module.exports = { start };
