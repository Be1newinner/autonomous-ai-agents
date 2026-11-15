import { paths } from '@crew/shared';
import { createHub } from './app.ts';
import { loadConfig, writeHubInfo, VERSION } from './config.ts';

const cfg = loadConfig();
const hub = createHub(cfg, paths.db());

hub.server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[hub] Port ${cfg.port} is already in use. Is another Crew Hub running? (set CREW_HUB_PORT to change it)`);
  } else console.error('[hub]', err);
  process.exit(1);
});

hub.server.listen(cfg.port, cfg.host, () => {
  const url = `http://${cfg.host}:${cfg.port}`;
  writeHubInfo(url);
  console.log(`[hub] Crew Hub ${VERSION} listening on ${url}`);
  console.log(`[hub] State: ${paths.home()}`);
});

let closing = false;
async function shutdown(sig: string) {
  if (closing) return;
  closing = true;
  console.log(`[hub] ${sig}: stopping agents…`);
  const force = setTimeout(() => process.exit(1), 10_000);
  await hub.close().catch((e) => console.error(e));
  clearTimeout(force);
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
