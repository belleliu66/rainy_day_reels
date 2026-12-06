// Cloudflare Pages Function: POST /api/contact
// Receives the quote form from contact.html, checks it (honeypot + Turnstile),
// emails it to Michael via Resend, and sends the client a short confirmation.
//
// Settings (Cloudflare Pages → Settings → Variables and secrets), for both Production and Preview:
//   RESEND_API_KEY        secret  — Resend API key
//   TURNSTILE_SECRET_KEY  secret  — Turnstile widget secret key
//   CONTACT_TO            text    — optional, inbox for requests (default below)
//   CONTACT_FROM          text    — optional, sender on the verified domain (default below)

const DEFAULT_TO = 'mcbjjm@gmail.com';
const DEFAULT_FROM = 'Rainy Day Reels <quotes@rainy-day-reels.com>';

// Form fields in the order they appear in the email.
const FIELDS = [
  ['name', 'Name', 200],
  ['email', 'Email', 200],
  ['phone', 'Phone', 50],
  ['request_type', 'Request type', 100],
  ['date', 'Date or deadline', 50],
  ['date_flexible', 'Date is flexible', 10],
  ['estimated_hours', 'Estimated hours', 20],
  ['location', 'Location', 200],
  ['budget', 'Budget range', 50],
  ['details', 'Project details', 5000],
];
const REQUIRED = ['name', 'email', 'request_type', 'details'];

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const escapeHtml = (s) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const oneLine = (s) => s.replace(/[\r\n]+/g, ' ').trim();

async function sendEmail(apiKey, message) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(message),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${await res.text()}`);
}

export async function onRequestPost({ request, env }) {
  const fallback = `Sorry, your request couldn’t be sent. Please email ${env.CONTACT_TO || DEFAULT_TO} instead.`;

  let form;
  try {
    form = await request.formData();
  } catch {
    return json({ ok: false, error: 'Invalid form submission.' }, 400);
  }

  // Honeypot: real people never see this field. Pretend success so bots move on.
  if ((form.get('website') || '').toString().trim()) return json({ ok: true });

  // Turnstile spam check.
  const token = (form.get('cf-turnstile-response') || '').toString();
  const verify = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: new URLSearchParams({
      secret: env.TURNSTILE_SECRET_KEY || '',
      response: token,
      remoteip: request.headers.get('CF-Connecting-IP') || '',
    }),
  }).then((r) => r.json()).catch(() => ({ success: false }));
  if (!verify.success) {
    return json({ ok: false, error: 'The spam check failed. Please reload the page and try again.' }, 400);
  }

  // Collect and check fields.
  const values = {};
  for (const [key, , max] of FIELDS) {
    values[key] = (form.get(key) || '').toString().trim().slice(0, max);
  }
  if (values.date_flexible) values.date_flexible = 'Yes';
  for (const key of REQUIRED) {
    if (!values[key]) return json({ ok: false, error: 'Please fill in all required fields.' }, 400);
  }
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(values.email)) {
    return json({ ok: false, error: 'Please enter a valid email address.' }, 400);
  }

  const to = env.CONTACT_TO || DEFAULT_TO;
  const from = env.CONTACT_FROM || DEFAULT_FROM;
  const filled = FIELDS.filter(([key]) => values[key]);

  // Email to Michael — Reply goes straight to the client.
  const rows = filled
    .map(([key, label]) => {
      const value = escapeHtml(values[key]).replace(/\n/g, '<br>');
      return `<tr><td style="padding:6px 16px 6px 0;vertical-align:top;color:#777;white-space:nowrap;">${label}</td>` +
        `<td style="padding:6px 0;vertical-align:top;">${value}</td></tr>`;
    })
    .join('');
  const html =
    `<div style="font-family:Helvetica,Arial,sans-serif;font-size:15px;color:#1f1b17;">` +
    `<h2 style="margin:0 0 12px;font-weight:normal;">New quote request</h2>` +
    `<table style="border-collapse:collapse;">${rows}</table>` +
    `<p style="margin-top:20px;color:#777;font-size:13px;">Sent from the contact form on rainy-day-reels.com. Reply to this email to answer ${escapeHtml(oneLine(values.name))}.</p>` +
    `</div>`;
  const text = filled.map(([key, label]) => `${label}: ${values[key]}`).join('\n');

  try {
    await sendEmail(env.RESEND_API_KEY, {
      from,
      to: [to],
      reply_to: values.email,
      subject: oneLine(`Quote request: ${values.request_type} — ${values.name}`).slice(0, 150),
      html,
      text,
    });
  } catch (err) {
    console.error('Owner email failed:', err.message);
    return json({ ok: false, error: fallback }, 502);
  }

  // Confirmation to the client. Kept fixed (it doesn't repeat anything typed into the form),
  // so the form can't be used to send someone else arbitrary text.
  try {
    await sendEmail(env.RESEND_API_KEY, {
      from,
      to: [values.email],
      reply_to: to,
      subject: 'Thanks for your request — Rainy Day Reels',
      html:
        `<div style="font-family:Helvetica,Arial,sans-serif;font-size:15px;color:#1f1b17;line-height:1.5;">` +
        `<p>Hi,</p>` +
        `<p>Thanks for getting in touch with Rainy Day Reels. Your quote request has been received, and Michael will get back to you soon.</p>` +
        `<p>If you have anything to add, just reply to this email.</p>` +
        `<p>— Michael Cahn<br>Rainy Day Reels</p>` +
        `</div>`,
      text:
        'Hi,\n\nThanks for getting in touch with Rainy Day Reels. Your quote request has been received, ' +
        'and Michael will get back to you soon.\n\nIf you have anything to add, just reply to this email.\n\n' +
        '— Michael Cahn\nRainy Day Reels',
    });
  } catch (err) {
    // Michael already has the request, so still report success to the visitor.
    console.error('Confirmation email failed:', err.message);
  }

  return json({ ok: true });
}
