import crypto from 'node:crypto';

// All integrations use real provider APIs. When a provider is not configured,
// the related feature is disabled and reports that clearly. Nothing is faked.

export const config = {
  port: Number(process.env.PORT || 3000),
  host: process.env.HOST || '127.0.0.1',
  publicUrl: (process.env.PUBLIC_URL || 'http://127.0.0.1:3000').replace(/\/$/, ''),
  codLimit: Number(process.env.COD_LIMIT ?? 1000),
  adminEmail: process.env.ADMIN_EMAIL || '',
  adminPassword: process.env.ADMIN_PASSWORD || '',
  setupCode: process.env.ADMIN_SETUP_CODE || crypto.randomBytes(4).toString('hex').toUpperCase(),
  otpSecret: process.env.OTP_SECRET || crypto.randomBytes(32).toString('hex'),
  googleClientId: process.env.GOOGLE_CLIENT_ID || '',
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
  googleRedirectUri: process.env.GOOGLE_REDIRECT_URI || '',
  smsProvider: (process.env.SMS_PROVIDER || '').toLowerCase(),
  fast2smsKey: process.env.FAST2SMS_API_KEY || '',
  msg91AuthKey: process.env.MSG91_AUTH_KEY || '',
  msg91TemplateId: process.env.MSG91_TEMPLATE_ID || '',
  razorpayKeyId: process.env.RAZORPAY_KEY_ID || '',
  razorpayKeySecret: process.env.RAZORPAY_KEY_SECRET || '',
  razorpayWebhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || '',
  upiVpa: process.env.UPI_VPA || '',
  upiName: process.env.UPI_PAYEE_NAME || 'Jaiswal Utensils',
  resendKey: process.env.RESEND_API_KEY || '',
  mailFrom: process.env.MAIL_FROM || '',
  ownerEmail: process.env.OWNER_EMAIL || 'jaiswalutensils@gmail.com',
  whatsappToken: process.env.WHATSAPP_TOKEN || '',
  whatsappPhoneId: process.env.WHATSAPP_PHONE_ID || '',
  whatsappTemplate: process.env.WHATSAPP_TEMPLATE_NAME || '',
  whatsappTemplateLang: process.env.WHATSAPP_TEMPLATE_LANG || 'en',
  ownerWhatsapp: process.env.OWNER_WHATSAPP || '919621574734',
  shopPhone: '+91 96215 74734',
  shopEmail: 'jaiswalutensils@gmail.com',
  shopAddress: 'Jaiswal Utensils, Maharajganj, Uttar Pradesh',
};

export function publicConfig() {
  return {
    codLimit: config.codLimit,
    online: {
      razorpay: razorpayEnabled(),
      upiQr: Boolean(config.upiVpa),
    },
    auth: {
      google: googleEnabled(),
      otp: otpEnabled(),
    },
    admin: { enabled: adminEnabled() },
    shop: {
      phone: config.shopPhone,
      email: config.shopEmail,
      address: config.shopAddress,
    },
  };
}

export function googleEnabled() {
  return Boolean(config.googleClientId && config.googleClientSecret);
}
export function otpEnabled() {
  return (
    (config.smsProvider === 'fast2sms' && config.fast2smsKey) ||
    (config.smsProvider === 'msg91' && config.msg91AuthKey && config.msg91TemplateId)
  );
}
export function razorpayEnabled() {
  return Boolean(config.razorpayKeyId && config.razorpayKeySecret);
}
export function emailEnabled() {
  return Boolean(config.resendKey && config.mailFrom);
}
export function whatsappEnabled() {
  return Boolean(config.whatsappToken && config.whatsappPhoneId && config.whatsappTemplate);
}
export function adminEnabled() {
  return Boolean(config.adminEmail && config.adminPassword);
}
export function onlinePaymentEnabled() {
  return razorpayEnabled() || Boolean(config.upiVpa);
}

export function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

export function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

// ---------- Email (Resend) ----------
export async function sendEmail({ to, subject, text }) {
  if (!emailEnabled()) {
    return { status: 'skipped', error: 'Email sender is not configured (set RESEND_API_KEY and MAIL_FROM).' };
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.resendKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: config.mailFrom, to: [to], subject, text }),
    });
    if (!res.ok) {
      const body = await res.text();
      return { status: 'failed', error: `Resend HTTP ${res.status}: ${body.slice(0, 300)}` };
    }
    return { status: 'sent', error: null };
  } catch (err) {
    return { status: 'failed', error: String(err.message || err) };
  }
}

// ---------- WhatsApp (Meta Cloud API) ----------
// The order template is approved by Meta and must have these body parameters:
// {{1}} order no, {{2}} items, {{3}} total, {{4}} payment method, {{5}} status link
export async function sendWhatsAppOrder({ to, orderNo, items, total, paymentMethod, link }) {
  if (!whatsappEnabled()) {
    return { status: 'skipped', error: 'WhatsApp is not configured (set WHATSAPP_TOKEN, WHATSAPP_PHONE_ID, WHATSAPP_TEMPLATE_NAME).' };
  }
  try {
    const res = await fetch(`https://graph.facebook.com/v20.0/${config.whatsappPhoneId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.whatsappToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to,
        type: 'template',
        template: {
          name: config.whatsappTemplate,
          language: { code: config.whatsappTemplateLang },
          components: [
            {
              type: 'body',
              parameters: [
                { type: 'text', text: orderNo },
                { type: 'text', text: items },
                { type: 'text', text: `Rs ${total}` },
                { type: 'text', text: paymentMethod },
                { type: 'text', text: link },
              ].map((p) => ({ type: 'text', text: p.text.slice(0, 1000) })),
            },
          ],
        },
      }),
    });
    if (!res.ok) {
      const body = await res.text();
      return { status: 'failed', error: `Meta WhatsApp HTTP ${res.status}: ${body.slice(0, 300)}` };
    }
    return { status: 'sent', error: null };
  } catch (err) {
    return { status: 'failed', error: String(err.message || err) };
  }
}

// ---------- SMS OTP ----------
export async function sendSmsOtp(phone, code) {
  if (!otpEnabled()) {
    return { status: 'skipped', error: 'SMS provider is not configured.' };
  }
  try {
    if (config.smsProvider === 'fast2sms') {
      const res = await fetch('https://www.fast2sms.com/dev/bulkV2', {
        method: 'POST',
        headers: { authorization: config.fast2smsKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ route: 'q', variables_values: code, numbers: phone, flash: 0 }),
      });
      if (!res.ok) {
        const body = await res.text();
        return { status: 'failed', error: `Fast2SMS HTTP ${res.status}: ${body.slice(0, 300)}` };
      }
      const data = await res.json().catch(() => ({}));
      if (data && data.return === false) return { status: 'failed', error: data.message || 'Fast2SMS rejected the message' };
      return { status: 'sent', error: null };
    }
    if (config.smsProvider === 'msg91') {
      const res = await fetch('https://control.msg91.com/api/v5/flow/', {
        method: 'POST',
        headers: { authkey: config.msg91AuthKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          template_id: config.msg91TemplateId,
          recipients: [{ mobiles: `91${phone}`, otp: code }],
        }),
      });
      if (!res.ok) {
        const body = await res.text();
        return { status: 'failed', error: `MSG91 HTTP ${res.status}: ${body.slice(0, 300)}` };
      }
      const data = await res.json().catch(() => ({}));
      if (data && String(data.type).toLowerCase() === 'error') return { status: 'failed', error: data.message || 'MSG91 rejected the message' };
      return { status: 'sent', error: null };
    }
    return { status: 'skipped', error: 'Unknown SMS provider.' };
  } catch (err) {
    return { status: 'failed', error: String(err.message || err) };
  }
}

// ---------- Razorpay ----------
export async function razorpayCreateOrder({ amountPaise, receipt, notes }) {
  if (!razorpayEnabled()) throw new Error('Razorpay is not configured');
  const auth = Buffer.from(`${config.razorpayKeyId}:${config.razorpayKeySecret}`).toString('base64');
  const res = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount: amountPaise, currency: 'INR', receipt, notes: notes || {} }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.description || `Razorpay HTTP ${res.status}`);
  return data;
}

export function razorpayVerifyPaymentSignature({ razorpayOrderId, razorpayPaymentId, signature }) {
  const expected = crypto
    .createHmac('sha256', config.razorpayKeySecret)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest('hex');
  return safeEqual(expected, signature);
}

export function razorpayVerifyWebhook(rawBody, signature) {
  if (!config.razorpayWebhookSecret || !signature) return false;
  const expected = crypto.createHmac('sha256', config.razorpayWebhookSecret).update(rawBody).digest('hex');
  return safeEqual(expected, signature);
}

export async function razorpayRefund(paymentId, amountPaise, notes = {}) {
  if (!razorpayEnabled()) throw new Error('Razorpay is not configured');
  const auth = Buffer.from(`${config.razorpayKeyId}:${config.razorpayKeySecret}`).toString('base64');
  const res = await fetch(`https://api.razorpay.com/v1/payments/${paymentId}/refund`, {
    method: 'POST',
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount: amountPaise, notes }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.description || `Razorpay HTTP ${res.status}`);
  return data;
}

// ---------- UPI QR (static VPA collected from owner; payment confirmed by owner in admin) ----------
export function upiLink({ amount, note, refId, vpa, payeeName }) {
  const params = new URLSearchParams({
    pa: vpa || config.upiVpa,
    pn: payeeName || config.upiName,
    am: String(amount),
    cu: 'INR',
    tn: note.slice(0, 50),
    tr: refId,
  });
  return `upi://pay?${params.toString()}`;
}

// ---------- Google OAuth helpers ----------
export function googleAuthUrl(state) {
  const redirectUri = config.googleRedirectUri || `${config.publicUrl}/api/auth/google/callback`;
  const params = new URLSearchParams({
    client_id: config.googleClientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    prompt: 'select_account',
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export async function googleExchangeCode(code) {
  const redirectUri = config.googleRedirectUri || `${config.publicUrl}/api/auth/google/callback`;
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: config.googleClientId,
      client_secret: config.googleClientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error(data.error_description || `Google token HTTP ${res.status}`);
  const uiRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${data.access_token}` },
  });
  const info = await uiRes.json().catch(() => ({}));
  if (!uiRes.ok || !info.sub) throw new Error('Could not read Google profile');
  return { googleId: info.sub, email: info.email || null, name: info.name || null };
}
