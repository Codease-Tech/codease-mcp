import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { sunucuKur } from './araclar.ts';

// stdout yalnızca MCP protokolüne aittir; günlük stderr'e yazılır.
sunucuKur()
  .connect(new StdioServerTransport())
  .catch((e: unknown) => {
    process.stderr.write(`codease-mcp başlatılamadı: ${(e as Error)?.message ?? e}\n`);
    process.exitCode = 1;
  });
