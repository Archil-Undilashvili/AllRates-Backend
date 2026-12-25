const nodemailer = require('nodemailer');
const dns = require('dns');
const { promisify } = require('util');

dns.setDefaultResultOrder('ipv4first');

const ALERT_EMAIL_USER = process.env.EMAIL_USER || 'info.allrates@gmail.com';
const ALERT_EMAIL_AUTH_USER = process.env.EMAIL_AUTH_USER || ALERT_EMAIL_USER;
const ALERT_EMAIL_PASS = String(process.env.EMAIL_PASS || process.env.GMAIL_APP_PASSWORD || '').replace(/\s/g, '');
const ALERT_EMAIL_FROM = process.env.EMAIL_FROM || `"AllRates.ge" <${ALERT_EMAIL_USER}>`;
const ALERT_EMAIL_REPLY_TO = process.env.EMAIL_REPLY_TO || ALERT_EMAIL_USER;
const EMAIL_CONNECTION_TIMEOUT = Number(process.env.EMAIL_CONNECTION_TIMEOUT || 30000);

// Resend (HTTPS API). Render-ის უფასო გეგმა SMTP პორტებს ბლოკავს, ამიტომ alert-ები Resend-ით იგზავნება.
const RESEND_API_KEY = String(process.env.RESEND_API_KEY || '').trim();
const RESEND_FROM = process.env.RESEND_FROM || 'AllRates.ge <alerts@allrates.ge>';
const RESEND_API_URL = 'https://api.resend.com/emails';
const lookup4 = promisify(dns.lookup);

async function gmailTransportConfigs() {
  const configs = [];
  const add = (host, port = 587, servername = 'smtp.gmail.com') => {
    if (!host || configs.some(item => item.host === host && item.port === port)) return;
    configs.push({ host, port, servername });
  };

  add(process.env.EMAIL_HOST, Number(process.env.EMAIL_PORT || 587));
  add('smtp.gmail.com', 587);
  add('gmail-smtp-msa.l.google.com', 587);

  for (const host of ['smtp.gmail.com', 'gmail-smtp-msa.l.google.com']) {
    try {
      const resolved = await lookup4(host, { family: 4 });
      add(resolved.address, 587, host === 'smtp.gmail.com' ? 'smtp.gmail.com' : 'gmail-smtp-msa.l.google.com');
    } catch (error) {
      console.warn(`Gmail SMTP IPv4 resolve failed (${host}):`, error.message);
    }
  }

  return configs;
}

function createTransporter({ host, port, servername }) {
  return nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    requireTLS: port !== 465,
    family: 4,
    tls: {
      servername
    },
    connectionTimeout: EMAIL_CONNECTION_TIMEOUT,
    greetingTimeout: EMAIL_CONNECTION_TIMEOUT,
    socketTimeout: EMAIL_CONNECTION_TIMEOUT,
    auth: {
      user: ALERT_EMAIL_AUTH_USER,
      pass: ALERT_EMAIL_PASS
    }
  });
}

function buildAlertEmail({ alert, currentRate }) {
  const displayName = alert.displayName || alert.companyName || alert.pair;
  if (alert.operator === 'pct') {
    const baseline = Number(alert.baselineRate);
    const target = Number(alert.targetPercent ?? alert.targetRate);
    const changePercent = Number.isFinite(baseline) && baseline > 0
      ? (((Number(currentRate) - baseline) / baseline) * 100).toFixed(2)
      : '';
    return {
      from: ALERT_EMAIL_FROM,
      subject: 'AllRates.ge Alert',
      text: `${displayName} შეიცვალა სამიზნე პროცენტით.\nსამიზნე ცვლილება: ${target}%\nსაბაზისო ფასი: ${baseline}\nმიმდინარე ფასი: ${currentRate}${changePercent ? `\nცვლილება: ${changePercent}%` : ''}`
    };
  }

  const directionText = alert.operator === 'gt' ? 'აღემატება' : 'ნაკლებია';
  if (alert.alertType === 'forex') {
    return {
      from: ALERT_EMAIL_FROM,
      subject: 'AllRates.ge Alert',
      text: `FOREX წყვილის ${alert.pair} მიმდინარე კურსი ${directionText} სამიზნე მაჩვენებელს.\nსამიზნე კურსი: ${alert.targetRate}\nმიმდინარე კურსი: ${currentRate}`
    };
  }
  if (alert.alertType === 'crypto') {
    return {
      from: ALERT_EMAIL_FROM,
      subject: 'AllRates.ge Alert',
      text: `კრიპტოვალუტის ${alert.pair} მიმდინარე ფასი ${directionText} სამიზნე მაჩვენებელს.\nსამიზნე ფასი: ${alert.targetRate}\nმიმდინარე ფასი: ${currentRate}`
    };
  }
  if (alert.alertType === 'asset') {
    return {
      from: ALERT_EMAIL_FROM,
      subject: 'AllRates.ge Alert',
      text: `აქტივის ${alert.pair} მიმდინარე ფასი ${directionText} სამიზნე მაჩვენებელს.\nსამიზნე ფასი: ${alert.targetRate}\nმიმდინარე ფასი: ${currentRate}`
    };
  }

  return {
    from: ALERT_EMAIL_FROM,
    subject: 'AllRates.ge Alert',
    text: `${displayName} მიმდინარე ფასი ${directionText} სამიზნე მაჩვენებელს.\nსამიზნე ფასი: ${alert.targetRate}\nმიმდინარე ფასი: ${currentRate}`
  };
}

async function sendViaResend({ to, subject, text }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), EMAIL_CONNECTION_TIMEOUT);
  try {
    const res = await fetch(RESEND_API_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: RESEND_FROM,
        to: [to],
        reply_to: ALERT_EMAIL_REPLY_TO,
        subject,
        text
      }),
      signal: controller.signal
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Resend API ${res.status}: ${body.slice(0, 300)}`);
    }
  } finally {
    clearTimeout(timer);
  }
}

async function sendRateAlertEmail({ to, alert, currentRate }) {
  const mail = buildAlertEmail({ alert, currentRate });
  await sendEmail({ to, subject: mail.subject, text: mail.text });
}

// ზოგადი ტექსტური მეილი (Resend, თუ არა და Gmail SMTP).
async function sendEmail({ to, subject, text }) {
  const mail = { from: ALERT_EMAIL_FROM, subject, text };

  if (RESEND_API_KEY) {
    await sendViaResend({ to, subject, text });
    return;
  }

  if (!ALERT_EMAIL_PASS) {
    throw new Error('RESEND_API_KEY ან EMAIL_PASS არ არის მითითებული');
  }

  const configs = await gmailTransportConfigs();
  let lastError;

  for (const config of configs) {
    try {
      await createTransporter(config).sendMail({
        ...mail,
        to,
        replyTo: ALERT_EMAIL_REPLY_TO
      });
      return;
    } catch (error) {
      lastError = error;
      console.warn(`Alert email transport failed (${config.host}:${config.port}):`, error.message);
    }
  }

  throw lastError || new Error('Alert email transport unavailable');
}

module.exports = {
  sendRateAlertEmail,
  sendEmail,
  getAlertMailerStatus: () => ({
    provider: RESEND_API_KEY ? 'resend' : 'smtp',
    resendFrom: RESEND_FROM,
    user: ALERT_EMAIL_USER,
    authUser: ALERT_EMAIL_AUTH_USER,
    from: ALERT_EMAIL_FROM,
    replyTo: ALERT_EMAIL_REPLY_TO,
    hasPassword: Boolean(ALERT_EMAIL_PASS)
  })
};
