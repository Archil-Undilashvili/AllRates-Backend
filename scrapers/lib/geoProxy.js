const axios = require('axios');
const { HttpsProxyAgent } = require('https-proxy-agent');
const { SocksProxyAgent } = require('socks-proxy-agent');

// ზოგი ქართული საიტი (მაგ. connect.com.ge) საზღვარგარეთის სერვერებს არ პასუხობს.
// ასეთ საიტებს ვკითხულობთ უფასო ქართული (GE) პროქსით. HTTPS გვირაბის გამო პროქსი შიგთავსს ვერ ცვლის
// (TLS სერტიფიკატი ბოლომდე მოწმდება), შედეგს კი დამატებით ამოწმებს validate().
const PROXY_LIST_URLS = [
  'https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&country=ge&proxy_format=protocolipport&format=text&timeout=20000',
  'https://proxylist.geonode.com/api/proxy-list?limit=100&page=1&country=GE&sort_by=lastChecked&sort_type=desc'
];
const LIST_CACHE_MS = 30 * 60 * 1000;
const MAX_ATTEMPTS = 25;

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

// ჯერ პირდაპირ ცდის (სწრაფად), მერე GE პროქსებს, სანამ validate() არ მიიღებს პასუხს.
async function getHtmlViaGeorgia(url, { headers = {}, validate = () => true, directTimeout = 8000, proxyTimeout = 12000, label = url } = {}) {
  const request = (extra) => axios.get(url, { headers, responseType: 'text', maxRedirects: 3, proxy: false, ...extra }).then((r) => r.data);
  const tryCandidate = async (extra) => {
    const html = await request(extra);
    if (!validate(html)) throw new Error('validation failed');
    return html;
  };

  try {
    return await tryCandidate({ timeout: directTimeout });
  } catch (_) { /* პირდაპირ არ გამოვიდა — ვცდით პროქსით */ }

  const proxies = await getGeorgianProxies();
  const ordered = lastGoodProxy ? [lastGoodProxy, ...proxies.filter((p) => p !== lastGoodProxy)] : proxies;
  if (!ordered.length) throw new Error(`${label}: ქართული პროქსი ვერ მოიძებნა`);

  let lastError = null;
  for (const proxy of ordered.slice(0, MAX_ATTEMPTS)) {
    try {
      const agent = agentFor(proxy);
      const html = await tryCandidate({ timeout: proxyTimeout, httpAgent: agent, httpsAgent: agent });
      lastGoodProxy = proxy;
      console.log(`🌐 [${label}] წამოღებულია ქართული პროქსით (${proxy.split('://')[0]})`);
      return html;
    } catch (error) {
      lastError = error;
      if (proxy === lastGoodProxy) lastGoodProxy = null;
    }
  }
  throw new Error(`${label}: ვერცერთმა ქართულმა პროქსიმ ვერ იმუშავა (${ordered.length} ვცადე, ბოლო: ${lastError?.message})`);
}

module.exports = { getHtmlViaGeorgia, parseProxyList, normalizeProxy };
