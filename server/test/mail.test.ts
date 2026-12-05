import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, getCACertificates, setDefaultCACertificates, type TLSSocket } from 'node:tls';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { Env } from '../src/common';
import { sendMail } from '../src/mail';

const auth = Buffer.from('\u0000mailer\u0000fixture-password').toString('base64');
const message = { to: 'recipient@example.test', subject: 'Sign in to Elti', text: 'Code: 01234567' };
const sockets = new Set<TLSSocket>();
const messages: string[] = [];
const envelopes: string[] = [];
const ca = getCACertificates('default');
let server: ReturnType<typeof createServer>;
let cert: string;
let config: Env;

beforeAll(async () => {
  const temp = mkdtempSync(join(tmpdir(), 'elti-smtp-'));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
      '-keyout', join(temp, 'key.pem'), '-out', join(temp, 'cert.pem')], { stdio: 'ignore' });
    cert = readFileSync(join(temp, 'cert.pem'), 'utf8');
    server = createServer({ cert, key: readFileSync(join(temp, 'key.pem')) }, (socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
      socket.write('220 fixture ESMTP\r\n');
      let pending = '';
      let data: string[] | null = null;
      socket.setEncoding('utf8');
      socket.on('data', (chunk) => {
        pending += chunk;
        let end: number;
        while ((end = pending.indexOf('\r\n')) >= 0) {
          const line = pending.slice(0, end);
          pending = pending.slice(end + 2);
          if (data) {
            if (line === '.') {
              messages.push(data.join('\r\n'));
              data = null;
              socket.write('250 Queued\r\n');
            } else {
              data.push(line);
            }
          } else if (line.startsWith('EHLO ')) socket.write('250-fixture\r\n250 AUTH PLAIN\r\n');
          else if (line === 'AUTH PLAIN ' + auth) socket.write('235 Authorized\r\n');
          else if (line.startsWith('AUTH ')) socket.write('535 Invalid credentials\r\n');
          else if (line.startsWith('MAIL FROM:') || line.startsWith('RCPT TO:')) {
            envelopes.push(line);
            socket.write('250 OK\r\n');
          } else if (line === 'DATA') {
            data = [];
            socket.write('354 Send message\r\n');
          } else if (line === 'QUIT') socket.end('221 bye\r\n');
          else socket.write('500 Unexpected command\r\n');
        }
      });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture address');
    config = {
      MAIL_PROVIDER: 'smtp', MAIL_FROM: 'noreply@maxname.io',
      SMTP_HOST: '127.0.0.1', SMTP_PORT: String(address.port),
      SMTP_USERNAME: 'mailer', SMTP_PASSWORD: 'fixture-password',
    } as Env;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

afterAll(async () => {
  setDefaultCACertificates(ca);
  for (const socket of sockets) socket.destroy();
  if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
});

it('authenticates over implicit TLS and verifies the submission server certificate', async () => {
  await expect(sendMail(config, message)).rejects.toMatchObject({ status: 503, code: 'mail_unavailable' });
  expect(messages).toHaveLength(0);

  setDefaultCACertificates([...ca, cert]);
  await sendMail(config, message);
  expect(envelopes).toEqual(['MAIL FROM:<noreply@maxname.io>', 'RCPT TO:<recipient@example.test>']);
  expect(messages).toHaveLength(1);
  expect(messages[0]).toContain('Subject: Sign in to Elti');
  expect(messages[0]).toContain('Code: 01234567');
});

it('reports SMTP failure without falling back to another provider', async () => {
  setDefaultCACertificates([...ca, cert]);
  const fetch = vi.spyOn(globalThis, 'fetch');
  try {
    const env = { ...config, SMTP_PASSWORD: 'incorrect', RESEND_API_KEY: 'fixture' };
    await expect(sendMail(env, message)).rejects.toMatchObject({ status: 503, code: 'mail_unavailable' });
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});
