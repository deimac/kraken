import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, inArray, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/client';
import { partners, passwordResets, sessions, users } from '../db/schema';
import { parse } from '../http/validation';
import { layout, type Mailer, type MailMessage } from '../mail/mailer';
import { hashPassword } from './password';

export const RESET_TTL_MS = 60 * 60 * 1000;
/** A new link for the same account is not sent more often than this (stops flooding someone's inbox). */
export const RESET_RESEND_MS = 2 * 60 * 1000;

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

const ForgotBody = z.object({ email: z.string().trim().toLowerCase().min(3).max(254) }).strict();
const ResetBody = z.object({ token: z.string().min(20).max(200), password: z.string().min(8).max(200) }).strict();

// Per client IP: slows enumeration and abuse without locking anyone else out.
const RATE_LIMIT = { max: 10, timeWindow: '15 minutes', keyGenerator: (req: { ip: string }) => req.ip };

export interface PasswordResetDeps {
  db: Db;
  /** null: no outgoing e-mail configured; the routes answer 503 mail_unavailable. */
  mailer: Mailer | null;
  /** Public address the link in the message points to. */
  publicUrl: string | null;
}

export function resetMessage(to: string, link: string): MailMessage {
  const paragraphs = [
    'Olá,',
    `Recebemos um pedido para redefinir a senha da sua conta Kraken Ads (${to}).`,
    'Para criar uma nova senha, use o botão abaixo. O link vale por 1 hora e só pode ser usado uma vez.',
  ];
  const footer = 'Se você não pediu isso, ignore este e-mail: sua senha continua a mesma.';
  return {
    to,
    subject: 'Redefinir sua senha — Kraken Ads',
    text: `${paragraphs.join('\n\n')}\n\n${link}\n\n${footer}\n`,
    html: layout({ paragraphs, button: { label: 'Criar nova senha', url: link }, footer }),
  };
}

export function passwordChangedMessage(to: string, publicUrl: string): MailMessage {
  const paragraphs = [
    'Olá,',
    `A senha da sua conta Kraken Ads (${to}) acabou de ser alterada, e os acessos abertos foram encerrados.`,
    'Se foi você, está tudo certo. Se não foi, peça uma nova senha agora pela tela de entrada e avise o suporte.',
  ];
  const link = `${publicUrl}/entrar`;
  return {
    to,
    subject: 'Sua senha foi alterada — Kraken Ads',
    text: `${paragraphs.join('\n\n')}\n\n${link}\n`,
    html: layout({ paragraphs, button: { label: 'Ir para a entrada', url: link } }),
  };
}

export async function passwordResetRoutes(app: FastifyInstance, { db, mailer, publicUrl }: PasswordResetDeps) {
  // Sent after the response so that a known and an unknown e-mail take the same time to answer.
  const sendLater = (message: MailMessage, what: string) => {
    void mailer!.send(message).catch((err) => app.log.error({ err, what }, 'e-mail not sent'));
  };

  app.post('/api/auth/password/forgot', { config: { rateLimit: RATE_LIMIT } }, async (req, reply) => {
    const body = parse(ForgotBody, req.body, reply);
    if (!body) return reply;
    if (!mailer || !publicUrl) return reply.code(503).send({ error: 'mail_unavailable' });
    // TV accounts have no mailbox; users of an inactive partner cannot sign in anyway.
    const [user] = await db
      .select({ id: users.id, email: users.email })
      .from(users)
      .leftJoin(partners, eq(partners.id, users.partnerId))
      .where(
        and(
          eq(users.email, body.email),
          inArray(users.role, ['admin', 'partner_user', 'advertiser']),
          or(eq(users.role, 'admin'), eq(partners.status, 'active')),
        ),
      )
      .limit(1);
    // Same answer whether or not the account exists.
    if (!user) return reply.code(204).send();
    const [recent] = await db
      .select({ id: passwordResets.id })
      .from(passwordResets)
      .where(and(eq(passwordResets.userId, user.id), gt(passwordResets.createdAt, new Date(Date.now() - RESET_RESEND_MS))))
      .limit(1);
    if (recent) return reply.code(204).send();
    const token = randomBytes(32).toString('base64url');
    await db.transaction(async (tx) => {
      // Only the latest link works.
      await tx.delete(passwordResets).where(eq(passwordResets.userId, user.id));
      await tx.insert(passwordResets).values({ id: hashToken(token), userId: user.id, expiresAt: new Date(Date.now() + RESET_TTL_MS) });
    });
    // The token goes in the fragment: browsers never send it to the server or in the Referer header.
    sendLater(resetMessage(user.email, `${publicUrl}/redefinir-senha#${token}`), 'password_reset');
    return reply.code(204).send();
  });

  app.post('/api/auth/password/reset', { config: { rateLimit: RATE_LIMIT } }, async (req, reply) => {
    const body = parse(ResetBody, req.body, reply);
    if (!body) return reply;
    const passwordHash = await hashPassword(body.password);
    const user = await db.transaction(async (tx) => {
      // Deleting the row claims the token: a second use (or a concurrent one) finds nothing.
      const [claimed] = await tx
        .delete(passwordResets)
        .where(and(eq(passwordResets.id, hashToken(body.token)), gt(passwordResets.expiresAt, new Date())))
        .returning({ userId: passwordResets.userId });
      if (!claimed) return null;
      const [u] = await tx
        .update(users)
        .set({ passwordHash, updatedAt: new Date() })
        .where(eq(users.id, claimed.userId))
        .returning({ id: users.id, email: users.email });
      if (!u) return null;
      await tx.delete(passwordResets).where(eq(passwordResets.userId, u.id));
      // Whoever had the old password is signed out everywhere.
      await tx.delete(sessions).where(eq(sessions.userId, u.id));
      return u;
    });
    if (!user) return reply.code(400).send({ error: 'invalid_token' });
    if (mailer && publicUrl) sendLater(passwordChangedMessage(user.email, publicUrl), 'password_changed');
    return reply.code(204).send();
  });
}
