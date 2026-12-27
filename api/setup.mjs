// POST /api/setup: loads and saves a restaurant's setup answers and menu files.
// Every request carries the private link's token. The settings it needs are listed at the top of _butta.mjs.
import { randomBytes } from 'node:crypto';
import {
  ALERT_TO, COUNTRIES, block, emailTable, esc, line, readSetupToken, sendEmail, supabase, supabaseUrl, validDate, wrap,
} from './_butta.mjs';

const BUCKET = 'butta-menus';
const MAX_FILES = 10;
const MAX_BYTES = 10 * 1024 * 1024; // the bucket enforces this too
const MAX_UPLOAD_LINKS = 60; // per restaurant, so a link can't be used to fill the storage
const MAX_SENDS = 5; // emails to Arrilan per restaurant
const TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif', 'application/pdf': 'pdf' };
const FILE_KEY = /^[0-9a-f]{8}-[A-Za-z0-9._-]{1,90}$/;
const PLANS = { free: 'Free', starter: 'Starter', professional: 'Professional', premium: 'Premium' };

const CUISINES = { caribbean: 'Caribbean', chinese: 'Chinese', italian: 'Italian', 'fast-food': 'Fast food', seafood: 'Seafood', bakery: 'Bakery or cafe', fusion: 'Fusion', other: 'Other' };
const DAYS = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
const SERVES = { pickup: 'Pickup', delivery: 'Delivery', 'dine-in': 'Dine-in' };
const ORDERS = { whatsapp: 'WhatsApp', phone: 'Phone calls', walkin: 'Walk-ins', instagram: 'Instagram', 'delivery-platform': 'Delivery app', other: 'Other' };
const PAYS = { cash: 'Cash', card: 'Card', bimpay: 'BimPay', '1stpay': '1stPay' };
const CALLS = { morning: 'Morning, 9 to 12', afternoon: 'Afternoon, 12 to 4', evening: 'Evening, 4 to 7' };

const one = (list) => (v) => (typeof v === 'string' && Object.hasOwn(list, v) ? v : '');
const many = (list) => (v) => (Array.isArray(v) ? Object.keys(list).filter((k) => v.includes(k)) : []);
const time = (v) => (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : '');
const text = (max) => (v) => line(v, max);

// The questions in each step, and how each answer is cleaned
const STEPS = {
  1: { address: text(200), city: text(100), country: one(COUNTRIES), cuisine: one(CUISINES) },
  2: { days: many(DAYS), opens: time, closes: time, hoursNote: text(300), serves: many(SERVES) },
  3: { menuLink: text(500), menuByWhatsApp: (v) => v === true },
  4: { orders: many(ORDERS), pays: many(PAYS), hasPos: one({ yes: 1, no: 1 }), posName: text(80) },
  5: { setupDate: (v) => validDate(v) || '', callTime: one(CALLS), notes: (v) => block(v) },
};
function clean(step, given) {
  const fields = Object.hasOwn(STEPS, step) ? STEPS[step] : null;
  if (!fields || !given || typeof given !== 'object') return null;
  return Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f(given[k])]));
}

const setups = (query, options) => supabase(`rest/v1/butta_setups?${query}`, options);

async function listFiles(id) {
  const found = await supabase(`storage/v1/object/list/${BUCKET}`, {
    method: 'POST',
    body: JSON.stringify({ prefix: `${id}/`, limit: 100, sortBy: { column: 'created_at', order: 'asc' } }),
  });
  return found
    .filter((f) => f.id && FILE_KEY.test(f.name))
    .map((f) => ({ key: f.name, name: f.name.slice(9), size: Number(f.metadata?.size) || 0 }));
}

// Creates the row the first time. Answers already given on the longer homepage form are carried over.
async function getSetup(signup) {
  const read = async () => (await setups(`select=*&signup_id=eq.${signup.id}`))[0];
  const found = await read();
  if (found) return found;
  const answers = {
    ...clean(1, { address: signup.address, city: signup.city, country: signup.country, cuisine: signup.cuisine_type }),
    ...clean(4, { orders: signup.ordering_methods, hasPos: signup.has_pos === null ? '' : signup.has_pos ? 'yes' : 'no', posName: signup.pos_name }),
    ...clean(5, { setupDate: signup.setup_date, callTime: signup.call_time }),
  };
  await setups('on_conflict=signup_id', {
    method: 'POST',
    headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
    body: JSON.stringify({ signup_id: signup.id, answers }),
  });
  return read();
}

const patch = (id, change, extra = '') => setups(`signup_id=eq.${id}${extra}`, {
  method: 'PATCH',
  headers: { Prefer: 'return=representation' },
  body: JSON.stringify({ ...change, updated_at: new Date().toISOString() }),
});

// Counts up by one, and only if nobody else counted at the same moment.
async function countUp(setup, column, max) {
  if (setup[column] >= max) return false;
  return (await patch(setup.signup_id, { [column]: setup[column] + 1 }, `&${column}=eq.${setup[column]}`)).length === 1;
}

const names = (list, keys) => (keys || []).map((k) => list[k]).filter(Boolean).join(', ');
function setupEmail(signup, a, files, links, again) {
  const rows = [
    ['Business', signup.business_name], ['Contact', signup.contact_name], ['Email', signup.email], ['Phone', signup.phone],
    ['Plan', PLANS[signup.plan]],
    ['Address', [a.address, a.city, COUNTRIES[a.country]].filter(Boolean).join(', ')], ['Type of food', CUISINES[a.cuisine]],
    ['Days open', names(DAYS, a.days)], ['Hours', [a.opens, a.closes].some(Boolean) ? `${a.opens || '?'} to ${a.closes || '?'}` : ''],
    ['Different hours', a.hoursNote], ['Guests get food by', names(SERVES, a.serves)],
    ['Menu link', a.menuLink], ['Menu on WhatsApp', a.menuByWhatsApp ? 'Yes, they will send it on WhatsApp' : ''],
    ['Orders come by', names(ORDERS, a.orders)], ['Payments taken', names(PAYS, a.pays)],
    ['Has a POS', a.hasPos === 'yes' ? `Yes${a.posName ? ` (${a.posName})` : ''}` : a.hasPos === 'no' ? 'No' : ''],
    ['Preferred setup date', a.setupDate], ['Best time to call', CALLS[a.callTime]], ['Notes', a.notes],
  ].filter(([, v]) => v);
  const title = again ? 'Butta setup changed' : 'Butta setup finished';
  const none = 'No menu files uploaded.';
  const about = 'These links work for 7 days. After that, open the files in Supabase: Storage, butta-menus.';
  return {
    to: [ALERT_TO],
    reply_to: signup.email,
    subject: `${title}: ${signup.business_name} (${PLANS[signup.plan]})`,
    text: `${rows.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\nMenu files\n${files.length ? `${files.map((f, i) => `${f.name}: ${links[i]}`).join('\n')}\n${about}` : none}`,
    html: wrap(`<h2 style="margin:0 0 16px">${title}</h2>${emailTable(rows)}<h3 style="margin:24px 0 8px">Menu files</h3>${files.length
      ? `<ul>${files.map((f, i) => `<li><a href="${esc(links[i])}">${esc(f.name)}</a></li>`).join('')}</ul><p>${about}</p>` : `<p>${none}</p>`}`),
  };
}

const actions = {
  async load({ signup, setup }) {
    return {
      business: signup.business_name, plan: signup.plan === 'free' ? 'free' : 'paid',
      answers: setup.answers, files: await listFiles(signup.id), finished: Boolean(setup.submitted_at),
    };
  },

  async save({ signup, setup, body }) {
    const answers = clean(body.step, body.answers);
    if (!answers) return { status: 400 };
    await patch(signup.id, { answers: { ...setup.answers, ...answers } });
    return {};
  },

  // Gives the browser a link that can store one file, straight in Supabase.
  async upload({ signup, setup, body }) {
    const ext = typeof body.type === 'string' && Object.hasOwn(TYPES, body.type) ? TYPES[body.type] : null;
    if (!ext) return { status: 400, message: 'Please add photos (JPG, PNG, WebP or HEIC) or a PDF.' };
    if (!(Number(body.size) > 0) || Number(body.size) > MAX_BYTES) return { status: 400, message: 'That file is over 10 MB. Please add a smaller one.' };
    if ((await listFiles(signup.id)).length >= MAX_FILES) return { status: 400, message: `You can add up to ${MAX_FILES} files. Remove one first, or send the rest on WhatsApp.` };
    if (!(await countUp(setup, 'upload_links', MAX_UPLOAD_LINKS))) return { status: 429, message: 'We could not add that file. Please send it on WhatsApp instead.' };
    const base = line(body.name, 200).replace(/\.[^.]*$/, '').normalize('NFKD').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70) || 'menu';
    const key = `${randomBytes(4).toString('hex')}-${base}.${ext}`;
    const made = await supabase(`storage/v1/object/upload/sign/${BUCKET}/${signup.id}/${key}`, { method: 'POST', body: '{}' });
    return { key, name: key.slice(9), url: `${supabaseUrl()}/storage/v1${made.url}` };
  },

  async remove({ signup, body }) {
    if (typeof body.key !== 'string' || !FILE_KEY.test(body.key)) return { status: 400 };
    await supabase(`storage/v1/object/${BUCKET}`, { method: 'DELETE', body: JSON.stringify({ prefixes: [`${signup.id}/${body.key}`] }) });
    return {};
  },

  async finish({ signup, setup, body }) {
    const last = clean(5, body.answers);
    if (!last) return { status: 400 };
    const answers = { ...setup.answers, ...last };
    const files = await listFiles(signup.id);
    const links = await Promise.all(files.map(async (f) => {
      const made = await supabase(`storage/v1/object/sign/${BUCKET}/${signup.id}/${f.key}`, { method: 'POST', body: JSON.stringify({ expiresIn: 7 * 86400 }) });
      return `${supabaseUrl()}/storage/v1${made.signedURL}`;
    }));
    await patch(signup.id, { answers, submitted_at: new Date().toISOString() });
    // Everything is saved from here on. An email problem is recorded, not shown to the restaurant.
    if (await countUp(setup, 'emails_sent', MAX_SENDS)) {
      try {
        await sendEmail(`butta-setup-${signup.id}-${setup.emails_sent + 1}`, setupEmail(signup, answers, files, links, Boolean(setup.submitted_at)));
        await patch(signup.id, { email_error: null });
      } catch (e) {
        console.error('Setup saved, email problem:', signup.id, e.message);
        await patch(signup.id, { email_error: e.message }).catch(() => {});
      }
    }
    return {};
  },
};

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false });
  }
  let body;
  try { body = req.body; } catch { body = null; } // Vercel throws here on broken JSON
  if (!body || typeof body !== 'object' || Array.isArray(body)) return res.status(400).json({ ok: false });

  const missing = ['BUTTA_SUPABASE_URL', 'BUTTA_SUPABASE_SECRET_KEY', 'RESEND_API_KEY', 'SETUP_LINK_SECRET'].filter((k) => !process.env[k]);
  if (missing.length) {
    console.error('Setup not ready. Missing:', missing.join(', '));
    return res.status(500).json({ ok: false });
  }
  const id = readSetupToken(body.token);
  if (!id) return res.status(404).json({ ok: false, badLink: true });
  if (typeof body.action !== 'string' || !Object.hasOwn(actions, body.action)) return res.status(400).json({ ok: false });

  try {
    const signup = (await supabase(`rest/v1/butta_signups?select=*&id=eq.${id}`))[0];
    if (!signup) return res.status(404).json({ ok: false, badLink: true });
    const setup = await getSetup(signup);
    const { status = 200, ...result } = await actions[body.action]({ signup, setup, body });
    return res.status(status).json({ ok: status === 200, ...result });
  } catch (e) {
    console.error('Setup problem:', body.action, id, e.message);
    return res.status(502).json({ ok: false });
  }
}
