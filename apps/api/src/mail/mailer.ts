import nodemailer from 'nodemailer';
import type { FastifyBaseLogger } from 'fastify';
import type { MailConfig } from '../config';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Sends one e-mail; rejects when the server refuses it. */
export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

export function createMailer(config: MailConfig, log: FastifyBaseLogger): Mailer {
  if (config.transport === 'log') {
    return {
      async send(m) {
        log.info({ to: m.to, subject: m.subject, text: m.text }, 'e-mail (MAIL_LOG, not sent)');
      },
    };
  }
  const transport = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    requireTLS: !config.secure, // never send credentials or links over a plain connection
    auth: config.user ? { user: config.user, pass: config.password } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
  return {
    async send(m) {
      await transport.sendMail({ from: config.from, to: m.to, subject: m.subject, text: m.text, html: m.html });
    },
  };
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ESCAPES[c]!);

/** A plain, client-safe HTML layout: paragraphs plus an optional button. */
export function layout(opts: { paragraphs: string[]; button?: { label: string; url: string }; footer?: string }): string {
  const p = (t: string) => `<p style="margin:0 0 16px;font-size:15px;line-height:1.5;color:#1f2933">${escapeHtml(t)}</p>`;
  const button = opts.button
    ? `<p style="margin:24px 0"><a href="${escapeHtml(opts.button.url)}" style="display:inline-block;padding:12px 20px;background:#0b5cad;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600">${escapeHtml(opts.button.label)}</a></p>`
    : '';
  const footer = opts.footer ? `<p style="margin:24px 0 0;font-size:12px;color:#6b7785">${escapeHtml(opts.footer)}</p>` : '';
  return `<!doctype html><html lang="pt-BR"><body style="margin:0;padding:24px;background:#f4f6f8;font-family:Arial,Helvetica,sans-serif">
<div style="max-width:520px;margin:0 auto;padding:32px;background:#ffffff;border-radius:8px">
<p style="margin:0 0 24px;font-weight:700;letter-spacing:.08em;color:#0b5cad">KRAKEN ADS</p>
${opts.paragraphs.map(p).join('\n')}${button}${footer}
</div></body></html>`;
}
