'use strict';
/* The page. `Android` is the bridge in MainActivity.kt; its replies arrive through onNative(). */
const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const ico = name => `<svg class="i" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const setting = (key, fallback) => localStorage.getItem(key) ?? fallback;

let discs = [], locked = false;           // locked: the saved file is unreadable, so never overwrite it
let view = 'owned', openId = null, editing = false;
let job = null;                           // the Add dialog's work: {upc, format, discId, films, title}
let onNotice = null, noticeTimer = null, looking = 0;

/* ---------- Android ---------- */
const waiting = new Map();
let nextRequest = 1;
const http = (url, {body, token} = {}) => new Promise(done => {
  const id = nextRequest++;
  waiting.set(id, done);
  Android.request(id, url, body ? JSON.stringify(body) : '', token || '');
});
const replies = {
  response(id, status, body) { waiting.get(id)?.({status, body}); waiting.delete(id); },
  scanned: digits => fromBarcode(digits),
  scanFailed: message => notify(message, 'error'),
  exported: ok => notify(ok ? 'Backup saved.' : 'The backup was not saved.', ok ? 'success' : 'error'),
  imported: json => restore(json),
  back: goBack,
};
window.onNative = (name, ...args) => replies[name](...args);
const lookup = () => services(http, setting('tmdb', ''));

/* ---------- saving ---------- */
/* Every change goes through here, so each one is saved and can be undone. */
function change(message, next) {
  const before = discs;
  if (!save(next)) return false;
  notify(message, 'success', 'Undo', () => { if (save(before)) notify('Undone.', 'success'); });
  return true;
}
function save(next) {
  if (locked) { notify('Your saved collection could not be read, so nothing was changed. Restore a backup in Settings.', 'error'); return false; }
  if (!Android.save(writeCollection(next))) { notify('Could not save. Check that the phone has free space.', 'error'); return false; }
  discs = next;
  render();
  return true;
}
const patch = (id, fields) => discs.map(d => d.id === id ? cleanDisc({...d, ...fields}) : d);
function restore(json) {
  let next;
  try { next = readCollection(json); } catch (e) { notify('Could not restore: ' + (e instanceof SyntaxError ? 'the file is not a Disc Shelf backup.' : e.message), 'error'); return; }
  if (!locked) { change(`Restored ${count(next.length)}, replacing ${count(discs.length)}.`, next); return; }
  locked = false;
  if (save(next)) notify(`Restored ${count(next.length)}.`, 'success'); else locked = true;
}

/* ---------- messages ---------- */
function notify(message, kind = 'info', label = '', act = null) {
  clearTimeout(noticeTimer);
  onNotice = act;
  $('msg').textContent = message;
  $('noticeact').textContent = label;
  $('noticeact').hidden = !act;
  $('notice').dataset.kind = kind;
  $('notice').hidden = false;
  placeNotice();
  if (kind === 'success') noticeTimer = setTimeout(dismiss, act ? 9000 : 5000);
}
/* An open dialog makes the rest of the page inert, so the notice has to live inside it to stay clickable. */
function placeNotice() {
  const box = $('notice');
  if (box.hidden) return;
  ([...document.querySelectorAll('dialog[open]')].at(-1) || document.body).append(box);
  box.showPopover();
}
function dismiss() { const box = $('notice'); if (box.matches(':popover-open')) box.hidePopover(); box.hidden = true; onNotice = null; }

/* ---------- shelf ---------- */
const count = n => `${n} disc${n === 1 ? '' : 's'}`;
const year = d => d.films[0]?.year || null;
const runtime = d => d.films.reduce((n, f) => n + (f.runtime || 0), 0);
const length = min => min ? `${Math.floor(min / 60) ? Math.floor(min / 60) + 'h ' : ''}${min % 60}m` : '';
const sortTitle = d => d.title.replace(/^(the|an?)\s+/i, '');
const byTitle = (a, b) => sortTitle(a).localeCompare(sortTitle(b), undefined, {numeric: true});
const SORTS = {title: byTitle, added: (a, b) => b.added.localeCompare(a.added) || b.id - a.id,
  year: (a, b) => (year(b) || 0) - (year(a) || 0) || byTitle(a, b), rating: (a, b) => b.rating - a.rating || byTitle(a, b),
  runtime: (a, b) => runtime(b) - runtime(a) || byTitle(a, b)};
const local = url => '/cover?u=' + encodeURIComponent(url);   // the app fetches it once and keeps it
const art = url => url ? `<img class="art" src="${esc(local(url))}" alt="" loading="lazy">` : `<span class="noart">${ico('disc')}</span>`;
const facts = d => [year(d), d.films.length > 1 ? `${d.films.length} films` : d.edition].filter(Boolean).join(' · ');

function visible() {
  const q = $('filter').value.trim().toLowerCase(), format = $('format').value;
  return discs.filter(d => d.status === view && (!format || d.format === format) && (!q ||
    [d.title, d.edition, d.upc, d.notes, ...d.films.flatMap(f => [f.title, f.director, f.genres])].join(' ').toLowerCase().includes(q)))
    .sort(SORTS[$('sort').value] || byTitle);
}
function render() {
  const list = visible(), total = discs.filter(d => d.status === view).length, mode = setting('mode', 'grid');
  $('nOwned').textContent = discs.filter(d => d.status === 'owned').length;
  $('nWanted').textContent = discs.filter(d => d.status === 'wanted').length;
  $('viewtitle').textContent = view === 'owned' ? 'Collection' : 'Wishlist';
  $('lcount').textContent = list.length === total ? count(total) : `${list.length} of ${total}`;
  const theme = setting('theme', 'auto');
  for (const [act, value] of [['view', view], ['mode', mode], ['theme', theme]])
    document.querySelectorAll(`[data-act=${act}]`).forEach(b => b.setAttribute('aria-pressed', b.dataset.value === value));
  const dark = theme === 'auto' ? matchMedia('(prefers-color-scheme:dark)').matches : theme === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  Android.theme(dark);
  $('list').innerHTML = !list.length ? empty(total) : mode === 'grid'
    ? `<div class="covers">${list.map(d => `<button class="gcard" data-act="open" data-id="${d.id}"><span class="frame">${art(d.cover)}<span class="tag">${esc(d.format)}</span>${
      d.rating ? `<span class="stars1" aria-label="${d.rating} stars">${ico('star')}${d.rating}</span>` : ''}</span>
      <span class="gtext"><span class="gname">${esc(d.title)}</span><span class="gsub">${esc(facts(d)) || '&nbsp;'}</span></span></button>`).join('')}</div>`
    : `<div class="rows">${list.map(d => `<button class="lrow" data-act="open" data-id="${d.id}"><span class="thumb">${art(d.cover)}</span>
      <span class="gtext"><span class="gname">${esc(d.title)}</span><span class="gsub">${esc([facts(d), length(runtime(d))].filter(Boolean).join(' · '))}</span></span>
      <span class="pill">${esc(d.format)}</span></button>`).join('')}</div>`;
  if ($('detail').open) discs.some(d => d.id === openId) ? renderDetail() : $('detail').close();
}
function empty(total) {
  if (total) return `<div class="empty">${ico('search')}<h2>Nothing matches</h2><p>Try fewer words or another format.</p></div>`;
  return view === 'owned'
    ? `<div class="empty">${ico('disc')}<h2>Your shelf is empty</h2><p>Scan the barcode on the back of a case to start.</p><button class="btn primary" data-act="scan">${ico('cam')}Scan barcode</button></div>`
    : `<div class="empty">${ico('heart')}<h2>Your wishlist is empty</h2><p>Scan or add a disc while this list is open.</p></div>`;
}

/* ---------- one disc ---------- */
function renderDetail() {
  const d = discs.find(x => x.id === openId), one = d.films.length === 1 ? d.films[0] : null;
  const top = `<div class="inner"><button class="btn quiet" data-act="${editing ? 'cancel-edit' : 'close'}">${ico('back')}${editing ? 'Cancel' : 'Close'}</button>`;
  if (editing) {
    $('detailbody').innerHTML = `${top}<form id="editform" class="edit">
      <label class="field"><span>Title</span><input name="title" required maxlength="200" value="${esc(d.title)}"></label>
      <label class="field"><span>Format</span><select name="format">${FORMATS.map(f => `<option${f === d.format ? ' selected' : ''}>${f}</option>`).join('')}</select></label>
      <label class="field"><span>Edition</span><input name="edition" maxlength="200" placeholder="Steelbook, Criterion…" value="${esc(d.edition)}"></label>
      <label class="field"><span>Notes</span><textarea name="notes" maxlength="2000" placeholder="Where it is, who borrowed it…">${esc(d.notes)}</textarea></label>
      <button class="btn primary">Save</button></form></div>`;
    return;
  }
  const meta = [['Format', d.format], ['Year', year(d)], ['Length', length(runtime(d))], ['Rated', one?.rated], ['Genre', one?.genres, 1],
    ['Director', one?.director, 1], ['Barcode', d.upc], ['Added', d.added]].filter(m => m[1]);
  $('detailbody').innerHTML = `${top}<div class="dart">${art(d.cover)}</div><h2 class="dtitle">${esc(d.title)}</h2>
    ${d.edition ? `<p class="dsub">${esc(d.edition)}</p>` : ''}
    <dl class="meta">${meta.map(([k, v, wide]) => `<div${wide ? ' class="wide"' : ''}><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
    ${d.status === 'owned' ? `<div class="rate"><span>Rating</span><span role="group" aria-label="Rating">${[1, 2, 3, 4, 5].map(n =>
      `<button data-act="rate" data-value="${n}" class="${n <= d.rating ? 'on' : ''}" aria-pressed="${n === d.rating}" aria-label="${n} star${n > 1 ? 's' : ''}">${ico('star')}</button>`).join('')}</span></div>` : ''}
    ${d.notes ? `<p class="notes">${esc(d.notes)}</p>` : ''}
    ${one ? (one.plot ? `<div class="film"><p>${esc(one.plot)}</p></div>` : '') : d.films.map(f =>
      `<div class="film"><b>${esc(f.title)}</b> <span class="gsub">${esc([f.year, length(f.runtime)].filter(Boolean).join(' · '))}</span><p>${esc(f.plot)}</p></div>`).join('')}
    <div class="acts">${d.films.length ? '' : '<button class="btn primary" data-act="identify">Find movie details</button>'}
      <button class="btn${d.status === 'wanted' ? ' primary' : ''}" data-act="move">${d.status === 'wanted' ? 'I own this now' : 'Move to wishlist'}</button>
      <button class="btn" data-act="edit">Edit</button><button class="btn quiet danger" data-act="remove">Remove</button></div></div>`;
}

/* ---------- adding ---------- */
const nextId = () => Math.max(0, ...discs.map(d => d.id)) + 1;
function openAdd(next, hint = '') {
  job = {upc: '', format: 'Blu-ray', discId: null, films: null, title: '', ...next};
  $('addtitle').textContent = job.discId ? 'Find movie details' : 'Add a disc';
  $('scanhero').hidden = !!(job.discId || job.upc);
  $('addhint').textContent = hint;
  $('query').value = job.title;
  renderMatches();
  if (!$('add').open) $('add').showModal(); placeNotice();
}
function renderMatches() {
  const films = job.films || [];
  const typed = job.title && !job.discId ? `<div class="cand"><span class="thumb">${art(null)}</span><span><b>${esc(job.title)}</b><small>Add with just this title</small></span>
    <button class="btn" data-act="add-typed">Add</button></div>` : '';
  const later = job.upc && !job.discId && !job.title ? `<div class="acts"><button class="btn" data-act="add-later">Save barcode, name it later</button></div>` : '';
  $('matches').innerHTML = films.map((f, i) => `<div class="cand"><span class="thumb">${art(f.poster)}</span>
    <span><b>${esc(f.title)}</b><small>${esc([f.year, f.type === 'Series' ? 'Series' : '', f.director].filter(Boolean).join(' · '))}</small></span>
    <button class="btn primary" data-act="pick" data-value="${i}">${job.discId ? 'Use' : 'Add'}</button></div>`).join('') + typed + later;
}
/* Shows progress, and drops the answer if a newer lookup or a closed dialog has replaced it. */
async function look(message, work) {
  const mine = ++looking;
  notify(message);
  try {
    const result = await work();
    if (mine !== looking) return undefined;
    dismiss();
    return result;
  } catch (e) {
    if (mine !== looking) return undefined;
    dismiss();
    return {error: e instanceof LookupError ? e.message : 'The lookup failed. Try again.'};
  }
}
async function fromBarcode(raw) {
  const upc = canonical(raw);
  if (!validGtin(upc)) { notify('That is not a movie barcode. Try the one on the back of the case.', 'error'); return; }
  const have = discs.find(d => d.upc === upc);
  if (have) {
    if (have.status === 'wanted' && view === 'owned')
      notify(`${have.title} is on your wishlist.`, 'warning', 'I own it now', () => change(`${have.title} moved to your collection.`, patch(have.id, {status: 'owned'})));
    else notify(`${have.title} is already ${have.status === 'owned' ? 'on your shelf' : 'on your wishlist'}.`, 'warning', 'Add another',
      () => addDisc({...have, id: null, rating: 0, notes: '', added: '', status: view}));
    return;
  }
  const r = await look('Looking up the barcode…', () => lookup().byBarcode(upc));
  if (r === undefined) return;
  if (r?.disc) { addDisc(r.disc); return; }
  if (r?.error) openAdd({upc}, `${r.error} You can also type the title.`);
  else if (r) openAdd({upc, ...r}, r.films.length ? 'Which one is it? The barcode only gave a shop listing.' : 'The barcode only gave a shop listing. Check the title.');
  else openAdd({upc}, `No match for ${upc}. Type the title from the case.`);
}
function addDisc(fields) {
  const disc = cleanDisc({status: view, ...fields, id: nextId()});
  if (!change(`Added ${disc.title} (${disc.format}).`, [...discs, disc])) return;
  $('add').close();
  if ($('keep').checked) Android.scan();
}
async function pick(film) {
  const mine = job;
  const full = await look('Getting the details…', () => lookup().details(film));
  if (full === undefined || job !== mine) return;
  const chosen = full.error ? film : full;
  if (!mine.discId) { addDisc({title: chosen.title, upc: mine.upc, format: mine.format, cover: chosen.poster, films: [chosen]}); return; }
  const d = discs.find(x => x.id === mine.discId);
  if (d && change(`Details added to ${chosen.title}.`, patch(d.id, {title: chosen.title, cover: d.cover || chosen.poster, films: [chosen]}))) $('add').close();
}

/* ---------- input ---------- */
/* Back closes the top layer first. Android leaves the app only when this reports nothing was open. */
function goBack() {
  if (editing) { editing = false; renderDetail(); return true; }
  const top = [...document.querySelectorAll('dialog[open]')].at(-1);
  top?.close();
  return !!top;
}
const actions = {
  scan: () => Android.scan(),
  'open-add': () => openAdd({}),
  'open-settings': () => { $('tmdbkey').value = setting('tmdb', ''); $('settings').showModal(); placeNotice(); },
  close: el => el.closest('dialog').close(),
  dismiss,
  view: el => { view = el.dataset.value; render(); },
  mode: el => { localStorage.setItem('mode', el.dataset.value); render(); },
  theme: el => { localStorage.setItem('theme', el.dataset.value); render(); },
  open: el => { openId = +el.dataset.id; editing = false; renderDetail(); $('detail').showModal(); placeNotice(); $('detail').scrollTop = 0; },
  rate: el => { const d = discs.find(x => x.id === openId), n = +el.dataset.value; save(patch(openId, {rating: n === d.rating ? 0 : n})); },
  edit: () => { editing = true; renderDetail(); },
  'cancel-edit': goBack,
  move: () => { const d = discs.find(x => x.id === openId), to = d.status === 'owned' ? 'wanted' : 'owned';
    change(`${d.title} moved to your ${to === 'owned' ? 'collection' : 'wishlist'}.`, patch(d.id, {status: to})); },
  remove: () => { const d = discs.find(x => x.id === openId); change(`Removed ${d.title}.`, discs.filter(x => x !== d)); },
  identify: () => { const d = discs.find(x => x.id === openId); openAdd({discId: d.id, title: d.title.startsWith('Disc ') ? '' : d.title}); },
  pick: el => pick(job.films[+el.dataset.value]),
  'add-typed': () => addDisc({title: job.title, upc: job.upc, format: job.format}),
  'add-later': () => addDisc({title: 'Disc ' + job.upc, upc: job.upc}),
  export: () => Android.exportFile(`disc-shelf-${new Date().toLocaleDateString('en-CA')}.json`, writeCollection(discs)),
  import: () => Android.importFile(),
};
document.addEventListener('click', e => {
  if (e.target.id === 'noticeact') { const act = onNotice; dismiss(); act?.(); return; }
  const el = e.target.closest('[data-act]');
  if (el) actions[el.dataset.act](el);
  else if (e.target.tagName === 'DIALOG') e.target.close();
});
document.addEventListener('submit', async e => {
  e.preventDefault();
  if (e.target.id === 'editform') {
    const f = Object.fromEntries(new FormData(e.target));
    if (!f.title.trim()) return;
    editing = false;
    if (!change('Changes saved.', patch(openId, f))) editing = true;
  } else if (e.target.id === 'keyform') {
    localStorage.setItem('tmdb', $('tmdbkey').value.trim());
    notify($('tmdbkey').value.trim() ? 'TMDB key saved.' : 'TMDB key removed.', 'success');
  } else if (e.target.id === 'find') {
    const q = $('query').value.trim(), mine = job;
    if (!q) return;
    if (/^[\d\s-]{8,}$/.test(q) && !job.discId) { fromBarcode(q.replace(/\D/g, '')); return; }
    const films = await look('Searching…', () => lookup().byTitle(q));
    if (films === undefined || job !== mine) return;
    job.title = q;
    job.films = films.error ? [] : films;
    $('addhint').textContent = films.error || (films.length ? '' : `No movie found for “${q}”.${setting('tmdb', '') ? '' : ' A free TMDB key in Settings finds many more.'}`);
    renderMatches();
  }
});
document.addEventListener('error', e => {   // a cover that cannot load, for example offline
  if (e.target.classList?.contains('art')) e.target.outerHTML = art(null);
}, true);
document.addEventListener('close', placeNotice, true);
// This event arrives late, so by now the next scan may already have reopened the dialog.
$('add').addEventListener('close', () => { if (!$('add').open) job = null; });
$('detail').addEventListener('close', () => { editing = false; });
$('filter').addEventListener('input', render);
for (const id of ['format', 'sort']) $(id).addEventListener('change', render);
matchMedia('(prefers-color-scheme:dark)').addEventListener('change', render);

$('format').innerHTML = '<option value="">All formats</option>' + FORMATS.map(f => `<option>${f}</option>`).join('');
try { discs = readCollection(Android.load()); } catch { locked = true; }
render();
if (locked) notify('Your saved collection could not be read. It has not been changed. Restore a backup in Settings.', 'error');
