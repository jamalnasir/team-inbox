// Outgoing email (password reset and team invites) over SMTP.
// Without SMTP_URL nothing is sent: outside production the message is printed to the
// server log so the links can still be used; in production the feature is off.
import nodemailer from 'nodemailer';

let transport;

/** 'smtp' when a mail server is configured, 'console' in development without one, otherwise 'off'. */
export const mailMode = () => (process.env.SMTP_URL ? 'smtp' : process.env.NODE_ENV === 'production' ? 'off' : 'console');

const appName = () => process.env.APP_NAME || 'Team Inbox';
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Send one email. Returns true when it was handed to the mail server. Throws if the server refuses it. */
export async function sendMail({ to, subject, text, html }) {
  const mode = mailMode();
  if (mode === 'off') return false;
  if (mode === 'console') {
    console.log(`\n[email] not sent (SMTP_URL is not set)\n  To: ${to}\n  Subject: ${subject}\n\n${text.replace(/^/gm, '  ')}\n`);
    return false;
  }
  transport ||= nodemailer.createTransport(process.env.SMTP_URL);
  await transport.sendMail({ from: process.env.MAIL_FROM || `${appName()} <no-reply@localhost>`, to, subject, text, html });
  return true;
}

/** A short message with one button, as plain text and simple HTML. */
function actionMail({ to, subject, intro, button, url, outro }) {
  const text = `${intro}\n\n${button}: ${url}\n\n${outro}\n\n${appName()}`;
  const html = `<div style="font-family:system-ui,Segoe UI,Arial,sans-serif;font-size:15px;line-height:1.5;color:#1c2431;max-width:480px">
<p>${esc(intro)}</p>
<p><a href="${esc(url)}" style="display:inline-block;background:#0f766e;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">${esc(button)}</a></p>
<p style="color:#667085;font-size:13px">${esc(outro)}</p>
<p style="color:#667085;font-size:13px">If the button doesn't work, copy this link into your browser:<br>${esc(url)}</p>
<p style="color:#667085;font-size:13px">${esc(appName())}</p>
</div>`;
  return sendMail({ to, subject, text, html });
}

export const sendPasswordReset = ({ to, name, url }) =>
  actionMail({
    to,
    subject: `Reset your ${appName()} password`,
    intro: `Hi ${name}, someone asked to reset the password for your ${appName()} account.`,
    button: 'Choose a new password',
    url,
    outro: 'The link works once and expires in 1 hour. If you did not ask for this, you can ignore this email; your password stays the same.',
  });

export const sendInvite = ({ to, name, inviter, workspace, url }) =>
  actionMail({
    to,
    subject: `${inviter} invited you to ${workspace} on ${appName()}`,
    intro: `Hi ${name}, ${inviter} added you to the ${workspace} team on ${appName()}, the shared WhatsApp inbox.`,
    button: 'Accept the invite',
    url,
    outro: 'Choose a password to finish setting up your account. The link works once and expires in 7 days.',
  });
