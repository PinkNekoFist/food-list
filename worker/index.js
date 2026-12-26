// Stores visited marks, notes, deletions and, once the owner moves them here, the places themselves.
// Everyone who is signed in can see all marks and notes, but can change only their own.
//   GET /places               public: { ready, places, hidden, lists }; until ready is true, the page uses places.json.
//                             lists holds the { name, ids } of the places in each Google Maps list
//   POST /places              owner: move places here { places, done }, in parts; done makes them the list in use
//   PUT /places/<place>       owner: add or replace one place; friends: add a new one, never replace
//   PUT /places/<place>?change owner: change only the given fields of one place; null removes a field
//   DELETE /places/<place>    owner: remove one place for good; { hidden } below can be undone
//   GET /link?url=            signed in: the full address behind a Google Maps short link
//   GET /marks                signed in: who I am, all users, marks, deleted places and who added which place
//   PUT /marks/<place>        signed in: change my { visited, rating, note }; the owner can also change { hidden }
//   GET /list                 owner: { lists, auto, waiting, skipped } of the Google Maps lists to check
//   PUT /list                 owner: change { add, remove, auto }: the link of a list to follow, the ID of one to
//                             stop following; auto checks them on the schedule in wrangler.jsonc
//   POST /list                owner: check the lists now; new places wait until the owner confirms them, and
//                             places that were taken out of the lists are marked for the owner to delete
//   POST /list/add            owner: add waiting places { ids }, with the confirmed { cats, tags } of each
//   POST /list/read           signed in: { places } of any list { url } that are not here yet; nothing is stored
//   POST /suggest             signed in: suggest categories and tags for one place, to confirm on the page
//   POST /list/skip           owner: do not suggest places { ids } again, or { ids: [] } to forget all skipped ones
//   GET /photos/<id>          signed in: one photo of a note, as Base64 text
//   PUT /photos/<id>?place=   signed in: add a photo to my note
//   DELETE /photos/<id>       signed in: remove my photo
//   POST /users               owner: add a friend { name } and get the password
//   PUT /users/<id>           owner: { name } to rename, or { newKey: true } to replace the password
//   DELETE /users/<id>        owner: remove a friend and everything they wrote
const MAX_NOTE = 2000;
const MIN_KEY = 20;
const MAX_NAME = 20;
const MAX_FRIENDS = 30;
const MAX_PHOTO = 700000; // Base64 characters, about 500 KB
const MAX_PHOTOS = 6; // per user and place
const MAX_FRIEND_PHOTOS = 200; // per friend, so nobody can fill the free database by accident
const MAX_FRIEND_PLACES = 200; // per friend, counting places that were deleted later
const MAX_PLACE = 500000; // characters, including a small photo
const SHORT_LINKS = ['maps.app.goo.gl', 'goo.gl'];
const GOOGLE = /^(www\.|maps\.)?google\.(com|[a-z]{2}|com?\.[a-z]{2})$/;
const OWNER = 'owner';

class Refused extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}
const badRequest = () => new Refused(400, 'bad_request');
const notFound = () => new Refused(404, 'not_found');

const digest = (s) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
const hex = (buffer) =>
  [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
// 24 letters and digits without look-alikes: over 130 bits, so a fast hash is safe to store.
function newKey() {
  const letters = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 56 characters
  let key = '';
  while (key.length < 24)
    for (const b of crypto.getRandomValues(new Uint8Array(32)))
      if (b < 224 && key.length < 24) key += letters[b % 56];
  return key;
}

async function signIn(request, env) {
  const given = await digest((request.headers.get('Authorization') || '').replace(/^Bearer /, ''));
  // Compare digests so the time taken does not reveal how much of the key was right.
  if (crypto.subtle.timingSafeEqual(given, await digest(env.SYNC_KEY))) return OWNER;
  const user = await env.DB.prepare('SELECT id FROM users WHERE key_hash = ?')
    .bind(hex(given))
    .first();
  if (!user) throw new Refused(401, 'wrong_key');
  return user.id;
}

async function readJson(request) {
  let body;
  try {
    body = await request.json();
  } catch (e) {
    throw badRequest();
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badRequest();
  return body;
}

async function readAll(db, me) {
  const [users, marks, photos, hidden, waiting, left, added] = await db.batch([
    db.prepare('SELECT id, name FROM users ORDER BY created, id'),
    db.prepare('SELECT user, id, visited, rating, note FROM marks'),
    db.prepare('SELECT id, user, place FROM photos ORDER BY created, id'),
    db.prepare('SELECT id FROM hidden'),
    db.prepare(
      `SELECT COUNT(*) AS n FROM settings, json_each(settings.value) AS w
       WHERE settings.key = 'waiting' AND json_extract(w.value, '$.id') NOT IN (SELECT id FROM places)`,
    ),
    db.prepare("SELECT value FROM settings WHERE key = 'left'"),
    db.prepare('SELECT id, added_by FROM places WHERE added_by IS NOT NULL'),
  ]);
  const all = new Map();
  const entry = (user, id) => {
    const k = JSON.stringify([user, id]);
    if (!all.has(k)) all.set(k, { user, id, visited: false, rating: 0, note: '', photos: [] });
    return all.get(k);
  };
  for (const r of marks.results)
    Object.assign(entry(r.user, r.id), {
      visited: !!r.visited,
      rating: r.rating,
      note: r.note,
    });
  for (const r of photos.results) entry(r.user, r.place).photos.push(r.id);
  return {
    me: { ...users.results.find((u) => u.id === me), owner: me === OWNER },
    users: users.results,
    hidden: hidden.results.map((r) => r.id),
    waiting: me === OWNER ? waiting.results[0].n : 0, // new places from the list to confirm
    left: me === OWNER ? JSON.parse(left.results[0]?.value || '[]') : [], // not in the list anymore
    marks: [...all.values()],
    // place ID -> ID of the friend who added it; all other places are the owner's
    added: Object.fromEntries(added.results.map((r) => [r.id, r.added_by])),
  };
}

async function putMark(request, db, me, id) {
  if (!id || id.length > 200) throw badRequest();
  const patch = {};
  let hidden = null;
  for (const [k, v] of Object.entries(await readJson(request))) {
    if (k === 'visited' && typeof v === 'boolean') patch.visited = v ? 1 : 0;
    else if (k === 'rating' && [-1, 0, 1].includes(v)) patch.rating = v;
    else if (k === 'note' && typeof v === 'string' && v.length <= MAX_NOTE) patch.note = v.trim();
    else if (k === 'hidden' && typeof v === 'boolean') hidden = v;
    else throw badRequest();
  }
  if (hidden !== null && me !== OWNER) throw new Refused(403, 'owner_only');
  // Field names come from the fixed list above, never from the request.
  const fields = Object.keys(patch);
  const steps = [];
  if (fields.length)
    steps.push(
      db
        .prepare(
          `INSERT INTO marks (user, id, ${fields.join(', ')}) VALUES (?, ?${', ?'.repeat(fields.length)})
           ON CONFLICT (user, id) DO UPDATE SET ${fields.map((f) => `${f} = excluded.${f}`).join(', ')}`,
        )
        .bind(me, id, ...Object.values(patch)),
      db
        .prepare(
          "DELETE FROM marks WHERE user = ? AND id = ? AND visited = 0 AND rating = 0 AND note = ''",
        )
        .bind(me, id),
    );
  if (hidden === true) steps.push(db.prepare('INSERT OR IGNORE INTO hidden VALUES (?)').bind(id));
  if (hidden === false) steps.push(db.prepare('DELETE FROM hidden WHERE id = ?').bind(id));
  if (!steps.length) throw badRequest();
  await db.batch(steps);
  return { ok: true };
}

async function handlePhoto(request, db, me, id, place) {
  if (!/^[\w-]{8,64}$/.test(id)) throw badRequest();
  if (request.method === 'GET') {
    const row = await db.prepare('SELECT data FROM photos WHERE id = ?').bind(id).first();
    if (!row) throw notFound();
    return row.data;
  }
  if (request.method === 'DELETE') {
    await db.prepare('DELETE FROM photos WHERE id = ? AND user = ?').bind(id, me).run();
    return { ok: true };
  }
  if (request.method !== 'PUT') throw notFound();
  if (!place || place.length > 200 || Number(request.headers.get('Content-Length')) > MAX_PHOTO)
    throw badRequest();
  const data = await request.text();
  // Every Base64 JPEG starts with "/9j/".
  if (data.length > MAX_PHOTO || !/^\/9j\/[A-Za-z0-9+/]+=*$/.test(data)) throw badRequest();
  // Sending the same photo again changes nothing, so the page can safely retry.
  const { meta } = await db
    .prepare(
      `INSERT INTO photos (id, user, place, data, created) SELECT ?1, ?2, ?3, ?4, ?5
       WHERE (SELECT COUNT(*) FROM photos WHERE user = ?2 AND place = ?3) < ?6
         AND (?2 = '${OWNER}' OR (SELECT COUNT(*) FROM photos WHERE user = ?2) < ?7)
       ON CONFLICT (id) DO NOTHING`,
    )
    .bind(id, me, place, data, Date.now(), MAX_PHOTOS, MAX_FRIEND_PHOTOS)
    .run();
  if (!meta.changes) {
    const same = await db
      .prepare('SELECT 1 FROM photos WHERE id = ? AND user = ? AND place = ?')
      .bind(id, me, place)
      .first();
    if (!same) throw new Refused(409, 'too_many_photos');
  }
  return { ok: true };
}

const ready = (db) =>
  db.prepare("SELECT 1 FROM settings WHERE key = 'places' AND value = 'ready'").first();

async function readPlaces(db) {
  const [state, places, hidden, ids] = await db.batch([
    db.prepare("SELECT 1 FROM settings WHERE key = 'places' AND value = 'ready'"),
    db.prepare('SELECT data FROM places ORDER BY position, id'),
    db.prepare('SELECT id FROM hidden'),
    db.prepare("SELECT id, json_extract(data, '$.placeId') AS placeId FROM places"),
  ]);
  const isReady = state.results.length > 0;
  // Each row already is JSON, so join the rows instead of parsing and writing them again.
  const list = isReady ? places.results.map((r) => r.data).join(',') : '';
  const gone = JSON.stringify(hidden.results.map((r) => r.id));
  // Only places that were added are public, and never the link of a list.
  const lists = [];
  for (const { name, now } of isReady ? await getLists(db) : []) {
    const inList = new Set(now);
    const here = ids.results.filter((p) => inList.has(p.id) || inList.has(p.placeId));
    if (name && here.length) lists.push({ name, ids: here.map((p) => p.id) });
  }
  const more = `"hidden":${gone},"lists":${JSON.stringify(lists)}`;
  return new Response(`{"ready":${isReady},${more},"places":[${list}]}`, {
    headers: { 'Content-Type': 'application/json' },
  });
}

function checkPlace(p) {
  const text = (v, max) => typeof v === 'string' && v.trim() && v.length <= max;
  if (!p || typeof p !== 'object' || !text(p.id, 200) || !text(p.name, 200)) throw badRequest();
  const data = JSON.stringify(p);
  if (data.length > MAX_PLACE) throw new Refused(413, 'place_too_big');
  return data;
}

async function handlePlaces(request, db, id, change) {
  const { method } = request;
  if (method === 'POST' && !id) {
    const { places, done } = await readJson(request);
    if (!Array.isArray(places)) throw badRequest();
    places.forEach(checkPlace);
    // Moving again would bring back places that were removed since.
    if (await ready(db)) throw new Refused(409, 'already_moved');
    const steps = [
      db
        .prepare(
          `INSERT INTO places (id, position, data)
           SELECT json_extract(value, '$.id'), (SELECT COALESCE(MAX(position), 0) FROM places) + key + 1, value
           FROM json_each(?) WHERE true
           ON CONFLICT (id) DO UPDATE SET data = excluded.data`,
        )
        .bind(JSON.stringify(places)),
    ];
    if (done === true)
      steps.push(db.prepare("INSERT OR REPLACE INTO settings VALUES ('places', 'ready')"));
    await db.batch(steps);
    return { ok: true };
  }
  if (!id) throw notFound();
  if (method === 'PUT') {
    const place = await readJson(request);
    if (change) {
      // Only these fields change, so an older page cannot undo what was added elsewhere.
      const fields = checkPlace({ name: 'unchanged', ...place, id });
      const patch = JSON.stringify({ ...JSON.parse(fields), name: place.name });
      const { meta } = await db
        .prepare('UPDATE places SET data = json_patch(data, ?) WHERE id = ?')
        .bind(patch, id)
        .run();
      if (!meta.changes) throw notFound();
      return { ok: true };
    }
    const data = checkPlace(place);
    if (place.id !== id) throw badRequest();
    if (!(await ready(db))) throw new Refused(409, 'not_moved');
    let saved = data;
    if (place.hours === undefined && /^\d{1,20}$/.test(id)) {
      const existing = await db.prepare('SELECT 1 FROM places WHERE id = ?').bind(id).first();
      if (!existing) {
        const info = await readPlace(id);
        if (info?.parsedHours) saved = checkPlace({ ...place, hours: info.parsedHours });
      }
    }
    // New places go first.
    await db
      .prepare(
        `INSERT INTO places (id, position, data)
         VALUES (?, (SELECT COALESCE(MIN(position), 0) FROM places) - 1, ?)
         ON CONFLICT (id) DO UPDATE SET data = excluded.data`,
      )
      .bind(id, saved)
      .run();
    return { ok: true };
  }
  if (method === 'DELETE') {
    await db.batch([
      db.prepare('DELETE FROM places WHERE id = ?').bind(id),
      db.prepare('DELETE FROM hidden WHERE id = ?').bind(id),
      db.prepare('DELETE FROM marks WHERE id = ?').bind(id),
      db.prepare('DELETE FROM photos WHERE place = ?').bind(id),
    ]);
    return { ok: true };
  }
  throw notFound();
}

// Friends can add places but not change them. Keep only known fields in the expected format, because one bad
// place would be shown to everyone.
function friendPlace(p, id) {
  const text = (v, max) => typeof v === 'string' && v.length <= max;
  const texts = (v, max) =>
    Array.isArray(v) && v.length <= max && v.every((x) => text(x, 40) && x.trim());
  const google = /^\d{1,20}$/.test(id); // otherwise the page made up an ID, as the link has none
  if (!p || typeof p !== 'object' || p.id !== id || !(google || /^p[0-9a-z]{1,20}$/.test(id)))
    throw badRequest();
  const { name, url, placeId, lat, lng, city = '', cats, tags = [], note = '' } = p;
  if (!text(name, 200) || !name.trim() || !text(city, 40) || !text(note, MAX_NOTE))
    throw badRequest();
  if (!texts(cats, 20) || !cats.length || !texts(tags, 20)) throw badRequest();
  const place = { id, name: name.trim(), url: 'https://maps.google.com/?cid=' + id, cats, tags };
  if (!google) {
    const link = text(url, 2000) && URL.canParse(url) ? new URL(url) : null;
    if (link?.protocol !== 'https:') throw badRequest();
    if (!GOOGLE.test(link.hostname) && !SHORT_LINKS.includes(link.hostname)) throw badRequest();
    place.url = link.href;
  }
  if (placeId !== undefined) {
    if (!text(placeId, 300) || !/^[\w-]+$/.test(placeId)) throw badRequest();
    place.placeId = placeId;
  }
  if (lat !== undefined || lng !== undefined) {
    if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) throw badRequest();
    if (typeof lat !== 'number' || typeof lng !== 'number') throw badRequest();
    Object.assign(place, { lat, lng });
  }
  if (city.trim()) place.city = city.trim();
  if (note.trim()) place.note = note.trim();
  return { ...place, source: 'web' };
}

async function addAsFriend(request, db, me, id) {
  const place = friendPlace(await readJson(request), id);
  if (!(await ready(db))) throw new Refused(409, 'not_moved');
  const known = db.prepare('SELECT 1 FROM places WHERE id = ?').bind(id);
  if (await known.first()) throw new Refused(409, 'already_added');
  await attachHours([place]);
  const count = 'added:' + me;
  const [added] = await db.batch([
    db
      .prepare(
        `INSERT INTO places (id, position, data, added_by)
         SELECT ?, (SELECT COALESCE(MIN(position), 0) FROM places) - 1, ?, ?
         WHERE COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key = ?), 0) < ?
         ON CONFLICT (id) DO NOTHING`,
      )
      .bind(id, JSON.stringify(place), me, count, MAX_FRIEND_PLACES),
    // Count it only if the statement above added it.
    db
      .prepare(
        `INSERT INTO settings (key, value) SELECT ?, '1' WHERE changes() = 1
         ON CONFLICT (key) DO UPDATE SET value = CAST(value AS INTEGER) + 1`,
      )
      .bind(count),
  ]);
  if (!added.meta.changes)
    throw new Refused(409, (await known.first()) ? 'already_added' : 'too_many_places');
  return { ok: true };
}

// Browsers may not follow Google's short links themselves. Only Google addresses are ever opened.
async function openLink(link) {
  let url;
  for (let i = 0; i < 5; i++) {
    try {
      url = new URL(link, url);
    } catch (e) {
      throw badRequest();
    }
    if (url.protocol !== 'https:') throw badRequest();
    if (GOOGLE.test(url.hostname)) return { url: url.href };
    if (!SHORT_LINKS.includes(url.hostname)) throw badRequest();
    const reply = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(8000) });
    link = reply.headers.get('Location');
    if (!link) break;
  }
  throw new Refused(404, 'link_not_found');
}

// ---- Google Maps lists ----
const LIST_MAX = 500;
const MAX_LISTS = 10;
const getSetting = (db, key) =>
  db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first('value');
const setStatement = (db, key, value) =>
  db.prepare('INSERT OR REPLACE INTO settings VALUES (?, ?)').bind(key, JSON.stringify(value));

const listId = (url) => {
  let text = url;
  try {
    text = decodeURIComponent(url);
  } catch (e) {}
  const m =
    text.match(/\/placelists\/list\/([\w-]+)/) ||
    (!text.includes('/maps/place/') && text.match(/!11m\d+!2s([\w-]{15,})/));
  return m ? m[1] : '';
};

// The same format as place_id() in tools/store.py: two 64-bit numbers in a small binary message.
function placeId(a, b) {
  const bytes = new Uint8Array(20);
  const view = new DataView(bytes.buffer);
  bytes.set([0x0a, 0x12, 0x09]);
  view.setBigUint64(3, a, true);
  bytes[11] = 0x11;
  view.setBigUint64(12, b, true);
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

// Read a public list through the undocumented endpoint the Google Maps page uses. It may stop working.
async function readList(id) {
  const query = new URLSearchParams({
    authuser: '0',
    hl: 'zh-TW',
    pb: `!1m4!1s${id}!2e1!3m1!1e1!2e2!3e2!4i${LIST_MAX}`,
  });
  let items, title;
  try {
    const reply = await fetch('https://www.google.com/maps/preview/entitylist/getlist?' + query, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      redirect: 'manual',
      signal: AbortSignal.timeout(20000),
    });
    if (!reply.ok) throw Error('HTTP ' + reply.status);
    const text = await reply.text();
    const data = JSON.parse(text.slice(text.indexOf('\n') + 1))[0];
    if (typeof data[4] !== 'string') throw Error('unexpected format');
    items = data[8] || [];
    title = data[4].trim().slice(0, 60);
  } catch (e) {
    console.error('Cannot read the list:', e.message);
    throw new Refused(502, 'list_unreadable');
  }
  const places = [];
  let failed = 0;
  for (const x of items) {
    try {
      const [a, b] = x[1][6].map((n) => BigInt.asUintN(64, BigInt(n)));
      const [lat, lng] = [x[1][5][2], x[1][5][3]].map((n) => Math.round(n * 1e6) / 1e6);
      const name = x[2].trim().slice(0, 200);
      if (!name || !Number.isFinite(lat) || !Number.isFinite(lng)) throw Error('incomplete');
      const place = { id: String(b), placeId: placeId(a, b), name };
      Object.assign(place, { url: 'https://maps.google.com/?cid=' + b, lat, lng });
      place.cats = ['未分類'];
      if (typeof x[3] === 'string' && x[3].trim()) place.note = x[3].trim().slice(0, 2000);
      places.push(place);
    } catch (e) {
      failed++;
    }
  }
  return { title, places, failed, total: items.length };
}

const getJson = async (db, key) => JSON.parse((await getSetting(db, key)) || '[]');

// Leave out places that are already here. Deleted places count as here, so they are not suggested again.
async function onlyNew(db, places) {
  const { results } = await db
    .prepare(
      `SELECT id, json_extract(data, '$.placeId') AS placeId, json_extract(data, '$.name') AS name,
              json_extract(data, '$.lat') AS lat, json_extract(data, '$.lng') AS lng FROM places`,
    )
    .all();
  const known = new Set(results.flatMap((r) => [r.id, r.placeId]).filter(Boolean));
  // Places added from a link without an ID can only be recognized by name and location, as in app.js.
  const unnumbered = results.filter((r) => !r.placeId && !/^\d+$/.test(r.id) && r.lat && r.lng);
  const near200 = (a, b) =>
    Math.hypot(a.lat - b.lat, (a.lng - b.lng) * Math.cos((b.lat * Math.PI) / 180)) < 0.0018;
  return places.filter((p) => {
    if (known.has(p.id) || known.has(p.placeId)) return false;
    if (unnumbered.some((r) => r.name.trim() === p.name && near200(r, p))) return false;
    known.add(p.id);
    return true;
  });
}

// The lists to check: { id, name, now, seen, last }. "now" holds the IDs that were in the list at its last check and
// "seen" those of all checks. The settings 'list' and 'seen' are from when there was only one list.
async function getLists(db) {
  const saved = await getSetting(db, 'lists');
  if (saved) return JSON.parse(saved);
  const id = listId((await getSetting(db, 'list')) || '');
  if (!id) return [];
  const before = JSON.parse((await getSetting(db, 'seen')) || 'null');
  const last = JSON.parse((await getSetting(db, 'last')) || 'null');
  return [{ id, name: '', now: [], seen: before?.list === id ? before.ids : [], last }];
}
const known = (p) => [p.id, p.placeId].filter(Boolean);

// Note which places were in a list at an earlier check and are in none anymore, so the page can offer to delete them.
// Nothing is deleted here. Places added on the page have source 'web' and are left alone.
async function findLeft(db, lists) {
  const old = await getJson(db, 'left');
  const sets = lists.map((l) => ({
    now: new Set(l.now),
    seen: new Set(l.seen),
    complete: !!l.last?.complete,
  }));
  const { results } = await db
    .prepare(
      `SELECT id, json_extract(data, '$.placeId') AS placeId FROM places
       WHERE json_extract(data, '$.source') IS NOT 'web'`,
    )
    .all();
  const left = results.filter((p) => {
    const has = (set) => known(p).some((x) => set.has(x));
    const from = sets.filter((l) => has(l.seen));
    if (!from.length || sets.some((l) => has(l.now))) return false;
    // A list that could not be read completely says nothing new.
    return from.every((l) => l.complete) || old.includes(p.id);
  });
  return setStatement(
    db,
    'left',
    left.map((p) => p.id),
  );
}

// Find places that are in the lists but not here. They are neither public nor added until the owner confirms them.
async function checkLists(db) {
  if (!(await ready(db))) throw new Refused(409, 'not_moved');
  const before = await getLists(db);
  if (!before.length) throw new Refused(400, 'no_list');
  const checked = new Map();
  const found = [];
  const waited = await getJson(db, 'waiting');
  for (const list of before) {
    const last = { at: Date.now() };
    try {
      const { title, places, failed, total } = await readList(list.id);
      const now = places.flatMap(known);
      last.complete = !failed && total > 0 && total < LIST_MAX;
      Object.assign(last, { total, failed });
      found.push(...places);
      checked.set(list.id, {
        id: list.id,
        name: title || list.name,
        now,
        seen: [...new Set([...list.seen, ...now])],
        last,
      });
    } catch (e) {
      last.error = e instanceof Refused ? e.message : 'server_error';
      checked.set(list.id, { ...list, last });
      const now = new Set(list.now);
      found.push(...waited.filter((p) => now.has(p.id)));
    }
  }
  // Leave out lists that were removed meanwhile, and keep those that were added.
  const lists = (await getLists(db)).map((l) => checked.get(l.id) || l);
  const skipped = new Set(await getJson(db, 'skipped'));
  const kept = new Set(lists.flatMap((l) => l.now));
  const fresh = (await onlyNew(db, found)).filter((p) => !skipped.has(p.id) && kept.has(p.id));
  await db.batch([
    setStatement(db, 'waiting', fresh),
    setStatement(db, 'lists', lists),
    await findLeft(db, lists),
  ]);
  const results = [...checked.values()];
  if (results.every((l) => l.last.error)) throw new Refused(502, results[0].last.error);
}

// The ID of the list behind a link, which can be a short one.
async function openList(link) {
  let id;
  try {
    id = listId((await openLink(link.trim())).url);
  } catch (e) {
    throw e.status === 400 ? new Refused(400, 'not_a_list') : e;
  }
  if (!id) throw new Refused(400, 'not_a_list');
  return id;
}

async function newInList(db, { url }) {
  if (typeof url !== 'string') throw badRequest();
  if (!(await ready(db))) throw new Refused(409, 'not_moved');
  const { places, failed, total } = await readList(await openList(url));
  return { places: await onlyNew(db, places), failed, total };
}

async function changeLists(db, { add = '', remove = '', auto }) {
  if (![add, remove].every((x) => typeof x === 'string')) throw badRequest();
  if (auto !== undefined && typeof auto !== 'boolean') throw badRequest();
  const id = add.trim() && (await openList(add));
  let lists = await getLists(db);
  if (id && !lists.some((l) => l.id === id)) {
    if (lists.length >= MAX_LISTS) throw new Refused(409, 'too_many_lists');
    lists.push({ id, name: '', now: [], seen: [], last: null });
  }
  const steps = [];
  if (remove) {
    lists = lists.filter((l) => l.id !== remove);
    const kept = new Set(lists.flatMap((l) => l.now));
    const waiting = (await getJson(db, 'waiting')).filter((p) => kept.has(p.id));
    steps.push(setStatement(db, 'waiting', waiting), await findLeft(db, lists));
  }
  steps.push(setStatement(db, 'lists', lists));
  if (auto !== undefined)
    steps.push(
      db.prepare("INSERT OR REPLACE INTO settings VALUES ('auto', ?)").bind(auto ? '1' : ''),
    );
  await db.batch(steps);
}

const isCats = (x) =>
  Array.isArray(x) &&
  x.length <= 20 &&
  x.every((c) => typeof c === 'string' && c.trim() && c.length <= 40);

async function confirmList(db, action, { ids, cats = {}, tags = {} }) {
  if (!Array.isArray(ids) || !ids.every((x) => typeof x === 'string')) throw badRequest();
  for (const x of [cats, tags])
    if (!x || typeof x !== 'object' || !Object.values(x).every(isCats)) throw badRequest();
  const given = (x, id) => (Object.hasOwn(x, id) && x[id].length ? x[id] : undefined);
  const chosen = new Set(ids);
  const waiting = await getJson(db, 'waiting');
  const rest = setStatement(
    db,
    'waiting',
    waiting.filter((p) => !chosen.has(p.id)),
  );
  if (action === 'skip') {
    const skipped = ids.length ? [...new Set([...(await getJson(db, 'skipped')), ...ids])] : [];
    await db.batch([rest, setStatement(db, 'skipped', skipped)]);
    return;
  }
  const add = await onlyNew(
    db,
    waiting
      .filter((p) => chosen.has(p.id))
      .map((p) => ({ ...p, cats: given(cats, p.id) || p.cats, tags: given(tags, p.id) })),
  );
  await attachHours(add);
  await db.batch([
    db
      .prepare(
        `INSERT INTO places (id, position, data)
         SELECT json_extract(value, '$.id'),
                (SELECT COALESCE(MIN(position), 0) FROM places) - ?2 + key, value
         FROM json_each(?1) WHERE true
         ON CONFLICT (id) DO NOTHING`,
      )
      .bind(JSON.stringify(add), add.length),
    rest,
  ]);
}

async function handleList(request, db, action) {
  const { method } = request;
  if (action) {
    if (method !== 'POST' || !['add', 'skip'].includes(action)) throw notFound();
    await confirmList(db, action, await readJson(request));
  } else if (method === 'POST') await checkLists(db);
  else if (method === 'PUT') await changeLists(db, await readJson(request));
  else if (method !== 'GET') throw notFound();
  const lists = await getLists(db);
  const waiting = await onlyNew(db, await getJson(db, 'waiting'));
  return {
    lists: lists.map(({ id, name, last }) => ({
      id,
      name,
      url: 'https://www.google.com/maps/placelists/list/' + id,
      last,
    })),
    auto: !!(await getSetting(db, 'auto')),
    // The names of the lists that each place is in, to show them before it is added.
    waiting: waiting.map((p) => ({
      ...p,
      lists: lists.filter((l) => l.now.includes(p.id)).map((l) => l.name),
    })),
    skipped: (await getJson(db, 'skipped')).length,
  };
}

// ---- Opening hours parsing ----
const DAY_INDEX = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };
const EN_DAY = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const CLOCK_RE = /^(上午|下午|中午|晚上|早上|傍晚|凌晨)?\s*(\d{1,2}):(\d{2})\s*(AM|PM)?$/i;
const SPAN_RE = /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-4]):[0-5]\d$/;
const MAX_HOURS_FETCH = 40; // stay under the 50-subrequest limit on the Workers free plan

function dayOf(text) {
  if (typeof text !== 'string') return -1;
  const zh = text.match(/(?:星期|週|周|禮拜)([日天一二三四五六])/);
  if (zh) return DAY_INDEX[zh[1]];
  const en = text.trim().match(/^(sun|mon|tue|wed|thu|fri|sat)/i);
  return en ? EN_DAY[en[1].toLowerCase()] : -1;
}

function to24h(raw, fallbackPeriod = '', isEnd = false) {
  const m = raw.trim().match(CLOCK_RE);
  if (!m) return null;
  const [, zh, hh, mm, en] = m;
  let h = Number(hh);
  const min = Number(mm);
  if (min > 59) return null;
  const period = (zh || en || fallbackPeriod).toUpperCase();
  if (period) {
    if (h < 1 || h > 12) return null;
    if (/^(上午|早上|凌晨|AM)$/.test(period)) h = h === 12 ? 0 : h;
    else if (period === '晚上' && h === 12) h = 0;
    else h = h === 12 ? 12 : h + 12;
  } else if (isEnd && h === 24 && min === 0) {
    return '24:00';
  } else if (h > 23) {
    return null;
  }
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function parseSlot(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (/24\s*小時|open 24 hours/i.test(s)) return '00:00-24:00';
  if (/^(休息|公休|未營業|Closed)$/i.test(s)) return '';
  const parts = s.split(/\s*[–—~～〜至到-]\s*/);
  if (parts.length !== 2) return null;
  const aPeriod = parts[0].match(/上午|下午|中午|晚上|早上|傍晚|凌晨|AM|PM/i)?.[0] || '';
  const bPeriod = parts[1].match(/上午|下午|中午|晚上|早上|傍晚|凌晨|AM|PM/i)?.[0] || '';
  if (bPeriod && !aPeriod) return null;
  let fallback = '';
  if (aPeriod && !bPeriod) {
    const startH = Number(parts[0].match(/(\d{1,2}):/)?.[1]);
    const endH = Number(parts[1].match(/(\d{1,2}):/)?.[1]);
    if (!/^(上午|下午|中午|晚上|早上|傍晚|凌晨)$/.test(aPeriod) || !(startH < endH && endH < 12))
      return null;
    fallback = aPeriod;
  }
  const start = to24h(parts[0], '', false);
  const end = to24h(parts[1], fallback, true);
  if (!start || !end) return null;
  const span = `${start}-${end}`;
  return SPAN_RE.test(span) ? span : null;
}

// Convert Google Maps' x[203][0] weekly hours into the 7-entry Sunday-first array used by places.json.
function parseGoogleHours(rawDays) {
  if (!Array.isArray(rawDays) || rawDays.length !== 7) return undefined;
  const out = Array(7).fill('');
  const seen = new Set();
  for (const d of rawDays) {
    const idx = dayOf(d?.[0]);
    if (idx < 0 || seen.has(idx) || !Array.isArray(d?.[3]) || !d[3].length) return undefined;
    seen.add(idx);
    const parsed = d[3].map((h) => parseSlot(h?.[0]));
    if (parsed.some((p) => p === null)) return undefined;
    if (parsed.includes('00:00-24:00')) out[idx] = '00:00-24:00';
    else if (parsed.every((p) => p === '')) out[idx] = '';
    else if (parsed.some((p) => p === '')) return undefined;
    else out[idx] = parsed.join(' ');
  }
  return seen.size === 7 ? out : undefined;
}

async function attachHours(places) {
  const todo = places
    .filter((p) => p.hours === undefined && /^\d{1,20}$/.test(p.id))
    .slice(0, MAX_HOURS_FETCH);
  let i = 0;
  const work = async () => {
    while (i < todo.length) {
      const p = todo[i++];
      const info = await readPlace(p.id);
      if (info?.parsedHours) p.hours = info.parsedHours;
    }
  };
  await Promise.all([work(), work(), work()]);
}

// Read what Google Maps shows about a place, through the undocumented endpoint its page uses. It may stop working.
// Other fields are only used to suggest categories and are not stored; parsed opening hours are stored on add.
async function readPlace(id) {
  const query = new URLSearchParams({
    authuser: '0',
    hl: 'zh-TW',
    gl: 'tw',
    pb: `!1m1!1s0x0:0x${BigInt.asUintN(64, BigInt(id)).toString(16)}`,
  });
  try {
    const reply = await fetch('https://www.google.com/maps/preview/place?' + query, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    });
    if (!reply.ok) throw Error('HTTP ' + reply.status);
    const text = await reply.text();
    const x = JSON.parse(text.slice(text.indexOf('\n') + 1))[6];
    if (typeof x?.[11] !== 'string') throw Error('unexpected format');
    const strings = (list) => (list || []).filter((s) => typeof s === 'string');
    const ids = /^(0x[0-9a-f]{1,16}):(0x[0-9a-f]{1,16})$/.exec(x[10]);
    return {
      name: x[11],
      placeId: ids ? placeId(BigInt(ids[1]), BigInt(ids[2])) : '',
      lat: x[9]?.[2],
      lng: x[9]?.[3],
      types: strings(x[13]).slice(0, 8),
      about: strings([x[32]?.[0]?.[1], x[32]?.[1]?.[1]]),
      reviews: strings((x[31]?.[1] || []).map((r) => r?.[1])).slice(0, 5),
      hours: (x[203]?.[0] || []).map(
        (d) => `${d?.[0]} ${(d?.[3] || []).map((h) => h?.[0]).join(' ')}`,
      ),
      parsedHours: parseGoogleHours(x[203]?.[0]),
    };
  } catch (e) {
    console.error('Cannot read the place:', e.message);
    return null;
  }
}

// Reasoning models may wrap the answer in other text, so take the last JSON object in it.
function readAnswer(reply, names) {
  const text = reply?.choices?.[0]?.message?.content ?? reply?.response ?? '';
  const { cats, tags = [] } =
    typeof text === 'object' ? text : JSON.parse(text.match(/\{[^{}]*\}(?![\s\S]*\{)/)?.[0]);
  const short = (t) => typeof t === 'string' && /^[^,，、<>]{1,12}$/.test(t.trim());
  return {
    cats: [...new Set(cats)].filter((c) => names.includes(c)).slice(0, 3),
    tags: [...new Set((Array.isArray(tags) ? tags : []).filter(short).map((t) => t.trim()))]
      .filter((t) => !names.includes(t))
      .slice(0, 3),
  };
}

async function suggest(env, { id, name = '', note = '', categories, tags = [] }) {
  const text = (v, max) => typeof v === 'string' && v.length <= max;
  if (typeof id !== 'string' || !/^\d{1,20}$/.test(id) || !text(name, 200) || !text(note, 2000))
    throw badRequest();
  const fits = (c) => text(c?.name, 40) && c.name && text(c.about ?? '', 300);
  if (!Array.isArray(categories) || categories.length > 60 || !categories.every(fits))
    throw badRequest();
  if (!Array.isArray(tags) || tags.length > 300 || !tags.every((t) => text(t, 40)))
    throw badRequest();
  const place = await readPlace(id);
  if (!place) return { cats: [], tags: [], problem: 'place_unreadable' };
  const { lat, lng } = place;
  const found = { name: place.name, placeId: place.placeId, lat, lng, type: place.types[0] || '' };
  if (!categories.length) return { ...found, cats: [], tags: [], problem: '' };
  const list = categories.map((c) => `- ${c.name}${c.about ? ': ' + c.about : ''}`).join('\n');
  const facts = JSON.stringify({
    name: place.name || name,
    types: place.types,
    description: place.about,
    reviews: place.reviews,
    hours: place.hours,
    ownNote: note,
  });
  let reply;
  try {
    reply = await env.AI.run(MODEL, {
      messages: [
        {
          role: 'system',
          content: `${RULES}\n\nCategories:\n${list}\n\nTags in use: ${tags.join(', ') || 'none'}`,
        },
        { role: 'user', content: facts },
      ],
      max_completion_tokens: 300,
      temperature: 0,
      chat_template_kwargs: { enable_thinking: false },
    });
  } catch (e) {
    console.error('Cannot suggest categories:', e.message);
    return { ...found, cats: [], tags: [], problem: 'ai_unavailable' };
  }
  try {
    const names = categories.map((c) => c.name);
    return { ...found, ...readAnswer(reply, names), problem: '' };
  } catch (e) {
    console.error('Cannot read the answer:', e.message);
    return { ...found, cats: [], tags: [], problem: 'ai_unclear' }; // only this place failed
  }
}

async function handleUsers(request, db, id) {
  const { method } = request;
  const readName = (v) => {
    const name = typeof v === 'string' ? v.trim() : '';
    if (!name || [...name].length > MAX_NAME) throw badRequest();
    return name;
  };
  const write = async (statement) => {
    try {
      return (await statement.run()).meta.changes;
    } catch (e) {
      if (/UNIQUE/.test(e.message)) throw new Refused(409, 'name_taken');
      throw e;
    }
  };
  if (method === 'POST' && !id) {
    const name = readName((await readJson(request)).name);
    const user = { id: crypto.randomUUID(), name, key: newKey() };
    const added = await write(
      db
        .prepare(
          `INSERT INTO users (id, name, key_hash, created) SELECT ?, ?, ?, ?
           WHERE (SELECT COUNT(*) FROM users) <= ?`,
        )
        .bind(user.id, name, hex(await digest(user.key)), Date.now(), MAX_FRIENDS),
    );
    if (!added) throw new Refused(409, 'too_many_friends');
    return user;
  }
  if (method === 'PUT' && id) {
    const body = await readJson(request);
    if (body.newKey === true && id !== OWNER) {
      const key = newKey();
      const done = await write(
        db.prepare('UPDATE users SET key_hash = ? WHERE id = ?').bind(hex(await digest(key)), id),
      );
      if (!done) throw notFound();
      return { key };
    }
    const done = await write(
      db.prepare('UPDATE users SET name = ? WHERE id = ?').bind(readName(body.name), id),
    );
    if (!done) throw notFound();
    return { ok: true };
  }
  if (method === 'DELETE' && id && id !== OWNER) {
    await db.batch([
      db.prepare('DELETE FROM users WHERE id = ?').bind(id),
      db.prepare('DELETE FROM marks WHERE user = ?').bind(id),
      db.prepare('DELETE FROM photos WHERE user = ?').bind(id),
      db.prepare('DELETE FROM settings WHERE key = ?').bind('added:' + id),
    ]);
    return { ok: true };
  }
  throw notFound();
}

async function handle(request, env) {
  const { pathname, searchParams } = new URL(request.url);
  const { method } = request;
  if (method === 'GET' && pathname === '/places') return readPlaces(env.DB);
  const [, area, rest] =
    pathname.match(/^\/(marks|photos|users|places|link|list|suggest)(?:\/(.*))?$/) || [];
  if (!area) throw notFound();
  // A short key could be guessed, so refuse to run with one.
  if ((env.SYNC_KEY || '').length < MIN_KEY) throw new Refused(500, 'sync_key_too_short');
  const me = await signIn(request, env);
  let id = '';
  try {
    id = decodeURIComponent(rest || '');
  } catch (e) {
    throw badRequest();
  }
  if (area === 'marks') {
    if (method === 'GET' && rest === undefined) return readAll(env.DB, me);
    if (method === 'PUT') return putMark(request, env.DB, me, id);
    throw notFound();
  }
  if (area === 'photos') return handlePhoto(request, env.DB, me, id, searchParams.get('place'));
  if (area === 'suggest' && method === 'POST' && !id) return suggest(env, await readJson(request));
  if (area === 'link' && method === 'GET') return openLink(searchParams.get('url') || '');
  if (area === 'list' && method === 'POST' && id === 'read')
    return newInList(env.DB, await readJson(request));
  const change = searchParams.has('change');
  if (me !== OWNER) {
    if (area === 'places' && method === 'PUT' && id && !change)
      return addAsFriend(request, env.DB, me, id);
    throw new Refused(403, 'owner_only');
  }
  if (area === 'places') return handlePlaces(request, env.DB, id, change);
  if (area === 'list') return handleList(request, env.DB, id);
  if (area !== 'users') throw notFound();
  return handleUsers(request, env.DB, id);
}

export default {
  async scheduled(event, env) {
    if (await getSetting(env.DB, 'auto')) await checkLists(env.DB);
  },
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim());
    const headers = { 'Cache-Control': 'no-store', Vary: 'Origin' };
    if (origin && allowed.includes(origin)) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Access-Control-Allow-Methods'] = 'GET, POST, PUT, DELETE';
      headers['Access-Control-Allow-Headers'] = 'Authorization, Content-Type';
      headers['Access-Control-Max-Age'] = '86400';
    }
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    try {
      const result = await handle(request, env);
      if (!(result instanceof Response)) return Response.json(result, { headers });
      for (const [k, v] of Object.entries(headers)) result.headers.set(k, v);
      return result;
    } catch (e) {
      if (!(e instanceof Refused)) console.error(e);
      const [status, error] = e instanceof Refused ? [e.status, e.message] : [500, 'server_error'];
      return Response.json({ error }, { status, headers });
    }
  },
};
