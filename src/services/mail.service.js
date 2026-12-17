import nodemailer from 'nodemailer';
import { createError } from '../utils/appError.js';

export function isSmtpConfigured() {
  if (process.env.SMTP_URL) return true;
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

let transporter = null;

function getTransporter() {
  if (transporter) return transporter;
  if (process.env.SMTP_URL) {
    transporter = nodemailer.createTransport(process.env.SMTP_URL);
    return transporter;
  }
  const port = Number(process.env.SMTP_PORT || 587);
  const secure = process.env.SMTP_SECURE === 'true' || port === 465;
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });
  return transporter;
}

export const mailService = {
  isConfigured: isSmtpConfigured,

  sendPasswordResetEmail: async ({ to, name, resetLink }) => {
    if (!isSmtpConfigured()) {
      console.info(`[mail] SMTP not configured. Password reset link for ${to}: ${resetLink}`);
      return { sent: false, mode: 'console' };
    }

    const from = process.env.SMTP_FROM || process.env.SMTP_USER;
    const subject = 'Reset your Trade Journal password';
    const greeting = name ? `Hi ${name},` : 'Hi,';
    const text =
      `${greeting}\n\n` +
      `We received a request to reset your Trade Journal password.\n` +
      `Open this link within 15 minutes to choose a new password:\n${resetLink}\n\n` +
      `If you did not request this, you can safely ignore this email.`;
    const html = `
      <div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:16px;color:#111827;">
        <h2 style="margin:0 0 12px;">Reset your Trade Journal password</h2>
        <p>${greeting}</p>
        <p>We received a request to reset your password. This link expires in <strong>15 minutes</strong>.</p>
        <p style="margin:20px 0;">
          <a href="${resetLink}" style="background:#2f5d9e;color:#fff;text-decoration:none;padding:10px 18px;border-radius:6px;display:inline-block;font-weight:600;">
            Reset Password
          </a>
        </p>
        <p style="font-size:13px;color:#4b5563;word-break:break-all;">Or copy this link: ${resetLink}</p>
        <p style="font-size:12px;color:#6b7280;margin-top:20px;">If you did not request a password reset, you can ignore this email.</p>
      </div>
    `;

    try {
      await getTransporter().sendMail({ from, to, subject, text, html });
      return { sent: true, mode: 'smtp' };
    } catch (err) {
      throw createError(`Failed to send reset email: ${err.message}`, 502);
    }
  },
};
