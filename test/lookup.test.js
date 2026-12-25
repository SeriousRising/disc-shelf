// Run with: node --test
const {test} = require('node:test');
const assert = require('node:assert/strict');
const L = require('../app/src/main/assets/lookup.js');

const ok = body => ({status: 200, body: JSON.stringify(body)});
/* Replies by host, and records what was asked. */
const fake = replies => {
  const calls = [];
  const http = async (url, options = {}) => {
    calls.push({url, ...options});
    const reply = replies[new URL(url).hostname];
    return typeof reply === 'function' ? reply(url, options) : reply;
  };
  return {http, calls};
};
const film = (title, year, release) => ({title, year, type: 'Movie', plot: 'Plot', directors: 'Someone', genres: 'Action',
  runtimeMinutes: 100, contentRating: 'R', imageUrl: `Movie/${title}/cover.jpg`, externalids: {tmdb: '1'}, releases: [release]});
const none = ok({data: {mediaItems: {nodes: []}, boxsets: {nodes: []}}});

test('barcodes: check digit, placeholders and the two US forms', () => {
  assert.ok(L.validGtin('883929790708') && L.validGtin('0883929790708') && L.validGtin('5051892236355'));
  for (const bad of ['883929790709', '000000000000', '0000000000000', '12345', '', '88392979070x']) assert.equal(L.validGtin(bad), false, bad);
  assert.equal(L.canonical('0883929790708'), '883929790708');
  assert.equal(L.canonical('5051892236355'), '5051892236355');
});

test('shop titles seen in real replies become searchable', () => {
  for (const [raw, title, format] of [
    ['Brewster s Millions [Blu-ray]', "Brewster's Millions", 'Blu-ray'],
    ['Fast Five (Blu-ray + Digital Copy)  Universal Studios  Action & Adventure', 'Fast Five', 'Blu-ray'],
    ['The Hunger Games: Mockingjay Part 2 (blu-ray Disc)', 'The Hunger Games: Mockingjay Part 2', 'Blu-ray'],
    ['Civil War (4K UHD + Blu-ray + Digital)', 'Civil War', '4K'],
    ['The SpongeBob Movie: Sponge Out of Water (Blu-ray + DVD)', 'The SpongeBob Movie: Sponge Out of Water', 'Blu-ray'],
    ['Parenthood/Housesitter (DVD Double Feature) [DVD]', 'Parenthood/Housesitter', 'DVD'],
    ['Matrix, The [Blu-ray]', 'The Matrix', 'Blu-ray'],
  ]) { assert.equal(L.cleanTitle(raw), title); assert.equal(L.guessFormat(raw), format, raw); }
});

test('a known barcode gives the exact disc without asking the second service', async () => {
  const f = fake({'thediscdb.com': ok({data: {boxsets: {nodes: []}, mediaItems: {nodes: [
    film('Dogma', 1999, {title: '4K Steelbook', imageUrl: 'Movie/dogma/4k.jpg', discs: [{format: 'Blu-ray'}, {format: 'UHD'}]})]}}})});
  const {disc} = await L.services(f.http).byBarcode('031398349952');
  assert.equal(disc.title, 'Dogma'); assert.equal(disc.edition, '4K Steelbook'); assert.equal(disc.format, '4K');
  assert.match(disc.cover, /4k\.jpg/); assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].body.variables.u, ['031398349952', '0031398349952']);
});

test('an edition is kept only when it says something', async () => {
  for (const [name, edition] of [['2016 Blu-ray', ''], ['Blu-ray', ''], ['2024 4K', ''], ['Dogma', ''], ['30th Anniversary 4K', '30th Anniversary 4K']]) {
    const f = fake({'thediscdb.com': ok({data: {mediaItems: {nodes: [film('Dogma', 1999, {title: name})]}}})});
    assert.equal((await L.services(f.http).byBarcode('031398349952')).disc.edition, edition, name);
  }
});

test('a box set is one disc holding every film, oldest first', async () => {
  const r = {title: 'The Matrix: Déjà Vu', imageUrl: 'x.jpg', discs: [{format: 'Blu-Ray'}]};
  const f = fake({'thediscdb.com': ok({data: {boxsets: {nodes: [{title: 'The Matrix: Déjà Vu', imageUrl: 'boxset/déjà.jpg'}]},
    mediaItems: {nodes: [film('Reloaded', 2003, r), film('The Matrix', 1999, r)]}}})});
  const {disc} = await L.services(f.http).byBarcode('883929790708');
  assert.equal(disc.title, 'The Matrix: Déjà Vu'); assert.equal(disc.edition, '');
  assert.deepEqual(disc.films.map(x => x.title), ['The Matrix', 'Reloaded']);
  assert.match(disc.cover, /boxset\/d%C3%A9j%C3%A0\.jpg/);
});

test('a shop-title match is a guess to confirm, never a certain disc', async () => {
  const f = fake({'api.upcitemdb.com': ok({items: [{title: 'Civil War (4K UHD + Blu-ray)'}]}),
    'thediscdb.com': (u, o) => o.body.variables.t ? ok({data: {mediaItems: {nodes: [film('Civil War', 2024)]}}}) : none});
  const r = await L.services(f.http).byBarcode('031398343882');
  assert.equal(r.disc, undefined); assert.equal(r.title, 'Civil War'); assert.equal(r.format, '4K'); assert.equal(r.films[0].year, 2024);
});

test('unknown discs and broken services are told apart', async () => {
  const run = r => L.services(fake(r).http).byBarcode('031398343882');
  assert.equal(await run({'thediscdb.com': none, 'api.upcitemdb.com': ok({items: []})}), null);
  await assert.rejects(run({'thediscdb.com': {status: 0}, 'api.upcitemdb.com': {status: 0}}), /No internet/);
  await assert.rejects(run({'thediscdb.com': none, 'api.upcitemdb.com': {status: 429}}), /limit/);
  await assert.rejects(run({'thediscdb.com': {status: 500}, 'api.upcitemdb.com': ok({items: []})}), /problem/);
  await assert.rejects(run({'thediscdb.com': ok({errors: [{message: 'x'}]}), 'api.upcitemdb.com': ok({items: []})}), /TheDiscDb/);
});

test('TMDB: both key styles, details, and a rejected key', async () => {
  const movie = {id: 603, title: 'The Matrix', release_date: '1999-03-31', poster_path: '/p.jpg', overview: 'Neo', runtime: 136,
    genres: [{name: 'Action'}], credits: {crew: [{job: 'Director', name: 'Lana Wachowski'}, {job: 'Writer', name: 'No'}]},
    release_dates: {results: [{iso_3166_1: 'US', release_dates: [{certification: ''}, {certification: 'R'}]}]}};
  const f = fake({'api.themoviedb.org': u => u.includes('/search/') ? ok({results: [{id: 603, title: 'The Matrix', release_date: '1999-03-31'}]}) : ok(movie)});
  const short = 'a'.repeat(32), s = L.services(f.http, short);
  const got = await s.details((await s.byTitle('matrix'))[0]);
  assert.equal(got.runtime, 136); assert.equal(got.director, 'Lana Wachowski'); assert.equal(got.rated, 'R');
  assert.match(f.calls[0].url, /api_key=a{32}/); assert.equal(f.calls[0].token, '');
  await L.services(f.http, 'long.token.value').byTitle('matrix');
  assert.equal(f.calls.at(-1).token, 'long.token.value'); assert.doesNotMatch(f.calls.at(-1).url, /api_key/);
  await assert.rejects(L.services(fake({'api.themoviedb.org': {status: 401}}).http, 'bad').byTitle('x'), /key/);
});

test('backups round-trip, and bad files are refused instead of emptied', () => {
  const disc = L.cleanDisc({id: 4, title: ' Dogma ', upc: '0031398349952', format: '4K', rating: 5, status: 'wanted', added: '2026-12-24',
    notes: 'x', cover: 'https://thediscdb.com/images/a.jpg', films: [{title: 'Dogma', year: 1999}]});
  assert.equal(disc.upc, '031398349952');
  assert.deepEqual(L.readCollection(L.writeCollection([disc])), [disc]);
  assert.deepEqual(L.readCollection(''), []);
  for (const bad of ['{', '[]', '{"app":"other","discs":[]}', '{"app":"disc-shelf","discs":[{"title":""}]}']) assert.throws(() => L.readCollection(bad), bad);
  const twins = L.readCollection(L.writeCollection([{...disc, id: 1}, {...disc, id: 1}, {...disc, id: null}]));
  assert.equal(new Set(twins.map(d => d.id)).size, 3);
  assert.equal(L.cleanDisc({title: 'X', cover: 'https://evil.example/a.jpg', format: 'VHS', rating: 9}).cover, null);
});
