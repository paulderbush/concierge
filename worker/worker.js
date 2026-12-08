/**
 * Paradise Concierge — request form → Telegram.
 *
 * Cloudflare Worker. The site POSTs the request form here as JSON and the
 * Worker forwards it to a Telegram chat through the Bot API, so the bot token
 * never reaches the browser.
 *
 * Configuration (Cloudflare → Worker → Settings → Variables and Secrets):
 *   TELEGRAM_BOT_TOKEN  (Secret)  token from @BotFather
 *   TELEGRAM_CHAT_ID    (Text)    id of the chat that receives requests
 *   ALLOWED_ORIGINS     (Text)    extra site origins allowed to post, comma-separated
 *                                 (the Worker's own origin is always allowed)
 *
 * The same Worker also serves the static site (binding ASSETS); only /api/* reaches this code.
 */

const INTERESTS = [
  'Private aviation', 'Villas', 'Yachts', 'Journeys',
  'Rare acquisitions', 'Exclusive real estate', 'Other'
];
const METHODS = { phone: 'Phone', whatsapp: 'WhatsApp', telegram: 'Telegram', email: 'Email' };

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const clean = (v, max) => (typeof v === 'string' ? v : '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
}

function json(status, body, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...(origin ? corsHeaders(origin) : {}) }
  });
}

function validate(d) {
  const name = clean(d.name, 80);
  const interest = clean(d.interest, 40);
  const details = clean(d.details, 1000);
  const method = clean(d.contact_method, 20);
  let contact = clean(d.contact, 100);

  if (name.length < 2) return { error: 'name' };
  if (!INTERESTS.includes(interest)) return { error: 'interest' };
  if (interest === 'Other' && details.length < 3) return { error: 'details' };
  if (!METHODS[method]) return { error: 'contact_method' };

  if (method === 'phone' || method === 'whatsapp') {
    const digits = contact.replace(/\D/g, '');
    if (!/^[+\d\s().-]+$/.test(contact) || digits.length < 7 || digits.length > 15) return { error: 'contact' };
  } else if (method === 'telegram') {
    if (contact && contact[0] !== '@') contact = '@' + contact;
    if (!/^@[A-Za-z0-9_]{5,32}$/.test(contact)) return { error: 'contact' };
  } else if (method === 'email') {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(contact)) return { error: 'contact' };
  }
  return { value: { name, interest, details, method, contact } };
}

function contactLine(method, contact) {
  const c = esc(contact);
  if (method === 'telegram') return `<a href="https://t.me/${esc(contact.slice(1))}">${c}</a>`;
  if (method === 'whatsapp') return `<a href="https://wa.me/${contact.replace(/\D/g, '')}">${c}</a>`;
  return c;
}

function buildMessage(v, page) {
  const lines = [
    '🛎 <b>New request</b>',
    '',
    `👤 <b>Name:</b> ${esc(v.name)}`,
    `🎯 <b>Interested in:</b> ${esc(v.interest)}`
  ];
  if (v.details) lines.push(`📝 <b>Details:</b> ${esc(v.details)}`);
  lines.push(`📞 <b>${METHODS[v.method]}:</b> ${contactLine(v.method, v.contact)}`);
  const when = new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  lines.push('', `🕒 ${when}`);
  if (page) lines.push(`🌐 ${esc(page)}`);
  return lines.join('\n');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/api/request') {
      return env.ASSETS ? env.ASSETS.fetch(request) : json(404, { ok: false, error: 'not_found' }, '');
    }

    const origin = request.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
    allowed.push(url.origin);
    const originOk = allowed.includes(origin);

    if (request.method === 'OPTIONS') {
      return originOk ? new Response(null, { status: 204, headers: corsHeaders(origin) }) : new Response(null, { status: 403 });
    }
    if (request.method !== 'POST') return json(405, { ok: false, error: 'method_not_allowed' }, originOk ? origin : '');
    if (!originOk) return json(403, { ok: false, error: 'forbidden' }, '');

    if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return json(500, { ok: false, error: 'not_configured' }, origin);

    const raw = await request.text();
    if (raw.length > 8000) return json(413, { ok: false, error: 'too_large' }, origin);
    let data;
    try { data = JSON.parse(raw); } catch { return json(400, { ok: false, error: 'bad_json' }, origin); }
    if (!data || typeof data !== 'object') return json(400, { ok: false, error: 'bad_json' }, origin);

    if (data.company) return json(200, { ok: true }, origin);          // honeypot filled → pretend success

    const res = validate(data);
    if (res.error) return json(422, { ok: false, error: 'invalid', field: res.error }, origin);

    const page = clean(data.page, 200);
    let tg;
    try {
      tg = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: env.TELEGRAM_CHAT_ID,
          text: buildMessage(res.value, page),
          parse_mode: 'HTML',
          disable_web_page_preview: true
        })
      });
    } catch {
      return json(502, { ok: false, error: 'telegram_unreachable' }, origin);
    }
    if (!tg.ok) return json(502, { ok: false, error: 'telegram_error' }, origin);
    return json(200, { ok: true }, origin);
  }
};
