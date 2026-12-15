import nodemailer from "nodemailer";
import type { Settings } from "../config.js";
import { getSettings } from "../config.js";
import { getLogger } from "../observability.js";

const logger = getLogger("email");

export class EmailService {
  private readonly settings: Settings;

  constructor(settings?: Settings) {
    this.settings = settings ?? getSettings();
  }

  async sendOtpEmail(toEmail: string, otpCode: string): Promise<boolean> {
    const s = this.settings;

    if (!s.smtpUser || !s.smtpPassword) {
      console.log(
        `\n${"=".repeat(60)}\n` +
          ` [DEV MODE] SMTP NOT CONFIGURED IN .env\n` +
          ` Recipient: ${toEmail}\n` +
          ` Verification OTP Code: ${otpCode}\n` +
          ` To receive real emails via Gmail, configure SMTP_USER & SMTP_PASSWORD in backend/.env\n` +
          `${"=".repeat(60)}\n`,
      );
      logger.warn({ toEmail, otpCode }, "[DEV MODE] Verification OTP");
      return true;
    }

    const fromEmail = s.smtpFromEmail || s.smtpUser;
    const fromHeader = `${s.smtpFromName} <${fromEmail}>`;

    const plainText =
      `Hello,\n\n` +
      `Your verification code to complete Admin registration is: ${otpCode}\n\n` +
      `This code will expire in 10 minutes.\n` +
      `If you did not request this, please ignore this email.\n`;

    const htmlContent = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="margin: 0; padding: 20px; background-color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
  <div style="max-width: 480px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 32px; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);">
    <div style="margin-bottom: 24px;">
      <span style="font-size: 13px; font-weight: 700; color: #3b82f6; text-transform: uppercase; letter-spacing: 0.1em;">RAG ASSISTANT</span>

      <h1 style="font-size: 22px; font-weight: 700; color: #0f172a; margin: 8px 0 0 0;">Admin Account Verification</h1>
    </div>
    <p style="color: #475569; font-size: 15px; line-height: 1.5; margin: 0 0 24px 0;">
      Use the verification code below to complete your administrator account registration. This code is valid for <strong>10 minutes</strong>.
    </p>
    <div style="background-color: #f1f5f9; border-radius: 8px; padding: 18px; text-align: center; margin-bottom: 24px;">
      <span style="font-family: monospace; font-size: 34px; font-weight: 700; letter-spacing: 8px; color: #1e293b;">${otpCode}</span>
    </div>
    <p style="color: #94a3b8; font-size: 13px; line-height: 1.4; margin: 0;">
      If you did not attempt to register an admin account with ACME, you can safely ignore this email.
    </p>
  </div>
</body>
</html>`;

    try {
      const transporter = nodemailer.createTransport({
        host: s.smtpHost,
        port: s.smtpPort,
        secure: s.smtpPort === 465,
        auth: {
          user: s.smtpUser,
          pass: s.smtpPassword,
        },
        connectionTimeout: 15000,
        greetingTimeout: 15000,
      });

      await transporter.sendMail({
        from: fromHeader,
        to: toEmail,
        subject: `Your Admin Verification Code: ${otpCode}`,
        text: plainText,
        html: htmlContent,
      });
      logger.info({ toEmail }, "Verification OTP email sent successfully");
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error({ toEmail, err: msg }, "Failed to send OTP email");
      throw new Error(`Failed to send email: ${msg}`);
    }
  }
}
