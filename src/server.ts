#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { buildServer } from './tools.ts';

// stdout belongs to the MCP protocol only; logs go to stderr.
buildServer()
  .connect(new StdioServerTransport())
  .catch((e: unknown) => {
    process.stderr.write(`codease-mcp could not start: ${(e as Error)?.message ?? e}\n`);
    process.exitCode = 1;
  });
