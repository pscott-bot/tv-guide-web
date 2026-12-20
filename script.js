'use strict';

// Free XMLTV listings for UK and Irish channels, about a week ahead, refreshed several times a day.
const FEED = 'https://raw.githubusercontent.com/dp247/Freeview-EPG/master/epg.xml';

// Saorview channels first, then the UK channels most people in Ireland get.
const DEFAULT_LINEUP = [
  'RTEOne.ie', 'RTE2.ie', 'VirginMediaOne.ie', 'TG4.ie', 'VirginMediaTwo.ie', 'VirginMediaThree.ie',
  'VirginMediaFour.ie', 'RTENews.ie', 'BBCOneNorthernIreland.uk', 'BBCTwoNorthernIreland.uk', 'UTV.uk',
  'Channel4ROI.uk', '5.uk', 'BBCFourHD.uk', 'ITV2.uk', 'E4.ie', 'More4.ie', 'Film4.ie', 'SkyNews.uk', 'BBCNews.uk',
];

// Where to watch each channel in a browser.
const PLAYERS = [
  [/^RTE/, 'RTÉ Player', 'https://www.rte.ie/player/'],
  [/^VirginMedia/, 'Virgin Media Play', 'https://www.virginmediatelevision.ie/player'],
  [/^TG4/, 'TG4 Player', 'https://www.tg4.ie/en/player/'],
  [/^(BBC|CBBC|CBeebies)/, 'BBC iPlayer', 'https://www.bbc.co.uk/iplayer'],
  [/^(ITV|UTV)/, 'ITVX', 'https://www.itv.com/'],
  [/^STV/, 'STV Player', 'https://player.stv.tv/'],
  [/^(Channel4|E4|More4|Film4|4seven)/, 'Channel 4', 'https://www.channel4.com/'],
  [/^5/, 'My5', 'https://www.channel5.com/'],
  [/^SkyNews/, 'Sky News', 'https://news.sky.com/watch-live'],
  [/^S4C/, 'S4C Clic', 'https://www.s4c.cymru/clic/'],
];

// The feed has no genres, but it's built from Sky's public schedule service, which does.
const SKY_CHANNELS = 'https://raw.githubusercontent.com/dp247/Freeview-EPG/master/channels.json';
const SKY_SCHEDULE = (date, sid) => `https://awk.epgsky.com/hawk/linear/schedule/${date}/${sid}`;
const GENRES = [['film', 'Films'], ['news', 'News'], ['documentary', 'Documentaries']];
const GENRE_NAME = { film: 'Film', news: 'News', documentary: 'Documentary' };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY_START_HOUR = 6; // each day's grid runs 06:00 to 06:00
const PX_PER_MIN = 4;
const REMIND_BEFORE = 5 * MINUTE;

const $ = (id) => document.getElementById(id);
const store = {
  get: (k, fallback) => { try { return JSON.parse(localStorage.getItem(k)) ?? fallback; } catch { return fallback; } },
  set: (k, v) => localStorage.setItem(k, JSON.stringify(v)),
};

const state = {
  channels: [],          // every TV channel in the listings
  byId: new Map(),
  programmes: new Map(), // channel id -> programmes sorted by start
  downloadedAt: 0,
  lineup: store.get('tvguide.lineup', DEFAULT_LINEUP),
  saved: store.get('tvguide.saved', []),
  dayStart: 0,           // start of the day shown
  genres: new Map(),     // "channelId@start" -> 'film' | 'news' | 'documentary'
  genre: null,           // genre filter, or null for all
  query: '',             // search text, folded
};

// ---------- Listings ----------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decode(s) {
  return s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENTITIES[e] ?? m;
  });
}

function tag(xml, name) {
  const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`));
  return m ? decode(m[1].trim()) : null;
}

// "20261216223500 +0000" -> epoch ms
function parseTime(s) {
  const m = s.match(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)\s*([+-])(\d\d)(\d\d)/);
  if (!m) return NaN;
  const utc = Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  const offset = (+m[8] * 60 + +m[9]) * MINUTE * (m[7] === '-' ? -1 : 1);
  return utc - offset;
}

function countryOf(id, name) {
  if (id.endsWith('.ie') || /\bROI\b/.test(name)) return 'Ireland';
  if (id.endsWith('.uk')) return 'UK';
  return 'Other';
}

function parse(xml) {
  const channels = [];
  for (const m of xml.matchAll(/<channel id="([^"]+)">([\s\S]*?)<\/channel>/g)) {
    const name = tag(m[2], 'display-name') ?? m[1];
    const logo = (m[2].match(/<icon src="([^"]+)"/) || [])[1] ?? null;
    const radio = (logo && logo.includes('/Radio/')) || /Radio|World Service|RNIB/i.test(name);
    if (!radio) channels.push({ id: m[1], name, logo, country: countryOf(m[1], name) });
  }
  const ids = new Set(channels.map((c) => c.id));
  const programmes = new Map();
  const keepAfter = Date.now() - 6 * HOUR;
  for (const m of xml.matchAll(/<programme channel="([^"]+)" start="([^"]+)" stop="([^"]+)"[^>]*>([\s\S]*?)<\/programme>/g)) {
    if (!ids.has(m[1])) continue;
    const stop = parseTime(m[3]);
    if (!(stop > keepAfter)) continue;
    const body = m[4];
    const p = {
      channelId: m[1],
      start: parseTime(m[2]),
      stop,
      title: tag(body, 'title') ?? 'Untitled',
      desc: tag(body, 'desc'),
      image: (body.match(/<icon src="([^"]+)"/) || [])[1] ?? null,
      episode: (body.match(/<episode-num system="onscreen">([^<]+)</) || [])[1] ?? null,
    };
    if (!programmes.has(p.channelId)) programmes.set(p.channelId, []);
    programmes.get(p.channelId).push(p);
  }
  for (const list of programmes.values()) list.sort((a, b) => a.start - b.start);
  return { channels, programmes };
}

async function load() {
  $('message').textContent = 'Loading TV listings…';
  try {
    const res = await fetch(FEED, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`The listings server replied ${res.status}`);
    const { channels, programmes } = parse(await res.text());
    state.channels = channels;
    state.byId = new Map(channels.map((c) => [c.id, c]));
    state.programmes = programmes;
    state.downloadedAt = Date.now();
    if (!state.dayStart) state.dayStart = dayStartOf(Date.now());
    render();
    scrollToNow(false);
    scheduleAllReminders();
    loadGenres();
  } catch (e) {
    $('guide').innerHTML = '';
    const p = document.createElement('p');
    p.className = 'message';
    p.textContent = `Couldn't load the listings. ${e.message}. `;
    const retry = document.createElement('button');
    retry.className = 'btn';
    retry.textContent = 'Try again';
    retry.onclick = () => { $('guide').innerHTML = '<p class="message" id="message"></p>'; load(); };
    p.append(retry);
    $('guide').append(p);
  }
}

// ---------- Genres ----------

// Sky's codes: 6 = Movies; 5 = News & Documentaries, sub-genre 8 = news. Sky's "factual
// entertainment" (3/11) is left out: it's mostly magazine and reality shows.
function classify(eg, esg) {
  if (eg === 6) return 'film';
  if (eg === 5) return esg === 8 ? 'news' : 'documentary';
  return null;
}

let skyIds = null;
let genreLoading = false;
const genreDone = new Set(); // "channelId|yyyymmdd" days fetched
async function loadGenres() {
  if (genreLoading) return;
  genreLoading = true;
  let failed = 0;
  try {
    if (!skyIds) {
      const json = await (await fetch(SKY_CHANNELS)).json();
      skyIds = new Map(json.channels.filter((c) => c.src === 'sky').map((c) => [c.xmltv_id, c.provider_id]));
    }
    const dates = [];
    const today = new Date();
    for (let i = 0; i < 8; i++) {
      const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + i));
      dates.push(d.toISOString().slice(0, 10).replace(/-/g, ''));
    }
    const jobs = state.lineup.filter((id) => skyIds.has(id))
      .flatMap((id) => dates.map((date) => [id, date]))
      .filter(([id, date]) => !genreDone.has(`${id}|${date}`));
    const fetchDay = async (id, date) => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const res = await fetch(SKY_SCHEDULE(date, skyIds.get(id)));
          if (res.ok) return await res.json();
        } catch { /* try again */ }
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
      }
      return null;
    };
    const worker = async () => {
      while (jobs.length) {
        const [id, date] = jobs.shift();
        const json = await fetchDay(id, date);
        if (!json) { failed++; continue; }
        for (const e of json.schedule?.[0]?.events ?? []) {
          const g = classify(e.eg, e.esg);
          if (g) state.genres.set(`${id}@${e.st * 1000}`, g);
        }
        genreDone.add(`${id}|${date}`);
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
  } catch {
    failed++;
  } finally {
    genreLoading = false;
  }
  if (failed) setTimeout(loadGenres, 60_000); // Sky didn't answer for some days: try those again later
  if (!document.querySelector('dialog[open]')) render();
}

const genreOf = (p) => state.genres.get(`${p.channelId}@${p.start}`) ?? null;
const fold = (s) => s.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();
const filtering = () => Boolean(state.genre || state.query);
const matches = (p) => (!state.genre || genreOf(p) === state.genre) && (!state.query || fold(p.title).includes(state.query));

function allMatches() {
  const now = Date.now();
  return lineupChannels()
    .flatMap((c) => (state.programmes.get(c.id) ?? []).filter((p) => p.stop > now && matches(p)).map((p) => [c, p]))
    .sort((a, b) => a[1].start - b[1].start);
}

function drawFilters() {
  const chips = $('chips');
  chips.innerHTML = '';
  for (const [value, label] of [[null, 'All'], ...GENRES]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.setAttribute('aria-pressed', String(state.genre === value));
    b.onclick = () => {
      state.genre = value;
      panelOpen = filtering();
      panelAll = Boolean(state.query);
      render();
    };
    chips.append(b);
  }
  // The same choices in the phone menu, where the genre buttons live on small screens.
  const menuGenres = $('menu-genres');
  menuGenres.innerHTML = '';
  for (const [value, label] of [[null, 'All'], ...GENRES]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'menuitemradio');
    b.setAttribute('aria-checked', String(state.genre === value));
    b.textContent = label;
    b.onclick = () => {
      setMenu(false);
      state.genre = value;
      panelOpen = filtering();
      panelAll = Boolean(state.query);
      render();
    };
    menuGenres.append(b);
  }
  $('menu-btn').classList.toggle('active', Boolean(state.genre));
  $('menu-btn').setAttribute('aria-label', state.genre ? `Menu (showing ${GENRES.find(([g]) => g === state.genre)[1]})` : 'Menu');

  const hint = $('filter-hint');
  const btn = $('results-btn');
  if (!filtering()) {
    hint.textContent = '';
    btn.hidden = true;
    return;
  }
  if (state.genre && !state.genres.size) {
    hint.textContent = 'Genres are loading…';
    btn.hidden = true;
    return;
  }
  const n = allMatches().length;
  hint.textContent = n ? '' : 'Nothing found on your channels.';
  btn.hidden = !n || panelOpen;
  btn.textContent = `Show the list (${n})`;
}

// Side panel: every match from now on, grouped by day.
let panelOpen = false;
let panelAll = false; // the All tab: every match, not just one day
let panelKey = '';

function openPanel() { panelOpen = true; drawPanel(); }
function closePanel() { panelOpen = false; $('side').hidden = true; drawFilters(); }

function drawPanel() {
  const side = $('side');
  if (!panelOpen || !filtering()) { side.hidden = true; return; }
  side.hidden = false;
  const results = allMatches();
  const what = [state.genre && GENRES.find(([g]) => g === state.genre)[1], state.query && `“${$('search').value.trim()}”`]
    .filter(Boolean).join(' matching ');
  $('side-title').textContent = what;
  const waiting = state.genre && !state.genres.size;
  $('side-hint').textContent = waiting ? 'Genres are loading…'
    : !results.length ? 'Nothing found on your channels.'
    : `${results.length} on your channels this week`;

  // Day tabs, kept in step with the grid's day. Redraw only on change, so scrolling survives the minute ticks.
  const byDay = new Map();
  for (const r of results) {
    const d = dayStartOf(r[1].start);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(r);
  }
  const key = `${what}|${results.length}|${results[0]?.[1].start}|${state.saved.length}|${panelAll ? 'all' : state.dayStart}`;
  if (key === panelKey) return;
  panelKey = key;

  const tabs = $('side-tabs');
  tabs.innerHTML = '';
  const today = dayStartOf(Date.now());
  let last = today;
  for (const list of state.programmes.values()) if (list.length) last = Math.max(last, dayStartOf(list[list.length - 1].start));
  const allTab = document.createElement('button');
  allTab.type = 'button';
  allTab.innerHTML = `All<span class="n">${results.length}</span>`;
  allTab.disabled = !results.length;
  if (panelAll) allTab.setAttribute('aria-current', 'true');
  allTab.onclick = () => { panelAll = true; drawPanel(); $('side-list').scrollTop = 0; };
  tabs.append(allTab);
  for (let d = today; d <= last && d < addDays(today, 10); d = addDays(d, 1)) {
    const n = byDay.get(d)?.length ?? 0;
    const t = document.createElement('button');
    t.type = 'button';
    const label = d === today ? 'Today' : d === addDays(today, 1) ? 'Tomorrow' : fmtTab.format(d).replace(',', '');
    t.innerHTML = `${label}<span class="n">${n}</span>`;
    t.title = `${dayLabel(d)}: ${n} on your channels`;
    t.disabled = !n;
    if (!panelAll && d === state.dayStart) t.setAttribute('aria-current', 'true');
    t.onclick = () => {
      panelAll = false;
      state.dayStart = d;
      render();
      $('side-list').scrollTop = 0;
      scrollToTime(byDay.get(d)[0][1].start);
    };
    tabs.append(t);
  }

  const list = $('side-list');
  list.innerHTML = '';
  const dayResults = panelAll ? results : byDay.get(state.dayStart) ?? [];
  if (!dayResults.length && results.length) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = 'Nothing on this day. Pick another day above.';
    list.append(p);
  }
  const ul = document.createElement('ul');
  list.append(ul);
  for (const [channel, p] of dayResults) {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    const when = document.createElement('div');
    when.className = 'when';
    when.textContent = p.start <= Date.now() ? 'Now' : hhmm(p.start);
    if (panelAll) {
      const d = dayStartOf(p.start);
      const day = document.createElement('small');
      day.textContent = d === today ? 'Today' : d === addDays(today, 1) ? 'Tomorrow' : fmtTab.format(d).replace(',', '');
      when.prepend(day);
    }
    const info = document.createElement('div');
    info.className = 'what';
    const title = document.createElement('b');
    title.textContent = (isSaved(p) ? '🔔 ' : '') + p.title;
    const sub = document.createElement('span');
    sub.textContent = [channel.name.replace(/ HD$/, ''), `${Math.round((p.stop - p.start) / MINUTE)} min`,
      state.genre ? null : GENRE_NAME[genreOf(p)], p.episode].filter(Boolean).join(' · ');
    info.append(title, sub);
    b.append(when, info);
    b.onclick = () => {
      list.querySelectorAll('[aria-current]').forEach((x) => x.removeAttribute('aria-current'));
      b.setAttribute('aria-current', 'true');
      if (dayStartOf(p.start) !== state.dayStart) { state.dayStart = dayStartOf(p.start); render(); }
      scrollToTime(p.start);
      openProgramme(channel, p);
    };
    li.append(b);
    ul.append(li);
  }
}

let searchTimer = 0;
$('search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.query = fold($('search').value.trim());
    panelOpen = filtering();
    panelAll = Boolean(state.query); // a search starts on All
    render();
  }, 250);
});
$('results-btn').onclick = () => { openPanel(); drawFilters(); };
$('side-close').onclick = closePanel;

// ---------- Time helpers ----------

const fmtTime = new Intl.DateTimeFormat('en-IE', { hour: '2-digit', minute: '2-digit', hour12: false });
const fmtDay = new Intl.DateTimeFormat('en-IE', { weekday: 'short', day: 'numeric', month: 'short' });
const fmtTab = new Intl.DateTimeFormat('en-IE', { weekday: 'short', day: 'numeric' });
const hhmm = (t) => fmtTime.format(t);

function dayStartOf(t) {
  const d = new Date(t);
  if (d.getHours() < DAY_START_HOUR) d.setDate(d.getDate() - 1);
  d.setHours(DAY_START_HOUR, 0, 0, 0);
  return d.getTime();
}
function addDays(t, n) {
  const d = new Date(t);
  d.setDate(d.getDate() + n);
  return d.getTime();
}
function dayLabel(t) {
  const today = dayStartOf(Date.now());
  const day = dayStartOf(t);
  if (day === today) return 'Today';
  if (day === addDays(today, 1)) return 'Tomorrow';
  if (day === addDays(today, -1)) return 'Yesterday';
  return fmtDay.format(t);
}

// ---------- Rendering ----------

function lineupChannels() {
  return state.lineup.map((id) => state.byId.get(id)).filter(Boolean);
}

function logoEl(channel) {
  const box = document.createElement('div');
  box.className = 'logo';
  if (channel.logo) {
    const img = document.createElement('img');
    img.src = channel.logo;
    img.alt = '';
    img.loading = 'lazy';
    img.onerror = () => { box.textContent = channel.name.slice(0, 3); };
    box.append(img);
  } else {
    box.textContent = channel.name.slice(0, 3);
  }
  return box;
}

const savedKey = (p) => `${p.channelId}@${p.start}`;
const isSaved = (p) => state.saved.some((s) => s.key === savedKey(p));

function renderDays() {
  const nav = $('days');
  nav.innerHTML = '';
  let last = 0;
  for (const list of state.programmes.values()) if (list.length) last = Math.max(last, list[list.length - 1].start);
  const today = dayStartOf(Date.now());
  for (let d = today; d <= last && d < addDays(today, 10); d = addDays(d, 1)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = dayLabel(d);
    if (d === state.dayStart) b.setAttribute('aria-current', 'true');
    b.onclick = () => { state.dayStart = d; render(); d === today ? scrollToNow(false) : scrollToHour(18); };
    nav.append(b);
  }
  // On phones the days are one sliding row: keep the chosen day in view.
  const current = nav.querySelector('[aria-current]');
  if (current && nav.scrollWidth > nav.clientWidth) {
    nav.scrollLeft = Math.max(0, current.offsetLeft - nav.offsetLeft - 40);
  }
}

function render() {
  const now = Date.now();
  $('clock').textContent = hhmm(now);
  const mins = Math.round((now - state.downloadedAt) / MINUTE);
  $('age').textContent = mins < 1 ? 'Listings updated just now' : `Listings updated ${mins} min ago`;
  $('saved-btn').textContent = state.saved.length ? `Watch later (${state.saved.length})` : 'Watch later';
  $('menu-saved').textContent = $('saved-btn').textContent;
  renderDays();
  drawFilters();
  drawPanel();

  const from = state.dayStart;
  const to = addDays(from, 1);
  const width = ((to - from) / MINUTE) * PX_PER_MIN;
  const x = (t) => ((t - from) / MINUTE) * PX_PER_MIN;

  const guide = $('guide');
  const scroll = { left: guide.scrollLeft, top: guide.scrollTop };
  const grid = document.createElement('div');
  grid.className = 'grid';

  const ruler = document.createElement('div');
  ruler.className = 'ruler';
  const corner = document.createElement('div');
  corner.className = 'corner';
  corner.textContent = dayLabel(from);
  const times = document.createElement('div');
  times.className = 'times';
  times.style.width = `${width}px`;
  for (let t = from; t < to; t += 30 * MINUTE) {
    const s = document.createElement('span');
    s.style.left = `${x(t)}px`;
    s.textContent = hhmm(t);
    times.append(s);
  }
  ruler.append(corner, times);
  grid.append(ruler);

  const channels = lineupChannels();
  if (!channels.length) {
    guide.innerHTML = '<p class="message">No channels chosen. Use <b>Channels</b> to pick some.</p>';
    return;
  }

  for (const channel of channels) {
    const row = document.createElement('div');
    row.className = 'row';
    const label = document.createElement('div');
    label.className = 'channel';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = channel.name.replace(/ HD$/, '');
    label.append(logoEl(channel), name);

    const track = document.createElement('div');
    track.className = 'track';
    track.style.width = `${width}px`;
    for (const p of state.programmes.get(channel.id) ?? []) {
      if (p.stop <= from || p.start >= to) continue;
      const left = Math.max(0, x(p.start));
      const right = Math.min(width, x(p.stop));
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'cell';
      if (p.start <= now && now < p.stop) cell.classList.add('now');
      else if (p.stop <= now) cell.classList.add('past');
      if (right - left < 110) cell.classList.add('narrow');
      if (filtering()) cell.classList.add(matches(p) ? 'match' : 'dim');
      cell.style.left = `${left + 1}px`;
      cell.style.width = `${Math.max(2, right - left - 3)}px`;
      cell.title = `${p.title} · ${hhmm(p.start)}–${hhmm(p.stop)}`;
      const t = document.createElement('span');
      t.className = 't';
      t.textContent = (isSaved(p) ? '🔔 ' : '') + (p.start < from ? '‹ ' : '') + p.title;
      const s = document.createElement('span');
      s.className = 's';
      s.textContent = `${hhmm(p.start)}–${hhmm(p.stop)}`;
      cell.append(t, s);
      cell.onclick = () => openProgramme(channel, p);
      track.append(cell);
    }
    row.append(label, track);
    grid.append(row);
  }

  if (now >= from && now < to) {
    const line = document.createElement('div');
    line.className = 'now-line';
    line.style.left = `calc(var(--channel-col) + ${x(now)}px)`;
    grid.append(line);
  }

  guide.innerHTML = '';
  guide.append(grid);
  guide.scrollLeft = scroll.left;
  guide.scrollTop = scroll.top;
}

function scrollToNow(smooth) {
  const today = dayStartOf(Date.now());
  if (state.dayStart !== today) { state.dayStart = today; render(); }
  const x = ((Date.now() - state.dayStart) / MINUTE) * PX_PER_MIN;
  // Put "now" about a quarter of the way across the visible programmes (at most an hour in).
  const guide = $('guide');
  const visible = guide.clientWidth - (guide.querySelector('.channel')?.offsetWidth ?? 0);
  const lead = Math.min(60 * PX_PER_MIN, Math.max(0, visible * 0.25));
  guide.scrollTo({ left: Math.max(0, x - lead), behavior: smooth ? 'smooth' : 'auto' });
}

function scrollToHour(h) {
  $('guide').scrollTo({ left: (h - DAY_START_HOUR) * 60 * PX_PER_MIN });
}

function scrollToTime(t) {
  $('guide').scrollTo({ left: Math.max(0, ((t - state.dayStart) / MINUTE - 45) * PX_PER_MIN) });
}

// ---------- Programme details ----------

function playerFor(channelId) {
  const rule = PLAYERS.find(([re]) => re.test(channelId));
  return rule ? { label: rule[1], url: rule[2] } : null;
}

function calendarLink(channel, p) {
  const utc = (t) => new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  let details = `${p.title} on ${channel.name}${p.episode ? ` (${p.episode})` : ''}`;
  if (p.desc) details += `\n\n${p.desc}`;
  const q = new URLSearchParams({
    action: 'TEMPLATE',
    text: p.title,
    dates: `${utc(p.start)}/${utc(p.stop)}`,
    details,
    location: channel.name,
  });
  return `https://calendar.google.com/calendar/render?${q}`;
}

function button(text, { primary = false, href = null, onClick = null } = {}) {
  const el = document.createElement(href ? 'a' : 'button');
  el.className = primary ? 'btn primary' : 'btn';
  el.textContent = text;
  if (href) { el.href = href; el.target = '_blank'; el.rel = 'noopener'; } else { el.type = 'button'; el.onclick = onClick; }
  return el;
}

function openProgramme(channel, p) {
  const now = Date.now();
  const onNow = p.start <= now && now < p.stop;
  const upcoming = p.start > now;
  const dialog = $('programme-dialog');

  const ch = $('p-channel');
  ch.innerHTML = '';
  const nm = document.createElement('span');
  nm.textContent = channel.name;
  ch.append(logoEl(channel), nm);
  $('p-title').textContent = p.title;
  $('p-when').textContent = [
    `${dayLabel(p.start)}, ${hhmm(p.start)}–${hhmm(p.stop)}`,
    `${Math.round((p.stop - p.start) / MINUTE)} min`,
    p.episode,
    GENRE_NAME[genreOf(p)],
    onNow ? 'On now' : null,
  ].filter(Boolean).join(' · ');
  $('p-desc').textContent = p.desc ?? '';
  const img = $('p-image');
  img.hidden = !p.image;
  if (p.image) img.src = p.image;

  const buttons = $('p-buttons');
  const draw = () => {
    buttons.innerHTML = '';
    const player = playerFor(channel.id);
    if (player) buttons.append(button(onNow ? `Watch on ${player.label}` : `Open ${player.label}`, { primary: true, href: player.url }));
    if (upcoming) {
      buttons.append(button(isSaved(p) ? '✓ Reminder set' : 'Remind me', { onClick: () => { toggleSaved(channel, p); draw(); } }));
      buttons.append(button('Add to Google Calendar', { href: calendarLink(channel, p) }));
    }
    $('p-note').textContent = upcoming && isSaved(p)
      ? 'In Watch later. If this page is open, a notification pops up 5 minutes before it starts.'
      : '';
  };
  draw();
  dialog.showModal();
}

$('programme-dialog').addEventListener('close', () => render());

// ---------- Watch later ----------

function saveSaved() {
  state.saved = state.saved.filter((s) => s.stop > Date.now()).sort((a, b) => a.start - b.start);
  store.set('tvguide.saved', state.saved);
}

function toggleSaved(channel, p) {
  const key = savedKey(p);
  if (state.saved.some((s) => s.key === key)) {
    state.saved = state.saved.filter((s) => s.key !== key);
    clearTimeout(timers.get(key));
    timers.delete(key);
  } else {
    const item = { key, channelId: channel.id, channelName: channel.name, title: p.title, start: p.start, stop: p.stop, episode: p.episode };
    state.saved.push(item);
    if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
    scheduleReminder(item);
  }
  saveSaved();
}

// Browsers can only remind while the page is open; the TV app handles reminders when it isn't.
const timers = new Map();
function scheduleReminder(item) {
  clearTimeout(timers.get(item.key));
  const wait = item.start - REMIND_BEFORE - Date.now();
  if (item.start <= Date.now() || wait > 2 ** 31 - 1) return;
  timers.set(item.key, setTimeout(() => {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const mins = Math.max(0, Math.ceil((item.start - Date.now()) / MINUTE));
    const n = new Notification(item.title, {
      body: `${mins > 0 ? `Starts in ${mins} min` : 'Starting now'} · ${item.channelName} at ${hhmm(item.start)}`,
      tag: item.key,
    });
    n.onclick = () => { window.focus(); n.close(); };
  }, Math.max(0, wait)));
}
function scheduleAllReminders() {
  saveSaved();
  state.saved.forEach(scheduleReminder);
}

$('saved-btn').onclick = () => {
  saveSaved();
  const list = $('saved-list');
  list.innerHTML = '';
  $('saved-hint').textContent = state.saved.length
    ? 'Soonest first. Reminders are kept in this browser only, not on the TV.'
    : 'Nothing saved yet. Open a programme that hasn’t started and choose Remind me.';
  for (const item of state.saved) {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    const when = document.createElement('div');
    when.className = 'when';
    when.innerHTML = `${dayLabel(item.start)}<b>${item.start <= Date.now() ? 'On now' : hhmm(item.start)}</b>`;
    const what = document.createElement('div');
    what.className = 'what';
    what.textContent = item.title;
    const sub = document.createElement('span');
    sub.textContent = item.channelName + (item.episode ? ` · ${item.episode}` : '');
    what.append(sub);
    b.append(when, what);
    b.onclick = () => {
      const channel = state.byId.get(item.channelId);
      const p = (state.programmes.get(item.channelId) ?? []).find((x) => x.start === item.start);
      $('saved-dialog').close();
      if (channel && p) {
        state.dayStart = dayStartOf(p.start);
        render();
        openProgramme(channel, p);
      }
    };
    li.append(b);
    list.append(li);
  }
  $('saved-dialog').showModal();
};

// ---------- Channel picker ----------

function saveLineup(ids) {
  state.lineup = ids;
  store.set('tvguide.lineup', ids);
}

function drawChannelPicker() {
  const box = $('channel-groups');
  box.innerHTML = '';
  $('channels-count').textContent = `${lineupChannels().length} chosen`;
  for (const country of ['Ireland', 'UK', 'Other']) {
    const channels = state.channels.filter((c) => c.country === country).sort((a, b) => a.name.localeCompare(b.name));
    if (!channels.length) continue;
    const h = document.createElement('h3');
    h.textContent = country;
    const ul = document.createElement('ul');
    for (const c of channels) {
      const li = document.createElement('li');
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = state.lineup.includes(c.id);
      input.onchange = () => {
        saveLineup(input.checked ? [...state.lineup, c.id] : state.lineup.filter((id) => id !== c.id));
        $('channels-count').textContent = `${lineupChannels().length} chosen`;
      };
      const name = document.createElement('span');
      name.textContent = c.name;
      label.append(input, logoEl(c), name);
      li.append(label);
      ul.append(li);
    }
    box.append(h, ul);
  }
}

$('channels-btn').onclick = () => { drawChannelPicker(); $('channels-dialog').showModal(); };
$('channels-dialog').addEventListener('close', () => { render(); loadGenres(); });
$('reset-btn').onclick = () => { saveLineup(DEFAULT_LINEUP); drawChannelPicker(); };
$('now-btn').onclick = () => scrollToNow(true);

// Phone menu: each item presses the matching header button.
function setMenu(open) {
  $('menu').hidden = !open;
  $('menu-btn').setAttribute('aria-expanded', String(open));
}
$('menu-btn').onclick = (e) => { e.stopPropagation(); setMenu($('menu').hidden); };
for (const item of $('menu').querySelectorAll('button[data-for]')) {
  item.onclick = () => { setMenu(false); $(item.dataset.for).click(); };
}
document.addEventListener('click', (e) => { if (!$('menu').hidden && !e.target.closest('.menu-wrap')) setMenu(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setMenu(false); });

// ---------- Start ----------

load();
setInterval(() => { if (state.downloadedAt && !document.querySelector('dialog[open]')) render(); }, 60_000);
// Pick up newer listings every few hours if the page is left open.
setInterval(() => { if (!document.querySelector('dialog[open]')) load(); }, 4 * HOUR);
