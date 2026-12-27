// Shared by signup.mjs and setup.mjs. The underscore stops Vercel from turning this file into a page of its own.
// Needs these in Vercel > Settings > Environment Variables:
//   BUTTA_SUPABASE_URL, BUTTA_SUPABASE_SECRET_KEY, RESEND_API_KEY
//   SETUP_LINK_SECRET (signs the private setup links; changing it stops every link already sent from working)
// Optional: SIGNUP_FROM, SIGNUP_ALERT_TO
import { createHmac, timingSafeEqual } from 'node:crypto';

const FROM = process.env.SIGNUP_FROM || 'Arrilan Digital Studio <signups@arrilan.com>';
export const ALERT_TO = process.env.SIGNUP_ALERT_TO || 'arrilan.solutions@gmail.com';

export const COUNTRIES = {
  BB: 'Barbados', TT: 'Trinidad & Tobago', JM: 'Jamaica', GD: 'Grenada', LC: 'Saint Lucia',
  VC: 'Saint Vincent', AG: 'Antigua & Barbuda', DM: 'Dominica', KN: 'Saint Kitts & Nevis', other: 'Other',
};
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const line = (v, max = 200) =>
  typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '';
export const block = (v, max = 2000) =>
  typeof v === 'string' ? v.replace(/\u0000/g, '').trim().slice(0, max) : '';
export const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function validDate(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v) ? v : null;
}

// Supabase. path starts after the project address, e.g. "rest/v1/butta_signups?id=eq.1"
export async function supabase(path, options = {}) {
  const key = process.env.BUTTA_SUPABASE_SECRET_KEY;
  const headers = { apikey: key, 'Content-Type': 'application/json', ...options.headers };
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`; // older service_role keys
  const r = await fetch(`${supabaseUrl()}/${path}`, { ...options, headers, signal: AbortSignal.timeout(8000) });
  const text = await r.text();
  if (!r.ok) throw new Error(`Supabase ${r.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}
export const supabaseUrl = () => process.env.BUTTA_SUPABASE_URL.replace(/\/+$/, '');

export async function sendEmail(idempotencyKey, message) {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify({ from: FROM, ...message }),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error(`Resend ${r.status}: ${(await r.text()).slice(0, 300)}`);
}
export const wrap = (inner) =>
  `<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#000;max-width:600px">${inner}</div>`;
export const emailTable = (rows) => `<table style="border-collapse:collapse">${rows
  .map(([k, v]) => `<tr><td style="padding:6px 16px 6px 0;vertical-align:top;font-weight:bold">${esc(k)}</td><td style="padding:6px 0;white-space:pre-wrap">${esc(v)}</td></tr>`)
  .join('')}</table>`;

// Private setup links: "<signup id>.<signature>". The part after # never reaches server logs or analytics.
const sign = (id) => createHmac('sha256', process.env.SETUP_LINK_SECRET).update(`butta-setup:${id}`).digest('base64url');
export function setupPath(id) {
  return process.env.SETUP_LINK_SECRET ? `/butta/setup#${id}.${sign(id)}` : null;
}
export function readSetupToken(token) {
  if (!process.env.SETUP_LINK_SECRET || typeof token !== 'string') return null;
  const [id, signature, extra] = token.split('.');
  if (extra !== undefined || !signature || !UUID.test(id) || id !== id.toLowerCase()) return null;
  const given = Buffer.from(signature);
  const real = Buffer.from(sign(id));
  return given.length === real.length && timingSafeEqual(given, real) ? id : null;
}
// Emails sent from a Vercel preview link back to that preview, not to the live site.
export function siteUrl() {
  const preview = process.env.VERCEL_ENV === 'preview' && (process.env.VERCEL_BRANCH_URL || process.env.VERCEL_URL);
  return preview ? `https://${preview}` : 'https://arrilan.com';
}
