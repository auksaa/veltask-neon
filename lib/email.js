// Sends email through Resend (https://resend.com) when RESEND_API_KEY is set.
// Without it, the message is logged to the Vercel function logs so you can still test the flow.
export async function sendEmail({ to, subject, html }) {
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    const links = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]).join("\n");
    console.log(`[email disabled - set RESEND_API_KEY to send real email]\nTo: ${to}\nSubject: ${subject}\nLink: ${links}`);
    return { sent: false };
  }
  const from = process.env.EMAIL_FROM || "Veltask <onboarding@resend.dev>";
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to, subject, html })
  });
  if (!r.ok) {
    console.error("Resend error", r.status, await r.text());
    return { sent: false };
  }
  return { sent: true };
}

const shell = (body) => `
<div style="font-family:Inter,Arial,sans-serif;max-width:480px;margin:auto;padding:24px;color:#14213D">
  <h2 style="color:#2563EB;margin:0 0 12px">VELTASK</h2>${body}
  <p style="font-size:12px;color:#64748B;margin-top:24px">Plan Together. Work Smarter. Finish on Time.</p>
</div>`;

const button = (href, label) =>
  `<p><a href="${href}" style="display:inline-block;background:#2563EB;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:600">${label}</a></p>`;

export const verifyEmailTemplate = (link) =>
  shell(`<p>Confirm your email address to finish setting up your Veltask account.</p>${button(link, "Verify email")}<p style="font-size:12px">This link expires in 24 hours.</p>`);

export const resetEmailTemplate = (link) =>
  shell(`<p>We received a request to reset your Veltask password.</p>${button(link, "Reset password")}<p style="font-size:12px">This link expires in 1 hour. If you didn't ask for it, ignore this email.</p>`);
