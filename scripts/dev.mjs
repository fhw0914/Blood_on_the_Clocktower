import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

const children = [];
let closing = false;
function stop(status) {
  if (closing) return;
  closing = true;
  for (const child of children) child.kill('SIGTERM');
  process.exitCode = status;
}
function launch(script, args) {
  const child = spawn(process.execPath, [resolve(script), ...args], {stdio:'inherit'});
  children.push(child);
  child.on('error', error => { console.error(error.message); stop(1); });
  child.on('exit', code => stop(code || 0));
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
launch('node_modules/wrangler/bin/wrangler.js', ['dev','--env','local','--config','apps/server/wrangler.toml','--ip','127.0.0.1','--port','8787','--inspector-port','0']);
launch('node_modules/vite/bin/vite.js', ['--config','vite.config.ts', ...process.argv.slice(2)]);
