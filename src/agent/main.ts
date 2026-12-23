import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { rootDir } from '../config.ts';
import { AppError } from '../errors.ts';
import { SettingsStore } from './settings.ts';
import { createHttpServer } from './http.ts';
import { AdminSessions, LoginLimiter, loadAdminKey } from './identity.ts';
import { SessionStore } from './session.ts';
import { loadSystemPrompt } from './system-prompt.ts';
import { Branding } from './branding.ts';

/**
 * Environment variables are bootstrap values only, read at startup: PORT, CODEASE_MCP_DATA (and CODEASE_MCP_HOME, see
 * config.ts). CODEASE_MCP_TENANTS is a first-run seed (used only while settings.json has no tenant). CODEASE_MCP_OPERATOR_KEY (≥16 characters) enables the operator login for the global settings. Everything else lives in
 * settings.json and is managed in /admin; changes apply without a restart.
 */
export function startupConfig(env: NodeJS.ProcessEnv): { port: number; dataDir: string; seedTenants: string[]; operatorKey: string | null } {
  const raw = env.PORT?.trim();
  const port = raw ? Number(raw) : 8787;

  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new AppError(`PORT must be an integer between 1 and 65535: ${raw}`, 400);

  const operatorKey = env.CODEASE_MCP_OPERATOR_KEY?.trim() || null;

  if (operatorKey !== null && operatorKey.length < 16) throw new AppError('CODEASE_MCP_OPERATOR_KEY must be at least 16 characters.', 400);

  return {
    operatorKey,
    port,
    dataDir: env.CODEASE_MCP_DATA?.trim() || rootDir(),
    seedTenants: (env.CODEASE_MCP_TENANTS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  };
}

function run(): void {
  const { port, dataDir, seedTenants, operatorKey } = startupConfig(process.env);
  const settings = new SettingsStore(join(dataDir, 'settings.json'), { tenants: seedTenants });
  if (!operatorKey) process.stderr.write('[agent] CODEASE_MCP_OPERATOR_KEY is not set: the global settings (model key, tenant list, origins, limits) cannot be edited in /admin; tenant administrators can only edit their own tenant\'s write folders.\n');

  const sessions = new SessionStore({ root: settings.read().workRoot, ttlMinutes: () => settings.read().sessionMinutes });
  const server = createHttpServer({
    settings,
    sessions,
    adminSessions: new AdminSessions(loadAdminKey(join(dataDir, 'admin.key'))),
    limiter: new LoginLimiter(),
    ...(operatorKey ? { operatorKey } : {}),
    publicDir: fileURLToPath(new URL('../../public/', import.meta.url)),
    persistentDir: join(dataDir, 'records'),
    branding: new Branding(join(dataDir, 'branding'), {
      'logo-light': fileURLToPath(new URL('../../public/img/codease-editor-logo.png', import.meta.url)),
      'logo-dark': fileURLToPath(new URL('../../public/img/codease-editor-logo-dark.png', import.meta.url)),
    }),
    systemPrompt: (locale, culture) => loadSystemPrompt(settings.read().platformKnowledgePath, locale, culture, undefined, join(dataDir, 'records', 'anonim.json')),
  });
  const cleanupTimer = setInterval(() => sessions.cleanup(), 60_000);

  cleanupTimer.unref();

  const shutdown = (): void => {
    clearInterval(cleanupTimer);
    server.close();
    sessions.deleteAll();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  server.listen(port, () => process.stderr.write(`codease-mcp web assistant listening on http://localhost:${port}/  (admin: /admin/)\n`));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    run();
  } catch (e) {
    process.stderr.write(`codease-mcp web assistant failed to start: ${(e as Error)?.message ?? e}\n`);
    process.exitCode = 1;
  }
}
