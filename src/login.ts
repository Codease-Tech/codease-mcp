#!/usr/bin/env node
import { createInterface } from 'node:readline/promises';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { findEnvironment, deleteToken, writeToken } from './config.ts';
import { loginWithPassword } from './codease/auth.ts';
import { AppError } from './errors.ts';

/**
 * One-off password login: a 30-day token is obtained and stored locally. The password is never written anywhere.
 * On failure it is NOT retried (so the account is not locked); the error propagates as is.
 */
export async function loginAndStore(environmentName: string, user: string, password: string, fetchImpl?: typeof fetch): Promise<void> {
  const environment = findEnvironment(environmentName);

  if (!user.trim() || !password) throw new AppError('The user name or password is empty.');

  const result = await loginWithPassword(user.trim(), password, { baseUrl: environment.address, ...(fetchImpl ? { fetchImpl } : {}) });

  writeToken(environment.name, result.token);
}

/** Reads a password from the terminal without echo. */
function askPassword(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    let password = '';

    process.stderr.write(question);
    input.setRawMode(true);
    input.resume();
    input.setEncoding('utf8');

    const finish = (error?: Error): void => {
      input.setRawMode(false);
      input.pause();
      input.removeListener('data', read);
      process.stderr.write('\n');

      if (error) reject(error);
      else resolve(password);
    };

    const read = (chunk: string): void => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return finish();
        if (ch === '\u0003') return finish(new AppError('Cancelled.'));
        if (ch === '\u007f' || ch === '\b') password = password.slice(0, -1);
        else password += ch;
      }
    };

    input.on('data', read);
  });
}

async function main(argv: string[]): Promise<void> {
  const environmentName = argv.find((a) => !a.startsWith('--'));

  if (!environmentName) throw new AppError('Usage: npm run login -- <environment>   |   npm run login -- <environment> --logout');

  const environment = findEnvironment(environmentName);

  if (argv.includes('--logout')) {
    deleteToken(environment.name);
    process.stderr.write(`The stored session for "${environment.name}" was deleted.\n`);
    return;
  }

  if (!process.stdin.isTTY) throw new AppError('This command must be run in a terminal (the password is asked on screen).');

  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const hint = environment.user ? ` [${environment.user}]` : '';
  const typed = (await rl.question(`${environment.name} (${environment.address}) user name${hint}: `)).trim();

  rl.close();

  const user = typed || environment.user || '';
  const password = await askPassword('Password: ');

  await loginAndStore(environment.name, user, password);
  process.stderr.write(`Login successful. The session for "${environment.name}" is valid for 30 days.\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    process.stderr.write(`Error: ${e instanceof AppError ? e.message : 'Login failed.'}\n`);
    process.exitCode = 1;
  });
}
