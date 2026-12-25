// SPDX-License-Identifier: AGPL-3.0-only
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

function promptHidden(label: string): Promise<string> {
  const muted = new Writable({ write: (_chunk, _enc, done) => done() });
  const rl = createInterface({ input: process.stdin, output: muted, terminal: true });
  process.stdout.write(label); // after createInterface, which turns terminal echo off
  return new Promise((resolve, reject) => {
    rl.on('SIGINT', () => { rl.close(); reject(new Error('Cancelled')); });
    rl.question('', (answer) => { rl.close(); process.stdout.write('\n'); resolve(answer); });
  });
}

/** Asks for a new password twice without echoing it, or takes it from ADMIN_PASSWORD. */
export async function readNewPassword(): Promise<string> {
  if (process.env.ADMIN_PASSWORD) return process.env.ADMIN_PASSWORD;
  if (!process.stdin.isTTY) throw new Error('No terminal to prompt on; set ADMIN_PASSWORD');
  const password = await promptHidden('Password: ');
  if (password !== await promptHidden('Repeat password: ')) throw new Error('Passwords do not match');
  return password;
}
