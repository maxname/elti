import { createTransport } from 'nodemailer';
import { ApiError, type Env } from './common';

type Message = { to: string; subject: string; text: string };
const timeout = 8000;

async function smtp(env: Env, message: Message, signal: AbortSignal) {
  const { SMTP_HOST: host, SMTP_USERNAME: user, SMTP_PASSWORD: pass } = env;
  const port = Number(env.SMTP_PORT ?? '465');
  if (!host || !user || !pass || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ApiError(503, 'mail_unavailable');
  }
  // Nodemailer's TLS connection uses the Workers runtime's outbound TCP sockets.
  const connection = createTransport({
    host, port, secure: true, auth: { user, pass },
    connectionTimeout: timeout, greetingTimeout: timeout, socketTimeout: timeout,
    disableFileAccess: true, disableUrlAccess: true,
  });
  const mail = { ...message, from: env.MAIL_FROM, signal };
  await connection.sendMail(mail);
}

export async function sendMail(env: Env, message: Message) {
  const provider = env.MAIL_PROVIDER ?? 'resend';
  if (!env.MAIL_FROM) throw new ApiError(503, 'mail_unavailable');
  const signal = AbortSignal.timeout(timeout);
  try {
    if (provider === 'smtp') return await smtp(env, message, signal);
    if (provider !== 'resend' || !env.RESEND_API_KEY) throw new ApiError(503, 'mail_unavailable');
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...message, from: env.MAIL_FROM, to: [message.to] }),
      signal,
    });
    if (!response.ok) throw new ApiError(503, 'mail_unavailable');
  } catch {
    // The transport can report recipient addresses and authentication details.
    throw new ApiError(503, 'mail_unavailable');
  }
}
