const axios = require('axios');
const cheerio = require('cheerio');

const INVESTING_CALENDAR_URL = 'https://www.investing.com/economic-calendar/Service/getCalendarFilteredData';
const GEOSTAT_CALENDAR_URL = 'https://www.geostat.ge/ka/calendar';
const CACHE_TTL_MS = Number(process.env.ECONOMIC_CALENDAR_CACHE_MS || 15 * 60 * 1000);
const COUNTRY_IDS = {
  US: '5',
  UK: '4',
  EU: '72'
};
const ALL_COUNTRIES = ['GE', 'US', 'EU', 'UK'];
const COUNTRY_BY_ID = Object.fromEntries(Object.entries(COUNTRY_IDS).map(([code, id]) => [id, code]));
const COUNTRY_BY_TITLE = {
  'united states': 'US',
  'united kingdom': 'UK',
  'euro zone': 'EU',
  eurozone: 'EU'
};
const COUNTRY_ORDER = {
  GE: 0,
  US: 1,
  EU: 2,
  UK: 3
};
const GEORGIAN_MONTHS = {
  იანვარი: 0,
  თებერვალი: 1,
  მარტი: 2,
  აპრილი: 3,
  მაისი: 4,
  ივნისი: 5,
  ივლისი: 6,
  აგვისტო: 7,
  სექტემბერი: 8,
  ოქტომბერი: 9,
  ნოემბერი: 10,
  დეკემბერი: 11
};
const GEOSTAT_IMPORTANT_PATTERNS = [
  /^სამომხმარებლო ფასების ინდექსი/,
  /^საგარეო ვაჭრობის ექსპრეს/,
  /^საგარეო ვაჭრობა/,
  /^ადგილობრივი ექსპორტი/,
  /ეკონომიკური ზრდის ტენდენცი/,
  /მთლიანი შიდა პროდუქტი|მშპ/,
  /სამუშაო ძალის მაჩვენებლები|უმუშევრობა/,
  /^დაქირავებით დასაქმებულთა საშუალო თვიური ნომინალური ხელფასი/,
  /პირდაპირი უცხოური ინვესტიცი/,
  /^სამრეწველო პროდუქციის მწარმოებელთა ფასების ინდექსი/
];
const GEOSTAT_EXCLUDED_PATTERNS = [
  /BPM6-ის კლასიფიკაცი/,
  /აქტივები და პასივები/,
  /დანახარჯების და შემოსავლების მიხედვით/
];
const NBG_POLICY_EVENTS_2026 = [
  '2026-09-09',
  '2026-10-21',
  '2026-12-16'
];

const cache = new Map();

function formatDate(date) {
    return date.toISOString().split('T')[0];
}

function formatTbilisiDate(date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tbilisi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date);
}

function addDays(date, days) {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function parseDateParam(value) {
  const raw = String(value || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : '';
}

function normalizeCountries(value) {
  const raw = Array.isArray(value) ? value : String(value || '').split(',');
  const selected = raw
    .map(item => String(item || '').trim().toUpperCase())
    .filter(code => ALL_COUNTRIES.includes(code));
  const unique = [...new Set(selected)];
  return unique.length ? unique.sort((a, b) => COUNTRY_ORDER[a] - COUNTRY_ORDER[b]) : [...ALL_COUNTRIES];
}

function normalizeDateRange({ from, to, days }) {
  const today = tbilisiDateOnly();
  const fallbackTo = formatTbilisiDate(addDays(new Date(), Math.max(1, Math.min(Number(days) || 14, 90))));
  const fromDate = parseDateParam(from) || today;
  const toDate = parseDateParam(to) || fallbackTo;
  const futureFrom = fromDate < today ? today : fromDate;
  return toDate < futureFrom
    ? { fromDate: futureFrom, toDate: futureFrom }
    : { fromDate: futureFrom, toDate };
}

function isDateInRange(localDate, fromDate, toDate) {
  return localDate >= fromDate && localDate <= toDate;
}

function normalizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function tbilisiDateOnly(date = new Date()) {
  return formatTbilisiDate(date);
}

function parseEventTime(value) {
  const raw = normalizeText(value);
  if (!raw) return null;

  const normalized = raw
    .replace(/\//g, '-')
    .replace(' ', 'T');
  const withSeconds = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(normalized)
    ? `${normalized}:00`
    : normalized;
  const date = new Date(withSeconds);
  return Number.isNaN(date.getTime()) ? null : date;
}

function importanceFromRow($, row) {
  const text = normalizeText($(row).find('.sentiment').attr('title') || $(row).find('[title*="Volatility"]').attr('title'));
  if (text) return text;
  const icons = $(row).find('.grayFullBullishIcon, .redFullBullishIcon, .orangeFullBullishIcon').length;
  return icons ? `${icons}/3` : '';
}

function isHighImpactRow($, row) {
  const importance = importanceFromRow($, row).toLowerCase();
  if (importance.includes('high')) return true;
  const fullIcons = $(row).find('.grayFullBullishIcon, .redFullBullishIcon, .orangeFullBullishIcon').length;
  return fullIcons >= 3;
}

function parseCalendarRows(html, { countries = ALL_COUNTRIES, fromDate = tbilisiDateOnly(), toDate = formatTbilisiDate(addDays(new Date(), 14)) } = {}) {
  const $ = cheerio.load(`<table>${html || ''}</table>`);
  const rows = [];

  $('tr.js-event-item, tr[data-event-datetime]').each((_, row) => {
    const countryId = String($(row).attr('data-country-id') || '').trim();
    const countryTitle = normalizeText($(row).find('.flagCur span[title]').attr('title')).toLowerCase();
    const country = COUNTRY_BY_ID[countryId] || COUNTRY_BY_TITLE[countryTitle];
    if (!country) return;
    if (!countries.includes(country)) return;
    if (!isHighImpactRow($, row)) return;

    const eventDate = parseEventTime($(row).attr('data-event-datetime') || $(row).find('.first.left.time').text());
    if (eventDate && !isDateInRange(formatTbilisiDate(eventDate), fromDate, toDate)) return;

    const title = normalizeText($(row).find('.event a').text() || $(row).find('.event').text());
    if (!title) return;

    rows.push({
      id: normalizeText($(row).attr('id') || `${country}-${eventDate?.toISOString() || title}`),
      country,
      countryName: { US: 'United States', EU: 'Euro Zone', UK: 'United Kingdom' }[country] || country,
      dateTime: eventDate ? eventDate.toISOString() : '',
      time: normalizeText($(row).find('.time').first().text()),
      event: title,
      importance: importanceFromRow($, row),
      actual: normalizeText($(row).find('.act').text()),
      forecast: normalizeText($(row).find('.fore').text()),
      previous: normalizeText($(row).find('.prev').text())
    });
  });

  return sortEvents(rows);
}

function sortEvents(rows) {
  return rows.sort((a, b) => {
    const countryDiff = (COUNTRY_ORDER[a.country] ?? 99) - (COUNTRY_ORDER[b.country] ?? 99);
    if (countryDiff) return countryDiff;
    const at = a.dateTime ? new Date(a.dateTime).getTime() : 0;
    const bt = b.dateTime ? new Date(b.dateTime).getTime() : 0;
    return at - bt;
  });
}

async function fetchInvestingEvents({ countries, fromDate, toDate }) {
  const foreignCountryIds = countries
    .filter(country => COUNTRY_IDS[country])
    .map(country => COUNTRY_IDS[country]);
  if (!foreignCountryIds.length) return [];

  const params = new URLSearchParams();
  foreignCountryIds.forEach(id => params.append('country[]', id));
  params.set('dateFrom', fromDate);
  params.set('dateTo', toDate);
  params.set('timeZone', '18');
  params.set('timeFilter', 'timeRemain');
  params.set('currentTab', 'custom');
  params.set('limit_from', '0');

  const response = await axios.post(INVESTING_CALENDAR_URL, params.toString(), {
    timeout: 20000,
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
      Accept: 'application/json, text/javascript, */*; q=0.01',
      'Accept-Language': 'en-US,en;q=0.9',
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest',
      Origin: 'https://www.investing.com',
      Referer: 'https://www.investing.com/economic-calendar/'
    }
  });

  const html = response.data?.data || response.data?.html || response.data;
  return parseCalendarRows(html, { countries, fromDate, toDate });
}

function parseGeostatCalendar(html, { fromDate = tbilisiDateOnly(), toDate = formatTbilisiDate(addDays(new Date(), 14)), countries = ALL_COUNTRIES } = {}) {
  if (!countries.includes('GE')) return [];

  const $ = cheerio.load(html || '');
  const yearText = $('select#year option[selected], select#year option:selected').first().text();
  const year = Number((yearText.match(/\d{4}/) || [new Date().getFullYear()])[0]);
  const events = [];

  $('.calendar-section-table h4').each((_, heading) => {
    const monthName = normalizeText($(heading).text());
    const monthIndex = GEORGIAN_MONTHS[monthName];
    if (!Number.isInteger(monthIndex)) return;

    $(heading).next('table').find('tbody tr').each((__, row) => {
      const day = Number(normalizeText($(row).find('td#date').first().text()));
      if (!day) return;
      const title = normalizeText($(row).find('td').eq(1).text());
      if (!GEOSTAT_IMPORTANT_PATTERNS.some(pattern => pattern.test(title))) return;
      if (GEOSTAT_EXCLUDED_PATTERNS.some(pattern => pattern.test(title))) return;

      const date = new Date(Date.UTC(year, monthIndex, day, 5, 0, 0));
      const localDate = formatTbilisiDate(date);
      if (!isDateInRange(localDate, fromDate, toDate)) return;
      const href = $(row).find('a[href]').first().attr('href') || '';

      events.push({
        id: `geostat-${localDate}-${events.length}`,
        country: 'GE',
        countryName: 'საქართველო',
        dateTime: date.toISOString(),
        time: '09:00',
        event: title,
        importance: 'High',
        actual: '',
        forecast: '',
        previous: '',
        source: 'geostat.ge',
        url: href
      });
    });
  });

  return events;
}

async function fetchGeostatEvents(options) {
  const response = await axios.get(GEOSTAT_CALENDAR_URL, {
    timeout: 20000,
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
      'Accept-Language': 'ka-GE,ka;q=0.9,en-US;q=0.8,en;q=0.7'
    }
  });
  return parseGeostatCalendar(response.data, options);
}

function getNbgPolicyEvents({ fromDate, toDate, countries }) {
  if (!countries.includes('GE')) return [];
  return NBG_POLICY_EVENTS_2026
    .filter(date => isDateInRange(date, fromDate, toDate))
    .map(date => ({
      id: `nbg-policy-rate-${date}`,
      country: 'GE',
      countryName: 'საქართველო',
      dateTime: new Date(`${date}T08:00:00+04:00`).toISOString(),
      time: '12:00',
      event: 'მონეტარული პოლიტიკის კომიტეტის სხდომა / რეფინანსირების განაკვეთის გადაწყვეტილება',
      importance: 'High',
      actual: '',
      forecast: '',
      previous: '',
      source: 'nbg.gov.ge',
      url: 'https://nbg.gov.ge/en/monetary-policy/committee-meeting-calendar'
    }));
}

async function fetchEconomicCalendar({ days = 14, force = false, countries, from, to } = {}) {
  const now = Date.now();
  const selectedCountries = normalizeCountries(countries);
  const { fromDate, toDate } = normalizeDateRange({ from, to, days });
  const cacheKey = JSON.stringify({ countries: selectedCountries, fromDate, toDate });
  const cached = cache.get(cacheKey);
  if (!force && cached?.payload && cached.expiresAt > now) return cached.payload;

  const [investingResult, geostatResult] = await Promise.allSettled([
    fetchInvestingEvents({ countries: selectedCountries, fromDate, toDate }),
    fetchGeostatEvents({ countries: selectedCountries, fromDate, toDate })
  ]);
  const errors = [];
  if (investingResult.status === 'rejected') errors.push(`investing.com: ${investingResult.reason?.message || 'failed'}`);
  if (geostatResult.status === 'rejected') errors.push(`geostat.ge: ${geostatResult.reason?.message || 'failed'}`);

  const events = [
    ...getNbgPolicyEvents({ countries: selectedCountries, fromDate, toDate }),
    ...(geostatResult.status === 'fulfilled' ? geostatResult.value : []),
    ...(investingResult.status === 'fulfilled' ? investingResult.value : [])
  ];
  const payload = {
    source: 'investing.com, geostat.ge, nbg.gov.ge',
    countries: selectedCountries,
    from: fromDate,
    to: toDate,
    fetchedAt: new Date().toISOString(),
    errors,
    events: sortEvents(events)
  };

  cache.set(cacheKey, { expiresAt: now + CACHE_TTL_MS, payload });
  return payload;
}

module.exports = {
  fetchEconomicCalendar,
  parseGeostatCalendar,
  parseCalendarRows
};
