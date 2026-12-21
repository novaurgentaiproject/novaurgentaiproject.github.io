// Web search for ongoing and past events — free sources that answer straight from
// the browser, with no keys, no server and no cost:
//   • Wikipedia's Current events portal: a day-by-day log of world news since the
//     1990s, where every item links to the news reports it is based on (Reuters,
//     AP, BBC, Al Jazeera…). It covers major events, not local or minor stories.
//   • Wikipedia articles, which editors keep up to date as events unfold.
// Claude decides when to search (the web_search and read_article tools below);
// the on-device engine and AI Mode call the same search directly.
import { getJSON, wikiUrl } from '../engines/knowledge.js';
import { settings } from '../state.js';
import { truncate } from '../util.js';

const WIKI = 'https://en.wikipedia.org';
const API = `${WIKI}/w/api.php`;
const PORTAL = 'Portal:Current events/';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export const webSearchOn = () => !!settings.liveData && settings.webSearch !== false;

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------
// (Phones and iPads type curly apostrophes: "what’s" is read as "what's".)
const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\u2018\u2019\u02bc]/g, "'").toLowerCase()
  .replace(/\bu\.s\.(?:a\.)?/g, 'united states').replace(/\bu\.k\./g, 'united kingdom');

// Question words, filler and "news" words in English and Spanish: they say *that*
// someone wants news, not *what* the news is about.
const STOP = new Set(`a an the and or but nor of to in on at by for from with about as into onto over under after before during since until between against
is are was were be been being am do does did done doing have has had having will would can could should may might must shall
what whats which who whom whose when where why how this that these those there theres here it its i me my mine we our ours you your yours
he him his she her hers they them their theirs one ones some any all more most much many such very really just also still even only
please tell show give find search look lookup know let get got say said explain summarize summary describe
new news latest recent recently today todays tonight yesterday yesterdays tomorrow current currently now right lately so far
happening happened happen happens going ongoing occur occurred update updates updated info information details
event events story stories headline headlines breaking top things thing anything something
week weeks month months year years day days time times past last next ago
y e o u el la lo los las le les de del al en un una unos unas por para con sin sobre entre hasta desde
que como cuando donde quien quienes cual cuales cuanto es son fue fueron era ser estar esta este esto estos estas estan
hay ha han hubo me mi mis te tu tus se su sus nos nuestro nuestra
noticias noticia hoy ayer manana actual actuales actualidad ultimas ultimos ultima ultimo reciente recientes
paso pasa pasando pasado sucedio sucede ocurrio ocurre dime cuentame busca buscar saber informacion semana mes ano anos dia dias`.split(/\s+/));

/** Search words for a query: names, places and topics, lower-cased without accents. */
export function queryTerms(query) {
  const q = String(query || '')
    .replace(/\bU\.?S\.?A?\.?(?=[\s,?!]|$)/g, 'United States').replace(/\bU\.?K\.?(?=[\s,?!]|$)/g, 'United Kingdom')
    .replace(/\bE\.?U\.?(?=[\s,?!]|$)/g, 'European Union').replace(/\bU\.?N\.?(?=[\s,?!]|$)/g, 'United Nations');
  const out = [];
  for (let w of fold(q).match(/[a-z0-9][a-z0-9'’-]*/g) || []) {
    w = w.replace(/['’]s$/, '').replace(/['’-]+$/, '');
    if (w.length < 2 || STOP.has(w) || /^\d{1,2}$/.test(w) || out.includes(w)) continue;
    out.push(w);
  }
  return out.slice(0, 8);
}

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Counts how many of the terms appear in a text (plurals and longer forms count). */
function matcher(terms) {
  const res = terms.map((t) => {
    const stem = t.length > 5 && /[^s]s$/.test(t) ? t.slice(0, -1) : t;
    return new RegExp(`(?:^|[^a-z0-9])${escRe(stem)}${stem.length >= 4 ? '[a-z0-9]*' : ''}(?![a-z0-9])`);
  });
  return (text) => { const h = fold(text); return res.reduce((n, re) => n + (re.test(h) ? 1 : 0), 0); };
}

// A few cheap signals that a question is about news or events, for the on-device
// engine and AI Mode (Claude decides for itself).
// (Matched against text without accents.)
const NEWS_RE = /\b(news|headlines?|breaking|latest|current events?|what'?s (?:going on|happening|new)|happening (?:now|today|in|with)|ongoing|right now|this (?:week|month)|today'?s|yesterday|recent(?:ly)?|update on|updates? (?:on|about)|what happened|noticias|actualidad|hoy|que (?:paso|esta pasando|hay de nuevo)|ultimas)\b/i;
const EVENT_RE = /\b(wars?|elections?|vote|protests?|attacks?|earthquakes?|hurricanes?|typhoons?|storms?|floods?|wildfires?|crisis|ceasefire|killed|shooting|bombing|summit|scandal|verdict|trial|resign\w*|died|death of|coup|strikes?|sanctions|tariffs?|olympics|world cup|super bowl|champions league|finals?|playoffs?|grand prix|won|wins?|winners?|champions?|inaugurat\w*|launch(?:ed)?|guerra|elecciones|protestas|terremoto|huracan|murio|gano)\b/i;
export function needsWeb(text) {
  const t = fold(text);
  if (NEWS_RE.test(t)) return true;
  if (EVENT_RE.test(t) && /\b(19[5-9]\d|20\d\d)\b/.test(t)) return true;
  return /\bwho (?:won|is winning|is leading|leads|will face)\b/i.test(t);
}

// ---------------------------------------------------------------------------
// Wikipedia's Current events portal
// ---------------------------------------------------------------------------
const iso = (d) => d.toISOString().slice(0, 10);
const dayTitle = (d) => `${PORTAL}${d.getUTCFullYear()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
function titleDate(title) {
  const m = /^Portal:Current events\/(\d{4}) ([A-Z][a-z]+) (\d{1,2})$/.exec(title || '');
  const mo = m ? MONTHS.indexOf(m[2]) : -1;
  return mo < 0 ? '' : `${m[1]}-${String(mo + 1).padStart(2, '0')}-${m[3].padStart(2, '0')}`;
}
const pageUrl = (title) => wikiUrl(title).replace(/%2F/g, '/').replace(/%3A/g, ':');
const lastDays = (n) => Array.from({ length: n }, (_, i) => dayTitle(new Date(Date.now() - i * 864e5)));
// The newest pages change during the day: ask again after ten minutes.
const fresh = () => `&requestid=${Math.floor(Date.now() / 600e3)}`;

/** "2024" → "2024", "2024-07" → "2024 July", anything else → "" (newest first). */
function periodPrefix(period) {
  const m = /^(\d{4})(?:-(\d{1,2}))?$/.exec(String(period || '').trim());
  if (!m || +m[1] < 1990) return '';
  return m[2] && +m[2] >= 1 && +m[2] <= 12 ? `${m[1]} ${MONTHS[+m[2] - 1]}` : m[1];
}

/** Plain text from a line of wikitext. */
function wikiText(s) {
  let t = String(s || '')
    .replace(/\[\[(?:File|Image):[^\]]*\]\]/gi, '')
    .replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, '$2')
    .replace(/\[\[([^\]]*)\]\]/g, '$1');
  for (let i = 0; i < 4 && t.includes('{{'); i++) t = t.replace(/\{\{([^{}]*)\}\}/g, (m, inner) => template(inner));
  return t.replace(/'{2,}/g, '').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;|&#160;/g, ' ').replace(/&ndash;/g, '–').replace(/&mdash;/g, '—').replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'").replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').replace(/\s+([,.;:])/g, '$1').trim();
}
// The visible text of the few templates that turn up inside news items.
function template(inner) {
  const parts = inner.split('|').map((p) => p.trim());
  const name = parts[0].toLowerCase();
  const pos = parts.slice(1).filter((p) => !/^[\w -]+=/.test(p));
  if (/^(nowrap|nobr|small|em|strong|abbr|sic)$/.test(name)) return pos[0] || '';
  if (/^(lang|transl|lang-\w+)$/.test(name)) return name.startsWith('lang-') ? pos[0] || '' : pos[1] || pos[0] || '';
  if (/^(ill|interlanguage link)$/.test(name)) return pos[0] || '';
  if (/^(convert|cvt)$/.test(name)) return pos.slice(0, 2).join(' ');
  if (/^(us\$|usd)$/.test(name)) return `US$${pos[0] || ''}`;
  return '';
}

// Link targets name things fully ("[[Tripoli, Lebanon|Tripoli]]"), which helps matching.
const targets = (s) => [...s.matchAll(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g)].map((x) => x[1].trim()).filter((t) => !/^(File|Image|Category):/i.test(t));

/**
 * The news items of one day of the portal, as { date, category, context: [the
 * stories it belongs to], text, links: [{ url, name }], topics: [linked pages], page }.
 */
export function parseDay(wikitext, date, page = '') {
  let body = String(wikitext || '');
  const start = body.indexOf('<!-- All news items below this line -->');
  if (start >= 0) body = body.slice(start);
  body = body.replace(/<!--[\s\S]*?-->/g, '').replace(/<ref[^>]*\/>/gi, '').replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '');
  const events = [];
  const context = [];
  const linked = [];
  let category = '';
  for (const raw of body.split('\n')) {
    const line = raw.trim();
    if (!line || /^(\{\{|\}\}|\|)/.test(line)) continue;
    const cat = /^'''(.+?)'''\s*$/.exec(line) || /^;\s*(.+)$/.exec(line);
    if (cat) { category = wikiText(cat[1]); context.length = 0; linked.length = 0; continue; }
    const m = /^(\*+)\s*(.*)$/.exec(line);
    if (!m) continue;
    const depth = m[1].length;
    context.length = Math.min(context.length, depth - 1);
    linked.length = context.length;
    const links = [...m[2].matchAll(/\[(https?:\/\/[^\s\]]+)\s+([^\]]+)\]/g)]
      .map((x) => ({ url: x[1], name: wikiText(x[2]).replace(/^\(\s*|\s*\)$/g, '') }));
    const text = wikiText(m[2].replace(/\[https?:\/\/[^\]]*\]/g, ''));
    if (!text) continue;
    // "*[[2026 Lebanon war]]" names the story the items below it belong to.
    if (!links.length && text.length < 90 && !/[.!?]$/.test(text)) { context[depth - 1] = text; linked[depth - 1] = targets(m[2]); continue; }
    const topics = [...new Set([...linked.slice(0, depth - 1).flat().filter(Boolean), ...targets(m[2])])];
    events.push({ date, category, context: context.slice(0, depth - 1).filter(Boolean), text, links: links.slice(0, 3), topics, page });
  }
  return events;
}

/** Days of the portal that mention every search word, newest first (or most relevant, for a period). */
async function searchDays(words, { period = '', limit = 7, signal } = {}) {
  if (!words.length) return [];
  const pre = periodPrefix(period);
  const q = `${words.join(' ')} prefix:${PORTAL}${pre}`;
  const url = `${API}?action=query&list=search&srsearch=${encodeURIComponent(q)}&srnamespace=100&srlimit=${limit}&srprop=timestamp`
    + `&srsort=${pre ? 'relevance' : 'create_timestamp_desc'}&format=json&formatversion=2&origin=*${pre ? '' : fresh()}`;
  const j = await getJSON(url, signal);
  return (j.query?.search || []).map((r) => r.title).filter(titleDate);
}

async function readDays(titles, { signal, recent = true } = {}) {
  if (!titles.length) return [];
  const url = `${API}?action=query&prop=revisions&rvprop=content&rvslots=main&titles=${encodeURIComponent(titles.slice(0, 20).join('|'))}`
    + `&format=json&formatversion=2&origin=*${recent ? fresh() : ''}`;
  const j = await getJSON(url, signal);
  const events = [];
  for (const p of j.query?.pages || []) {
    const text = p.revisions?.[0]?.slots?.main?.content;
    if (!p.missing && text) events.push(...parseDay(text, titleDate(p.title), p.title));
  }
  return events;
}

// Newest day first; within a day, take turns between categories so one big story
// doesn't crowd out everything else.
function spread(events, limit) {
  const byDay = new Map();
  for (const e of events) { if (!byDay.has(e.date)) byDay.set(e.date, []); byDay.get(e.date).push(e); }
  const out = [];
  for (const day of [...byDay.keys()].sort().reverse()) {
    const cats = new Map();
    for (const e of byDay.get(day)) { if (!cats.has(e.category)) cats.set(e.category, []); cats.get(e.category).push(e); }
    const queues = [...cats.values()];
    for (let i = 0; out.length < limit && queues.some((q) => i < q.length); i++) {
      for (const q of queues) if (q[i] && out.length < limit) out.push(q[i]);
    }
    if (out.length >= limit) break;
  }
  return out;
}

/** No topic left once the news words are gone: "news", "world headlines"… */
const isHeadlines = (terms) => terms.every((t) => /^(world|international|global|worldwide|mundo|mundial|internacional)$/.test(t));

/**
 * News items about a topic from the Current events portal: the newest first, or
 * the most relevant ones from a period ("2024", "2024-07"). An empty topic (just
 * "news", "headlines"…) gives the top stories of the last couple of days.
 */
export async function searchNews(query, { period = '', limit = 8, signal } = {}) {
  const terms = queryTerms(query);
  const pre = periodPrefix(period);
  if (isHeadlines(terms)) {
    return spread(await readDays(lastDays(3), { signal }), limit).map((e) => ({ ...e, strong: false }));
  }
  let titles = await searchDays(terms, { period, signal });
  if (!titles.length && terms.length > 2) {
    // No day mentions all of them: try the two most specific words.
    const two = [...terms].sort((a, b) => b.length - a.length).slice(0, 2);
    titles = await searchDays(two, { period, signal });
  }
  if (!titles.length && !pre) titles = lastDays(7);
  const events = await readDays(titles.slice(0, 7), { signal, recent: !pre });
  const score = matcher(terms);
  const need = terms.length <= 2 ? terms.length : Math.ceil(terms.length * 0.6);
  const seen = new Set();
  const hits = [];
  for (const e of events) {
    const s = score(`${e.category} ${e.context.join(' ')} ${e.topics.join(' ')} ${e.text}`);
    if (s >= need && !seen.has(e.text)) { seen.add(e.text); hits.push({ ...e, score: s, strong: s === terms.length }); }
  }
  hits.sort((a, b) => (pre ? b.score - a.score : 0) || b.date.localeCompare(a.date) || b.score - a.score);
  return hits.slice(0, limit);
}

// ---------------------------------------------------------------------------
// Wikipedia articles
// ---------------------------------------------------------------------------
/** Articles about a query with their intros and when they were last edited. */
export async function searchArticles(query, { n = 3, signal } = {}) {
  const k = n + 3;
  const url = `${API}?action=query&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrlimit=${k}&gsrnamespace=0`
    + `&prop=extracts|info|pageimages|description|revisions&rvprop=timestamp&exintro=1&explaintext=1&exlimit=${k}&exchars=1500`
    + `&inprop=url&piprop=thumbnail&pithumbsize=320&redirects=1&format=json&formatversion=2&origin=*`;
  const j = await getJSON(url, signal);
  return (j.query?.pages || [])
    .filter((p) => !p.missing && p.extract && !/may (also )?refer to/i.test(p.extract) && !/disambiguation/i.test(p.description || ''))
    .sort((a, b) => (a.index ?? 99) - (b.index ?? 99))
    .slice(0, n)
    .map((p) => ({
      title: p.title,
      url: p.fullurl || wikiUrl(p.title),
      extract: p.extract.trim(),
      description: p.description || '',
      thumb: p.thumbnail?.source || null,
      updated: (p.revisions?.[0]?.timestamp || '').slice(0, 10),
    }));
}

/** News and articles together. Throws only when every source failed. */
export async function webSearch(query, { period = '', news = 8, articles = 3, signal } = {}) {
  const pre = periodPrefix(period);
  const [n, a] = await Promise.allSettled([
    searchNews(query, { period, limit: news, signal }),
    articles ? searchArticles(pre && !/\b(19|20)\d\d\b/.test(query) ? `${query} ${pre.slice(0, 4)}` : query, { n: articles, signal }) : Promise.resolve([]),
  ]);
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  if (n.status === 'rejected' && a.status === 'rejected') throw n.reason;
  return { news: n.status === 'fulfilled' ? n.value : [], articles: a.status === 'fulfilled' ? a.value : [] };
}

// ---------------------------------------------------------------------------
// Sources (the numbered cards and [n] citations)
// ---------------------------------------------------------------------------
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const where = (e) => [e.category, ...e.context].filter(Boolean).join(' › ');

export function newsSource(e) {
  const link = e.links[0];
  return {
    kind: 'news',
    title: truncate(e.text, 120),
    url: link?.url || pageUrl(e.page),
    snippet: e.text,
    site: link ? hostOf(link.url) : 'en.wikipedia.org',
    date: e.date,
    text: `${e.date} · ${where(e)}: ${e.text}${e.links.length ? ` (${e.links.map((l) => l.name).join('; ')})` : ''}`,
  };
}

export function articleSource(p) {
  return { title: p.title, url: p.url, snippet: truncate(p.extract.replace(/\s+/g, ' '), 220), site: 'en.wikipedia.org', thumb: p.thumb, date: p.updated, text: p.extract };
}

const niceDate = (d, withYear) => {
  const t = new Date(`${d}T12:00:00Z`);
  return Number.isNaN(+t) ? d : t.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC' });
};

// ---------------------------------------------------------------------------
// Claude tools
// ---------------------------------------------------------------------------
// Inputs are a few words long, so they arrive whole even without eager input
// streaming; they're still checked before anything runs.
export const WEB_TOOLS = [
  {
    name: 'web_search',
    description: "Search the web for news and events, ongoing or past, and for facts that may have changed since your training. Searches Wikipedia's day-by-day world news log (major events by date, each linked to the original news reports) and Wikipedia articles. Call it whenever the user asks about the news, what is happening, recent or upcoming events, elections, conflicts, disasters, sports results, who currently holds a job or title, or a past event you are not sure about. Don't call it for timeless knowledge, coding, math, writing or casual chat. Results are numbered for citation.",
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'A few keywords in English: names, places and topics, e.g. "Hurricane Melissa Jamaica" or "Bangladesh protests". Leave out words like "news" or "latest". Use "headlines" for the top stories of the last few days.' },
        period: { type: 'string', description: 'Optional. Leave it out for the newest results first. For past events, a year ("2024") or a month ("2024-07").' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_article',
    description: 'Read a Wikipedia article in full when search results are too brief, for example for the background, timeline or latest developments of an event. Long articles are cut short; to read a later part, pass the title of a section from the contents list.',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'The article title, as given in the search results, e.g. "2026 Lebanon war".' },
        section: { type: 'string', description: "Optional. A section title from the article's contents list." },
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
];

export const WEB_GUIDE = (date) => `WEB SEARCH: You can look things up with web_search (Wikipedia's day-by-day world news log, where each item links to the original news reports, plus Wikipedia articles) and read_article (a full Wikipedia article). Your knowledge stops at your training cutoff and today is ${date}, so search before answering about news, current or ongoing events, recent or upcoming dates, who currently holds a position, latest results or releases, or past events you're unsure of. Don't search for timeless knowledge, coding, math, writing or casual chat. There's no need to announce a search; just make it. Use short English keyword queries; for past events, set period to the year or month. Results are numbered: cite the ones you use inline as [n] right after the sentence they support, using only numbers from the results. Give dates for time-sensitive facts ("as of December 20"). If the results don't cover the question, say so briefly and answer from what you know, noting it may be out of date. The news log covers major world events; very local or minor stories, live scores and prices may be missing.`;

const MAX_ARTICLE_CHARS = 12000;
const SKIP_SECTIONS = /^(See also|References|External links|Further reading|Notes|Bibliography|Sources|Citations|Footnotes|Gallery)$/i;

/** A whole article as sections, keeping headings that only hold sub-sections. */
async function readArticle(title, { signal } = {}) {
  const url = `${API}?action=query&prop=extracts|pageimages|description|info&explaintext=1&exsectionformat=wiki&piprop=thumbnail&pithumbsize=320`
    + `&inprop=url&redirects=1&titles=${encodeURIComponent(title)}&format=json&formatversion=2&origin=*`;
  const j = await getJSON(url, signal);
  const p = j.query?.pages?.[0];
  if (!p || p.missing || p.invalid || !p.extract) return null;
  const sections = [{ title: 'Overview', level: 1, text: '' }];
  for (const line of p.extract.split('\n')) {
    const h = /^(={2,5})\s*(.+?)\s*\1\s*$/.exec(line);
    if (h) sections.push({ title: h[2], level: h[1].length, text: '' });
    else sections[sections.length - 1].text += `${line}\n`;
  }
  const kept = [];
  let skipLevel = 0;
  for (const sec of sections) {
    if (skipLevel && sec.level > skipLevel) continue;
    skipLevel = SKIP_SECTIONS.test(sec.title) ? sec.level : 0;
    if (!skipLevel) kept.push({ ...sec, text: sec.text.trim() });
  }
  return { title: p.title, url: p.fullurl || wikiUrl(p.title), description: p.description || '', thumb: p.thumbnail?.source || null, sections: kept };
}
const MAX_CALLS_PER_REPLY = 8;
const PERIOD = /^(?:latest|newest|recent|\d{4}(?:-\d{1,2})?)$/i;

/**
 * Runs Claude's web tool calls for one reply and keeps the numbered sources, so
 * citations stay the same across several searches. `sources` are ones the reply
 * already has (AI Mode, research); new results are numbered after them.
 */
export function webSession({ signal, sources = [], onStep = () => {}, update = () => {} } = {}) {
  const list = sources.map((s) => ({ ...s }));
  let calls = 0;
  const cite = (s) => {
    let i = list.findIndex((x) => x.url === s.url);
    if (i < 0) { list.push(s); i = list.length - 1; }
    return i + 1;
  };
  const step = (text) => { const st = { text, state: 'active' }; onStep(st); update(); return st; };
  const fail = (id, message) => ({ type: 'tool_result', tool_use_id: id, is_error: true, content: message });

  async function search(input) {
    const query = input.query.trim().slice(0, 200);
    const period = typeof input.period === 'string' && PERIOD.test(input.period.trim()) && /\d/.test(input.period) ? input.period.trim() : '';
    const st = step(`Searching the web for “${truncate(query, 60)}”${period ? ` (${period})` : ''}`);
    try {
      const { news, articles } = await webSearch(query, { period, signal });
      const total = news.length + articles.length;
      st.text = `Searched “${truncate(query, 60)}”${period ? ` (${period})` : ''} · ${total ? `${total} result${total === 1 ? '' : 's'}` : 'nothing found'}`;
      if (!total) {
        return `No results for "${query}"${period ? ` in ${period}` : ''} in Wikipedia's news log or articles. Try other keywords (names, places), a period such as "2024", or answer from your own knowledge and say it may be out of date.`;
      }
      const lines = [`Results for "${query}"${period ? ` (${period})` : ' (newest first)'}. Today is ${iso(new Date())} (UTC).`];
      if (news.length) {
        lines.push('', "News — from Wikipedia's daily news log; the original reports are named in parentheses:");
        for (const e of news) { const s = newsSource(e); lines.push(`[${cite(s)}] ${s.text}`); }
      }
      if (articles.length) {
        lines.push('', 'Wikipedia articles:');
        for (const p of articles) lines.push(`[${cite(articleSource(p))}] ${p.title}${p.updated ? ` (last edited ${p.updated})` : ''}: ${truncate(p.extract.replace(/\s+/g, ' '), 700)}`);
      }
      lines.push('', 'Cite results as [n]. read_article gives the full text of an article.');
      return lines.join('\n');
    } finally {
      st.state = 'done';
      update();
    }
  }

  async function read(input) {
    const title = input.title.trim().slice(0, 300);
    const want = typeof input.section === 'string' ? input.section.trim().toLowerCase() : '';
    const st = step(`Reading “${truncate(title, 60)}”`);
    try {
      const art = await readArticle(title, { signal });
      if (!art) { st.text = `Couldn't find “${truncate(title, 60)}”`; return null; }
      st.text = `Read “${truncate(art.title, 60)}” on Wikipedia`;
      const n = cite({ title: art.title, url: art.url, snippet: truncate(art.sections[0]?.text.replace(/\s+/g, ' ') || art.description, 220), site: 'en.wikipedia.org', thumb: art.thumb, text: art.sections[0]?.text || '' });
      let secs = art.sections;
      if (want) {
        let i = secs.findIndex((s) => s.title.toLowerCase() === want);
        if (i < 0) i = secs.findIndex((s) => s.title.toLowerCase().includes(want));
        if (i >= 0) {
          let end = i + 1;
          while (end < secs.length && secs[end].level > secs[i].level) end++;
          secs = secs.slice(i, end);
        }
      }
      let body = secs.map((s) => (s.title === 'Overview' ? s.text : `${'#'.repeat(Math.min(s.level, 4))} ${s.title}${s.text ? `\n${s.text}` : ''}`)).join('\n\n');
      const cut = body.length > MAX_ARTICLE_CHARS;
      if (cut) body = `${body.slice(0, MAX_ARTICLE_CHARS)}\n…[cut — pass a section title to read further]`;
      return `[${n}] ${art.title} — ${art.url}\nContents: ${art.sections.map((s) => s.title).join('; ')}\n\n${body}`;
    } finally {
      st.state = 'done';
      update();
    }
  }

  return {
    /** The sources so far, as cards (without the text sent to Claude). */
    cards: () => list.map(({ text, ...s }) => s),
    /** One tool_use block in, one tool_result block out. */
    async run(call) {
      const input = call.input && typeof call.input === 'object' ? call.input : {};
      if (++calls > MAX_CALLS_PER_REPLY) return fail(call.id, 'Search limit reached for this reply. Answer with what you have.');
      try {
        if (call.name === 'web_search') {
          if (typeof input.query !== 'string' || !input.query.trim()) return fail(call.id, JSON.stringify({ INVALID_INPUT: 'query must be a non-empty string', received: input }));
          return { type: 'tool_result', tool_use_id: call.id, content: await search(input) };
        }
        if (call.name === 'read_article') {
          if (typeof input.title !== 'string' || !input.title.trim()) return fail(call.id, JSON.stringify({ INVALID_INPUT: 'title must be a non-empty string', received: input }));
          const text = await read(input);
          return text ? { type: 'tool_result', tool_use_id: call.id, content: text } : fail(call.id, `No Wikipedia article is titled "${input.title}". Use a title from the search results.`);
        }
        return fail(call.id, `Unknown tool: ${call.name}`);
      } catch (e) {
        if (e?.name === 'AbortError') throw e;
        return fail(call.id, `The search service couldn't be reached (${e?.message || 'error'}). Answer from your own knowledge and say it may be out of date.`);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// On-device answer: a news digest with links to the reports
// ---------------------------------------------------------------------------
/** "What's the latest on the protests in Lebanon?" → "the protests in Lebanon". */
export function newsTopic(query) {
  const t = String(query || '').replace(/[\u2018\u2019\u02bc]/g, "'").replace(/[?!¿¡.]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(?:hey|ok|okay|so|please)\b[, ]*/i, '')
    .replace(/^(?:who (?:won|is winning|leads|is leading)|what(?: happened|(?:'?s| is) happening|(?:'?s| is) going on)(?: (?:in|at|to|with|during|on))?)\s+/i, '')
    .replace(/^(?:what'?s|what is|what are|tell me|give me|show me|any|is there any|are there any|do you have any|can you (?:tell|give|show) me|search(?: for)?|find|look up)\s+/i, '')
    .replace(/^(?:the\s+)?(?:latest|recent|current|breaking|new|top)?\s*(?:news|updates?|headlines|developments|info(?:rmation)?)?\s*(?:on|about|from|for|regarding|in|with)?\s+/i, '')
    .replace(/^(?:a|an)\s+/i, '')
    .replace(/\s+(?:today|right now|now|lately|recently|this week)$/i, '');
  if (t.length >= 3 && t.length <= 70 && !/^(who|what|when|where|why|how|did|does|do|is|are|was|were|will|que|cual|como|donde|cuando|quien|noticias|dime|hay)\b/.test(fold(t))) return t;
  return queryTerms(query).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

export async function newsAnswer(query, { signal } = {}) {
  const now = new Date().getUTCFullYear();
  const yr = /\b(19[9]\d|20\d\d)\b/.exec(query)?.[1];
  const period = yr && +yr < now ? yr : '';
  const { news, articles } = await webSearch(query, { period, news: 6, articles: 1, signal });
  if (!news.length) return null;
  const sources = [];
  const cite = (s) => { sources.push(s); return sources.length; };
  const headlines = isHeadlines(queryTerms(query));
  const withYear = news.some((e) => !e.date.startsWith(String(now)));
  let md;
  if (headlines) {
    const day = news[0].date;
    md = `**Top news · ${niceDate(day, true)}**\n`;
    const cats = new Map();
    for (const e of news) { if (!cats.has(e.category)) cats.set(e.category, []); cats.get(e.category).push(e); }
    for (const [cat, items] of cats) {
      md += `\n### ${cat || 'News'}\n${items.map((e) => `- ${e.date !== day ? `**${niceDate(e.date, withYear)}** — ` : ''}${e.text} [${cite(newsSource(e))}]`).join('\n')}\n`;
    }
  } else {
    const topic = newsTopic(query);
    md = `**${period ? `${topic.charAt(0).toUpperCase() + topic.slice(1)} — news from ${period}` : `Latest on ${topic}`}**\n\n${news.map((e) => `- **${niceDate(e.date, withYear)}** — ${e.text} [${cite(newsSource(e))}]`).join('\n')}`;
    const a = articles[0];
    if (a) {
      const lead = a.extract.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+(?=[A-Z])/).slice(0, 2).join(' ');
      md += `\n\n**Background — ${a.title}:** ${lead} [${cite(articleSource(a))}]`;
    }
  }
  md += `\n\n*From Wikipedia's daily news log — tap a number to open the original report.*`;
  return {
    md,
    steps: [`Searched the news for “${truncate(query, 60)}”`, `Found ${news.length} news item${news.length === 1 ? '' : 's'}${articles.length ? ' and background' : ''}`],
    sources: sources.map(({ text, ...s }) => s),
    followups: headlines ? ['What else happened this week?'] : [`Tell me more about ${newsTopic(query)}`, `Any older news about ${newsTopic(query)}?`],
  };
}
