// POST /api/signup: saves a Butta signup, then emails Arrilan and the restaurant.
// Needs these in Vercel > Settings > Environment Variables:
//   BUTTA_SUPABASE_URL, BUTTA_SUPABASE_SECRET_KEY, RESEND_API_KEY
// Optional: SIGNUP_FROM, SIGNUP_ALERT_TO
import { createHmac, randomUUID } from 'node:crypto';

const FROM = process.env.SIGNUP_FROM || 'Arrilan Digital Studio <signups@arrilan.com>';
const ALERT_TO = process.env.SIGNUP_ALERT_TO || 'arrilan.solutions@gmail.com';

const MAX_PER_IP_PER_HOUR = 5;
const MAX_CONFIRMATIONS_PER_EMAIL_PER_DAY = 2;

// BB$ prices. Keep in step with the prices in butta.html, index.html and terms.html.
const PLANS = {
  free: { name: 'Free', monthly: 0, yearly: 0 },
  starter: { name: 'Starter', monthly: 59, yearly: 590 },
  professional: { name: 'Professional', monthly: 149, yearly: 1490 },
  premium: { name: 'Premium', monthly: 249, yearly: 2490 },
};
const COUNTRIES = {
  BB: 'Barbados', TT: 'Trinidad & Tobago', JM: 'Jamaica', GD: 'Grenada', LC: 'Saint Lucia',
  VC: 'Saint Vincent', AG: 'Antigua & Barbuda', DM: 'Dominica', KN: 'Saint Kitts & Nevis', other: 'Other',
};
const METHODS = ['whatsapp', 'phone', 'walkin', 'instagram', 'delivery-platform', 'other'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const line = (v, max = 200) =>
  typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '';
const block = (v, max = 2000) =>
  typeof v === 'string' ? v.replace(/\u0000/g, '').trim().slice(0, max) : '';
const yesNo = (v) => (v === 'yes' ? true : v === 'no' ? false : null);
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function validDate(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v || '')) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v) ? v : null;
}

function readSignup(b) {
  const plan = Object.hasOwn(PLANS, b.selectedPlan) ? b.selectedPlan : 'free';
  const billing = plan !== 'free' && b.billing === 'yearly' ? 'yearly' : 'monthly';
  const row = {
    id: UUID.test(b.signupId || '') ? b.signupId.toLowerCase() : randomUUID(),
    business_name: line(b.businessName, 120),
    contact_name: line(b.contactName, 120),
    email: line(b.email, 254).toLowerCase(),
    phone: line(b.phone, 40),
    is_whatsapp: Boolean(b.isWhatsApp),
    address: line(b.address) || null, // the short form on /butta leaves out address, city and country
    city: line(b.city, 100) || null,
    country: Object.hasOwn(COUNTRIES, b.country) ? b.country : null,
    cuisine_type: line(b.cuisineType, 40) || null,
    plan,
    billing,
    price_bbd: PLANS[plan][billing],
    order_volume: line(b.orderVolume, 20) || null,
    additional_notes: block(b.additionalNotes) || null,
    accepts_online_orders: yesNo(b.acceptsOnlineOrders),
    ordering_methods: Array.isArray(b.orderingMethods) ? METHODS.filter((m) => b.orderingMethods.includes(m)) : [],
    has_pos: yesNo(b.hasPos),
    pos_name: b.hasPos === 'yes' ? line(b.posName, 80) || null : null,
    setup_date: validDate(b.setupDate),
    call_time: ['morning', 'afternoon', 'evening'].includes(b.callTime) ? b.callTime : null,
  };

  let error = null;
  if (!row.business_name || !row.contact_name) {
    error = 'Please add your restaurant name and your own name.';
  } else if (!/^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]{2,}$/.test(row.email)) {
    error = 'That email address does not look right. Please check it.';
  } else if (row.phone.replace(/\D/g, '').length < 7) {
    error = 'That phone number looks too short. Please check it.';
  } else if (/:\/\/|www\./i.test(row.business_name + ' ' + row.contact_name)) {
    error = 'Please leave web links out of the business and contact names.';
  } else if (!b.agreeTerms) {
    error = 'Tick the box to agree to the terms before you continue.';
  }
  return { row, error };
}

async function db(query, options = {}) {
  const key = process.env.BUTTA_SUPABASE_SECRET_KEY;
  const headers = { apikey: key, 'Content-Type': 'application/json', ...options.headers };
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`; // older service_role keys
  const base = process.env.BUTTA_SUPABASE_URL.replace(/\/+$/, '');
  const r = await fetch(`${base}/rest/v1/butta_signups?${query}`, {
    ...options, headers, signal: AbortSignal.timeout(8000),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`Supabase ${r.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

async function countSince(column, value, ms, limit) {
  const since = new Date(Date.now() - ms).toISOString();
  const q = new URLSearchParams({ select: 'id', [column]: `eq.${value}`, created_at: `gte.${since}`, limit: String(limit) });
  return (await db(q.toString())).length;
}

async function sendEmail(idempotencyKey, message) {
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

const priceText = (s) =>
  s.plan === 'free' ? 'BB$0' : `BB$${s.price_bbd.toLocaleString('en-US')} a ${s.billing === 'yearly' ? 'year' : 'month'}`;
const wrap = (inner) =>
  `<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#000;max-width:600px">${inner}</div>`;

function alertEmail(s) {
  const yn = (v) => (v === null ? '' : v ? 'Yes' : 'No');
  const rows = [
    ['Business', s.business_name], ['Contact', s.contact_name], ['Email', s.email],
    ['Phone', s.phone + (s.is_whatsapp ? ' (WhatsApp)' : '')],
    ['Address', [s.address, s.city, COUNTRIES[s.country]].filter(Boolean).join(', ')], ['Cuisine', s.cuisine_type],
    ['Plan', `${PLANS[s.plan].name}, ${priceText(s)}`], ['Orders a month', s.order_volume],
    ['Takes online orders', yn(s.accepts_online_orders)], ['Orders come by', s.ordering_methods.join(', ')],
    ['Has a POS', yn(s.has_pos) + (s.pos_name ? ` (${s.pos_name})` : '')],
    ['Preferred setup date', s.setup_date], ['Best time to call', s.call_time], ['Notes', s.additional_notes],
  ].filter(([, v]) => v);
  return {
    to: [ALERT_TO],
    reply_to: s.email,
    subject: `New Butta signup: ${s.business_name} (${PLANS[s.plan].name})`,
    text: rows.map(([k, v]) => `${k}: ${v}`).join('\n'),
    html: wrap(`<h2 style="margin:0 0 16px">New Butta signup</h2><table style="border-collapse:collapse">${rows
      .map(([k, v]) => `<tr><td style="padding:6px 16px 6px 0;vertical-align:top;font-weight:bold">${k}</td><td style="padding:6px 0;white-space:pre-wrap">${esc(v)}</td></tr>`)
      .join('')}</table>`),
  };
}

function confirmationEmail(s) {
  const paras = [
    `Hi ${s.contact_name},`,
    `Thank you for signing ${s.business_name} up for Butta. We have your details, and we'll call you within 24 hours, Monday to Saturday, to complete your setup.`,
    `Your plan: ${PLANS[s.plan].name}, ${priceText(s)}.`,
    'If you need to change anything, just reply to this email.',
  ];
  return {
    to: [s.email],
    reply_to: ALERT_TO,
    subject: 'We have your Butta signup',
    text: `${paras.join('\n\n')}\n\nArrilan Digital Studio\nhttps://arrilan.com`,
    html: wrap(`${paras.map((p) => `<p>${esc(p)}</p>`).join('')}<p>Arrilan Digital Studio<br><a href="https://arrilan.com">arrilan.com</a></p>`),
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false });
  }

  let body;
  try { body = req.body; } catch { body = null; } // Vercel throws here on broken JSON
  if (!body || typeof body !== 'object' || Array.isArray(body)) return res.status(400).json({ ok: false });

  // Hidden field that people never see. If it is filled in, it is a bot.
  if (body.bt_check) return res.status(200).json({ ok: true });

  const { row, error } = readSignup(body);
  if (error) return res.status(400).json({ ok: false, message: error });

  const missing = ['BUTTA_SUPABASE_URL', 'BUTTA_SUPABASE_SECRET_KEY', 'RESEND_API_KEY'].filter((k) => !process.env[k]);
  if (missing.length) {
    console.error('Signup not set up. Missing:', missing.join(', '));
    return res.status(500).json({ ok: false });
  }

  let sendConfirmation;
  try {
    const ip = String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (ip) {
      // The visitor's address is scrambled, never stored as is.
      row.ip_hash = createHmac('sha256', process.env.BUTTA_SUPABASE_SECRET_KEY).update(ip).digest('hex');
      if ((await countSince('ip_hash', row.ip_hash, 3600e3, MAX_PER_IP_PER_HOUR)) >= MAX_PER_IP_PER_HOUR) {
        return res.status(429).json({ ok: false, message: 'Too many sign-ups from this connection. Please try again in an hour, or message us on WhatsApp.' });
      }
    }
    // Stops someone using the form to flood another person's inbox.
    sendConfirmation = (await countSince('email', row.email, 86400e3, MAX_CONFIRMATIONS_PER_EMAIL_PER_DAY)) < MAX_CONFIRMATIONS_PER_EMAIL_PER_DAY;

    const saved = await db('on_conflict=id', {
      method: 'POST',
      headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
      body: JSON.stringify(row),
    });
    // Same form sent twice (double tap, weak signal): already saved, so stop here.
    if (!saved || saved.length === 0) return res.status(200).json({ ok: true });
  } catch (e) {
    console.error('Signup not saved:', e.message);
    return res.status(502).json({ ok: false });
  }

  // The signup is safe from here on. An email problem is recorded, not shown to the customer.
  const [alert, confirmation] = await Promise.allSettled([
    sendEmail(`signup-alert-${row.id}`, alertEmail(row)),
    sendConfirmation ? sendEmail(`signup-confirm-${row.id}`, confirmationEmail(row)) : Promise.reject(new Error('Skipped: daily limit for this address')),
  ]);
  const problems = [['Alert', alert], ['Confirmation', confirmation]]
    .filter(([, r]) => r.status === 'rejected').map(([n, r]) => `${n}: ${r.reason.message}`).join(' | ');
  if (problems) console.error('Signup saved, email problem:', row.id, problems);
  try {
    await db(`id=eq.${row.id}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        alert_sent: alert.status === 'fulfilled',
        confirmation_sent: confirmation.status === 'fulfilled',
        email_error: problems || null,
      }),
    });
  } catch (e) {
    console.error('Could not record email status:', row.id, e.message);
  }
  return res.status(200).json({ ok: true });
}
