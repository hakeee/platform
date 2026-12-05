import nodemailer from "nodemailer";
import type { Transport } from "./server.js";

export interface SmtpConfig {
  host: string;
  port?: number;
  /** TLS from the start; defaults to true on port 465, STARTTLS otherwise. */
  secure?: boolean;
  user?: string;
  password?: string;
}

/** A transport over SMTP (nodemailer). */
export function smtpTransport(config: SmtpConfig): Transport {
  const port = config.port ?? 587;
  const mailer = nodemailer.createTransport({
    host: config.host,
    port,
    secure: config.secure ?? port === 465,
    auth: config.user ? { user: config.user, pass: config.password ?? "" } : undefined,
  });
  return {
    async send(m) {
      await mailer.sendMail({
        from: m.from,
        replyTo: m.replyTo ?? undefined,
        to: m.toName ? { name: m.toName, address: m.to } : m.to,
        subject: m.subject,
        text: m.text,
        attachments: m.attachments.map((a) => ({ filename: a.filename, contentType: a.contentType, content: a.data })),
      });
    },
  };
}

/** SMTP from the usual environment variables (`SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`), or null without a host. */
export function smtpFromEnv(env: NodeJS.ProcessEnv = process.env): Transport | null {
  const host = env.SMTP_HOST?.trim();
  if (!host) return null;
  return smtpTransport({
    host,
    port: Number(env.SMTP_PORT) || undefined,
    secure: env.SMTP_SECURE ? env.SMTP_SECURE === "true" : undefined,
    user: env.SMTP_USER,
    password: env.SMTP_PASSWORD,
  });
}
