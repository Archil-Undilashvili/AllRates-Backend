const axios = require('axios');
const { HttpsProxyAgent } = require('https-proxy-agent');
const { SocksProxyAgent } = require('socks-proxy-agent');

// ზოგი ქართული საიტი (მაგ. connect.com.ge) საზღვარგარეთის სერვერებს არ პასუხობს.
// ასეთ საიტებს ვკითხულობთ უფასო ქართული (GE) პროქსით. HTTPS გვირაბის გამო პროქსი შიგთავსს ვერ ცვლის
// (TLS სერტიფიკატი ბოლომდე მოწმდება), შედეგს კი დამატებით ამოწმებს validate().
const PROXY_LIST_URLS = [
  'https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&country=ge&proxy_format=protocolipport&format=text&timeout=20000',
  'https://proxylist.geonode.com/api/proxy-list?limit=100&page=1&country=GE&sort_by=lastChecked&sort_type=desc',
  'https://cdn.jsdelivr.net/gh/proxifly/free-proxy-list@main/proxies/countries/GE/data.txt'
];
const LIST_CACHE_MS = 30 * 60 * 1000;
const MAX_ATTEMPTS = 40;

let listCache = { expiresAt: 0, proxies: [] };
let lastGoodProxy = null;

function normalizeProxy(value) {
  const text = String(value || '').trim();
  const match = text.match(/^(https?|socks4|socks5):\/\/([\d.]+):(\d{2,5})$/i);
  return match ? `${match[1].toLowerCase()}://${match[2]}:${match[3]}` : null;
}

function parseProxyList(body) {
  if (body && typeof body === 'object' && Array.isArray(body.data)) {
    return body.data.flatMap((item) => (item.protocols || []).map((protocol) => normalizeProxy(`${protocol}://${item.ip}:${item.port}`)));
  }
  return String(body || '').split(/\s+/).map(normalizeProxy);
}

async function getGeorgianProxies() {
  if (listCache.expiresAt > Date.now() && listCache.proxies.length) return listCache.proxies;
  const results = await Promise.allSettled(PROXY_LIST_URLS.map((url) => axios.get(url, { timeout: 15000 })));
  const proxies = [...new Set(results.flatMap((r) => (r.status === 'fulfilled' ? parseProxyList(r.value.data) : [])).filter(Boolean))];
  listCache = { expiresAt: Date.now() + LIST_CACHE_MS, proxies };
  return proxies;
}

function agentFor(proxy) {
  return proxy.startsWith('socks') ? new SocksProxyAgent(proxy) : new HttpsProxyAgent(proxy);
}

function withHardTimeout(promise, ms, controller) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error(`timeout ${ms}ms`)); }, ms);
    })
  ]).finally(() => clearTimeout(timer));
}

// ჯერ პირდაპირ ცდის, მერე GE პროქსებს პარალელურად (BATCH ერთად), სანამ validate() არ მიიღებს პასუხს.
// თითო მცდელობას მკაცრი ლიმიტი აქვს და მთლიან პროცესს — TOTAL_BUDGET_MS.
const BATCH = 8;
const TOTAL_BUDGET_MS = 90000;

async function getHtmlViaGeorgia(url, { headers = {}, validate = () => true, directTimeout = 8000, proxyTimeout = 12000, label = url } = {}) {
  const attempt = async (agent, ms) => {
    const controller = new AbortController();
    const request = axios.get(url, {
      headers, responseType: 'text', maxRedirects: 3, proxy: false, timeout: ms, signal: controller.signal,
      ...(agent ? { httpAgent: agent, httpsAgent: agent } : {})
    }).then((r) => {
      if (!validate(r.data)) throw new Error('validation failed');
      return r.data;
    });
    return withHardTimeout(request, ms, controller);
  };

  try {
    return await attempt(null, directTimeout);
  } catch (_) { /* პირდაპირ არ გამოვიდა — ვცდით პროქსით */ }

  const proxies = await getGeorgianProxies();
  const ordered = lastGoodProxy ? [lastGoodProxy, ...proxies.filter((p) => p !== lastGoodProxy)] : proxies;
  if (!ordered.length) throw new Error(`${label}: ქართული პროქსი ვერ მოიძებნა`);

  const deadline = Date.now() + TOTAL_BUDGET_MS;
  const candidates = ordered.slice(0, MAX_ATTEMPTS);
  for (let i = 0; i < candidates.length && Date.now() < deadline; i += BATCH) {
    const batch = candidates.slice(i, i + BATCH);
    try {
      const { html, proxy } = await Promise.any(batch.map((proxy) =>
        attempt(agentFor(proxy), proxyTimeout).then((html) => ({ html, proxy }))));
      lastGoodProxy = proxy;
      console.log(`🌐 [${label}] წამოღებულია ქართული პროქსით (${proxy.split('://')[0]})`);
      return html;
    } catch (_) {
      if (batch.includes(lastGoodProxy)) lastGoodProxy = null;
    }
  }
  listCache = { expiresAt: 0, proxies: [] };
  throw new Error(`${label}: ვერცერთმა ქართულმა პროქსიმ ვერ იმუშავა (${Math.min(candidates.length, ordered.length)} ვცადე)`);
}

module.exports = { getHtmlViaGeorgia, parseProxyList, normalizeProxy };
