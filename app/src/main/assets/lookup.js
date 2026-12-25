'use strict';
/* Barcodes, titles and the services that identify a disc. No page code here, so Node can test it. */
const FORMATS = ['Blu-ray', '4K', 'Blu-ray 3D', 'DVD'];
/* Release names such as "2016 Blu-ray" say nothing the format does not. */
const PLAIN = /^((19|20)\d\d|4k|uhd|ultra hd|blu-?ray|dvd|[\s+])*$/i;
const IMAGES = 'https://thediscdb.com/images/';
const FILM = 'title year type plot directors genres runtimeMinutes contentRating imageUrl externalids{tmdb}';
const BY_UPC = `query($u:[String]){
  mediaItems(first:20,where:{releases:{some:{upc:{in:$u}}}}){nodes{${FILM}
    releases(where:{upc:{in:$u}}){title imageUrl discs{format}}}}
  boxsets(first:1,where:{release:{upc:{in:$u}}}){nodes{title imageUrl}}}`;
const BY_TITLE = `query($t:String!){mediaItems(first:8,where:{title:{contains:$t}}){nodes{${FILM}}}}`;

class LookupError extends Error {
  constructor(message, status = 0) { super(message); this.status = status; }
}

function validGtin(d) {
  if (!/^(\d{12}|\d{13})$/.test(d) || /^0+$/.test(d)) return false;
  const sum = [...d.slice(0, -1)].reverse().reduce((n, c, i) => n + c * (i % 2 ? 1 : 3), 0);
  return (10 - sum % 10) % 10 === +d.at(-1);
}
/* A US code scans as 12 digits or as 13 with a leading zero. Store one form so a rescan matches. */
const canonical = d => d.length === 13 && d[0] === '0' ? d.slice(1) : d;

function guessFormat(text) {
  if (/\b(4k|uhd|ultra[ -]?hd)\b/i.test(text)) return '4K';
  if (/\b3d\b/i.test(text)) return 'Blu-ray 3D';
  return /\bdvd\b/i.test(text) && !/blu-?\s?ray/i.test(text) ? 'DVD' : 'Blu-ray';
}

/* Turn a shop listing into something a movie database can find. */
function cleanTitle(raw) {
  let t = raw.replace(/[[(].*?[\])]/g, ' ').trim().split(/\s{2,}(?=\S)/)[0];
  t = t.replace(/\b(blu-?ray|dvd|4k|uhd|ultra hd|digital( copy)?|steelbook|widescreen|disc)\b/gi, ' ')
    .replace(/(\w) s (?=\w)/g, "$1's ").replace(/\s+/g, ' ').replace(/^[\s\-+/:]+|[\s\-+/:]+$/g, '');
  return t.replace(/^(.+), (The|An?)$/i, '$2 $1');
}

const image = path => path ? encodeURI(IMAGES + path) + '?width=500' : null;

function filmFromDiscDb(n) {
  return {title: n.title, year: n.year || null, type: n.type === 'Series' ? 'Series' : 'Movie', plot: n.plot || '',
    director: n.directors || '', genres: n.genres || '', runtime: n.runtimeMinutes || null,
    rated: n.contentRating || '', tmdb: n.externalids?.tmdb || null, poster: image(n.imageUrl)};
}

function discFromDiscDb(data, upc) {
  const nodes = data.mediaItems?.nodes || [];
  if (!nodes.length) return null;
  const releases = nodes.flatMap(n => n.releases || []);
  const formats = releases.flatMap(r => r.discs || []).map(d => d.format || '').join(' ');
  const box = data.boxsets?.nodes?.[0], release = releases[0] || {};
  const films = nodes.map(filmFromDiscDb).sort((a, b) => (a.year || 0) - (b.year || 0));
  const many = films.length > 1;
  return {upc, films,
    title: many ? box?.title || release.title || films.map(f => f.title).join(' / ') : films[0].title,
    edition: many || release.title === films[0].title || PLAIN.test(release.title) ? '' : release.title || '',
    format: guessFormat(formats + ' ' + (release.title || '')),
    cover: image(many && box?.imageUrl || release.imageUrl) || films[0].poster};
}

function filmFromTmdb(m) {
  const us = m.release_dates?.results?.find(r => r.iso_3166_1 === 'US');
  return {title: m.title, year: +(m.release_date || '').slice(0, 4) || null, type: 'Movie', plot: m.overview || '',
    director: (m.credits?.crew || []).filter(c => c.job === 'Director').map(c => c.name).join(', '),
    genres: (m.genres || []).map(g => g.name).join(', '), runtime: m.runtime || null,
    rated: us?.release_dates?.map(r => r.certification).find(Boolean) || '', tmdb: String(m.id),
    poster: m.poster_path ? 'https://image.tmdb.org/t/p/w500' + m.poster_path : null};
}

/* `http(url, {body, token})` resolves to {status, body}; status 0 means no connection. */
function services(http, tmdbKey = '') {
  async function getJson(url, options) {
    const r = await http(url, options);
    if (r.status === 0) throw new LookupError('No internet connection.');
    if (r.status === 401) throw new LookupError('TMDB did not accept your key. Check it in Settings.', 401);
    if (r.status === 429) throw new LookupError('The free lookup limit was reached. Wait a minute, or try tomorrow.', 429);
    if (r.status !== 200) throw new LookupError('The lookup service had a problem. Try again shortly.', r.status);
    try { return JSON.parse(r.body); } catch { throw new LookupError('The lookup service sent an unreadable reply.'); }
  }
  async function discDb(query, variables) {
    const r = await getJson('https://thediscdb.com/graphql', {body: {query, variables}});
    if (r.errors || !r.data) throw new LookupError('TheDiscDb could not answer. Try again shortly.');
    return r.data;
  }
  /* TMDB issues a short key and a long token; accept whichever was pasted. */
  function tmdb(path, params = {}) {
    const short = /^[0-9a-f]{32}$/i.test(tmdbKey);
    const q = new URLSearchParams({...params, ...(short ? {api_key: tmdbKey} : {})});
    return getJson(`https://api.themoviedb.org/3/${path}?${q}`, {token: short ? '' : tmdbKey});
  }
  return {
    async byTitle(title) {
      if (tmdbKey) return (await tmdb('search/movie', {query: title})).results.slice(0, 8).map(filmFromTmdb);
      return (await discDb(BY_TITLE, {t: title})).mediaItems.nodes.map(filmFromDiscDb);
    },
    /* TMDB search results leave out runtime, director and rating. */
    async details(film) {
      if (!tmdbKey || !film.tmdb || film.runtime || film.type === 'Series') return film;
      return filmFromTmdb(await tmdb('movie/' + film.tmdb, {append_to_response: 'credits,release_dates'}));
    },
    /* {disc} is certain. {title, format, films} is a guess for the owner to confirm. Null means unknown. */
    async byBarcode(upc) {
      let failure = null;
      try {
        const disc = discFromDiscDb(await discDb(BY_UPC, {u: upc.length === 12 ? [upc, '0' + upc] : [upc]}), upc);
        if (disc) return {disc};
      } catch (e) { failure = e; }
      let item;
      try {
        item = (await getJson('https://api.upcitemdb.com/prod/trial/lookup?upc=' + upc)).items?.[0];
      } catch (e) { throw failure || e; }
      if (!item?.title) { if (failure) throw failure; return null; }
      const title = cleanTitle(item.title);
      let films = [];
      try { if (title) films = await this.byTitle(title); } catch { /* the title alone is still useful */ }
      return {title, format: guessFormat(item.title), films};
    },
  };
}

/* ---------- the saved collection ---------- */
const text = (v, max) => typeof v === 'string' ? v.trim().slice(0, max) : '';
const number = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi ? v : null;
const picture = v => /^https:\/\/(thediscdb\.com|image\.tmdb\.org)\//.test(v || '') ? v : null;

function cleanFilm(f) {
  return {title: text(f?.title, 200), year: number(f?.year, 1870, 2200), type: f?.type === 'Series' ? 'Series' : 'Movie',
    plot: text(f?.plot, 3000), director: text(f?.director, 300), genres: text(f?.genres, 200),
    runtime: number(f?.runtime, 1, 10000), rated: text(f?.rated, 20), tmdb: text(f?.tmdb, 20) || null,
    poster: picture(f?.poster)};
}
/* Every disc passes through here, whether typed, looked up, loaded or imported. */
function cleanDisc(d) {
  const title = text(d?.title, 200);
  if (!title) return null;
  const upc = canonical(text(d.upc, 14));
  return {id: number(d.id, 1, Number.MAX_SAFE_INTEGER), title, upc: validGtin(upc) ? upc : '',
    format: FORMATS.includes(d.format) ? d.format : 'Blu-ray', edition: text(d.edition, 200),
    status: d.status === 'wanted' ? 'wanted' : 'owned', rating: number(d.rating, 1, 5) || 0,
    notes: text(d.notes, 2000), cover: picture(d.cover),
    added: /^\d{4}-\d\d-\d\d$/.test(d.added) ? d.added : new Date().toLocaleDateString('en-CA'),
    films: (Array.isArray(d.films) ? d.films : []).slice(0, 100).map(cleanFilm).filter(f => f.title)};
}
/* Throws rather than dropping rows, so a damaged file is never quietly saved over. */
function readCollection(json) {
  if (!json) return [];
  const data = JSON.parse(json);
  if (data?.app !== 'disc-shelf' || !Array.isArray(data.discs)) throw new Error('This is not a Disc Shelf backup.');
  const discs = data.discs.map(cleanDisc), ids = new Set();
  if (discs.includes(null)) throw new Error('This backup has a disc without a title.');
  for (const d of discs) { if (!d.id || ids.has(d.id)) d.id = Math.max(0, ...ids, ...discs.map(x => x.id || 0)) + 1; ids.add(d.id); }
  return discs;
}
const writeCollection = discs => JSON.stringify({app: 'disc-shelf', version: 1, discs}, null, 1);

if (typeof module !== 'undefined') module.exports = {FORMATS, LookupError, validGtin, canonical, guessFormat, cleanTitle,
  discFromDiscDb, filmFromTmdb, services, cleanDisc, readCollection, writeCollection};
