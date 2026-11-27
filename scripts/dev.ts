// Runs both the local API proxy (:5174) and Vite frontend (:5173) concurrently
const api = Bun.spawn(['bun', 'run', 'server/index.ts'], {
  stdout: 'inherit',
  stderr: 'inherit',
  env: process.env,
});

const web = Bun.spawn(['bunx', '--bun', 'vite', '--port', '5173', '--host', '127.0.0.1'], {
  stdout: 'inherit',
  stderr: 'inherit',
  env: process.env,
});

const shutdown = () => {
  api.kill();
  web.kill();
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await Promise.race([api.exited, web.exited]);
shutdown();
