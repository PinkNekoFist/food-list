// Settings are in config.js and places in places.json. Most users never need to edit this file.
const CFG = {
  title: '口袋美食名單',
  description: '',
  timeZone: 'Asia/Taipei',
  language: 'zh-TW',
  region: 'TW',
  currency: '$',
  prices: ['200 以下', '200–400', '400–600', '600 以上'],
  categories: {},
  startPoints: [],
  googleMapsKey: '',
  googleListPhotos: true,
  ...window.CONFIG,
};
const $ = (i) => document.getElementById(i);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
// GitHub Pages sites of one account share storage, so keys include the path.
const NS = 'food:' + location.pathname.replace(/index\.html$/, '') + ':';
const store = {
  get(k) {
    try {
      return localStorage.getItem(NS + k);
    } catch (e) {
      return null;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(NS + k, v);
      return true;
    } catch (e) {
      return false;
    }
  },
  del(k) {
    try {
      localStorage.removeItem(NS + k);
    } catch (e) {}
  },
};
const EDIT = new URLSearchParams(location.search).has('edit');
const data = { places: [] };
let loadError = '',
  drafted = false,
  merged = false,
  draft = null;
try {
  const res = await fetch('places.json', { cache: 'no-cache' });
  if (!res.ok) throw Error('讀不到 places.json');
  let j;
  try {
    j = JSON.parse(await res.text());
  } catch (e) {
    throw Error('places.json 格式有錯：' + e.message);
  }
  data.places = Array.isArray(j) ? j : j.places;
  if (!Array.isArray(data.places)) throw Error('places.json 裡找不到店家清單');
} catch (e) {
  data.places = [];
  loadError = e.message;
}
const hash = (s) => {
  let h = 5381;
  for (const c of s) h = (Math.imul(h, 33) ^ c.codePointAt(0)) >>> 0;
  return h.toString(36);
};
const HOURS = /^(\d{1,2}:\d{2}-\d{1,2}:\d{2}( \d{1,2}:\d{2}-\d{1,2}:\d{2})*)?$/;
const texts = (a) =>
  []
    .concat(a ?? [])
    .filter((x) => typeof x === 'string' && x.trim())
    .map((x) => x.trim());
// Repair hand-written data so one bad place cannot break the page, and make every ID unique.
// A missing ID comes from the name, not the position, so it stays the same when places move.
const tidy = (a) => {
  const list = a.filter((p) => p && typeof p === 'object' && p.name),
    given = new Set(list.map((p) => p.id && String(p.id)).filter(Boolean)),
    used = new Set();
  return list.map((p) => {
    const own = p.id ? String(p.id) : '',
      base = own || 'n' + hash(String(p.name));
    let id = base;
    for (let n = 2; used.has(id) || (id !== own && given.has(id)); n++) id = base + '-' + n;
    used.add(id);
    const o = { ...p, id, name: String(p.name), url: String(p.url || '') };
    for (const k of ['city', 'price', 'note', 'addr', 'tel', 'rated'])
      if (o[k] !== undefined) o[k] = String(o[k] ?? '');
    o.cats = texts(p.cats);
    o.tags = texts(p.tags);
    o.hours =
      Array.isArray(p.hours) &&
      p.hours.length === 7 &&
      p.hours.every((x) => typeof x === 'string' && HOURS.test(x))
        ? p.hours
        : null;
    return o;
  });
};
const published = tidy(data.places);
if (EDIT) {
  try {
    const d = JSON.parse(store.get('draft'));
    draft = Array.isArray(d) ? { base: {}, places: d } : d;
    drafted = Array.isArray(draft?.places);
  } catch (e) {}
}
data.places = tidy(drafted ? draft.places : data.places);
let city = '',
  cat = '',
  tags = [],
  q = '',
  now = false,
  prices = [],
  editing = null,
  armed = false;

$('root').innerHTML =
  `<header><div class="top"><h1></h1><div class="tools"><button type="button" class="quiet" id="mode"></button><button type="button" id="add" hidden>新增店家</button></div></div>
<input id="q" type="search" placeholder="搜尋店名、標籤或備註" aria-label="搜尋">
<div class="chips" id="cats" role="group" aria-label="大類"></div><div class="chips" id="tags" role="group" aria-label="細項"></div><div class="chips" id="state" role="group" aria-label="營業狀態與每人價格"></div><div class="chips" id="cities" role="group" aria-label="地區"></div></header>
<main><div id="editbar" hidden><strong id="editmsg" role="status"></strong><div class="tools"><button type="button" id="dl">下載 places.json</button><a id="up" target="_blank" rel="noopener" hidden>上傳到 GitHub</a><button type="button" class="quiet" id="drop">放棄修改</button></div></div><div class="from"><label>出發點<select id="from"></select></label><button type="button" class="quiet" id="gps">用我的位置</button><small id="gpsmsg" role="status">也可以直接點地圖上的位置</small></div>
<p id="gnote" role="status"></p><div id="map" role="group" aria-label="店家地圖"></div><div id="sel" aria-live="polite"></div>
<div class="bar"><strong id="count" aria-live="polite"></strong><div class="tools"><button type="button" class="quiet" id="near" aria-pressed="false">由近到遠</button><button class="quiet" id="clear">清除篩選</button></div></div><div id="list"></div></main><footer><a href="privacy.html">隱私與資料來源</a></footer>
<dialog id="dlg" aria-labelledby="dt"><form id="form" novalidate><h2 id="dt"></h2>
<label>Google 地圖連結<small>在電腦上打開店家，複製網址列的完整網址貼上，店名和位置會自動填好。</small><input id="f-url" type="url" placeholder="https://www.google.com/maps/place/…" autocomplete="off"></label><small id="urlmsg" role="status"></small>
<label>店名<input id="f-name" autocomplete="off"></label>
<label>座標（顯示在地圖上用）<small>在 Google 地圖長按店家位置，複製出現的兩個數字貼上。</small><input id="f-pos" placeholder="例如：22.9971, 120.2133" autocomplete="off"></label>
<label>地區<input id="f-city" list="cl" placeholder="例如：台南" autocomplete="off"></label><datalist id="cl"></datalist>
<label>大類（可選多個，第一個是主要的）<input id="f-cats" placeholder="例如：甜點咖啡" autocomplete="off"></label><div class="chips" id="cpick"></div>
<label>細項（用逗號隔開，可以自創）<input id="f-tags" placeholder="例如：甜點, 咖啡" autocomplete="off"></label><div class="chips" id="pick"></div>
<label>每人價格<select id="f-price"><option value="">不確定</option></select></label>
<label>營業時間<small>一行一種，例如：二-五 11:00-14:00 17:00-21:00。沒寫到的日子算公休，整格留空代表不確定。</small><textarea id="f-hours" rows="4"></textarea></label>
<label>照片<small>選一張，或在這個視窗直接貼上圖片。請用自己拍的，或有取得同意的照片。</small><input id="f-photo" type="file" accept="image/*"></label>
<img id="prev" alt="照片預覽" hidden><button type="button" class="quiet" id="nophoto" hidden>移除照片</button>
<label>備註<textarea id="f-note" rows="2"></textarea></label><p id="msg" role="alert"></p>
<div class="row"><button id="save">儲存</button><button type="button" class="quiet" id="cancel">取消</button><button type="button" class="quiet" id="del">刪除</button></div></form></dialog>
<dialog id="big" aria-label="店家照片"><img alt=""><button type="button">關閉</button></dialog>`;
document.querySelector('h1').textContent = document.title = CFG.title;
// Theme: follow the system until the user switches, then remember the choice on this device.
const root = document.documentElement,
  dark = () => {
    const m = root.dataset.mode;
    return m ? m === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  };
const label = () => {
  $('mode').textContent = dark() ? '切換淺色' : '切換深色';
};
{
  const m = store.get('mode');
  if (m === 'dark' || m === 'light') root.dataset.mode = m;
}
$('mode').onclick = () => {
  root.dataset.mode = dark() ? 'light' : 'dark';
  store.set('mode', root.dataset.mode);
  label();
  mapTheme();
};
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  label();
  mapTheme();
});
label();
const PRICE = CFG.prices,
  money = (v) => (/\d/.test(v) ? CFG.currency + v : v);
$('f-price').innerHTML += PRICE.map(
  (v) => `<option value="${esc(v)}">${esc(money(v))}</option>`,
).join('');

// Opening hours: hours[0] is Sunday, e.g. "11:00-14:00 17:00-01:00"; "" means closed; no hours means unknown. The time zone is set in config.js.
const D = '日一二三四五六',
  mins = (t) => {
    const [h, m] = t.split(':');
    return h * 60 + +m;
  };
const spans = (x) =>
  (x || '')
    .split(' ')
    .filter(Boolean)
    .map((r) => {
      let [a, b] = r.split('-').map(mins);
      return [a, b <= a ? b + 1440 : b, r.split('-')];
    });
const localNow = () => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: CFG.timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date())
      .map((x) => [x.type, x.value]),
  );
  return [
    ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday),
    p.hour * 60 + +p.minute,
  ];
};
function status(p) {
  if (!p.hours) return null;
  const [d, m] = localNow();
  for (const [day, t] of [
    [d, m],
    [(d + 6) % 7, m + 1440],
  ])
    for (const [a, b, x] of spans(p.hours[day]))
      if (t >= a && t < b) return { open: true, text: '營業中，到 ' + x[1] };
  for (let i = 0; i < 8; i++) {
    const n = (d + i) % 7,
      x = spans(p.hours[n]).find((x) => i || x[0] > m);
    if (x)
      return {
        open: false,
        text:
          '休息中，' + (i === 0 ? '今天' : i === 1 ? '明天' : '週' + D[n]) + ' ' + x[2][0] + ' 開',
      };
  }
  return { open: false, text: '休息中' };
}
function parseHours(s) {
  if (!s.trim()) return null;
  const out = Array(7).fill('');
  for (let l of s
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean)) {
    l = l
      .replace(/[：]/g, ':')
      .replace(/[–—~～〜至到]/g, '-')
      .replace(/\s*-\s*/g, '-')
      .replace(/星期|週|周|禮拜/g, '')
      .replace(/天/g, '日')
      .replace(/每日/, '一-日');
    const i = l.search(/\d|休/),
      head = i < 0 ? l : l.slice(0, i),
      tail = i < 0 ? '' : l.slice(i),
      days = new Set();
    const O = '一二三四五六日';
    for (const g of head.matchAll(/([一二三四五六日])(?:-([一二三四五六日]))?/g)) {
      let a = O.indexOf(g[1]),
        b = g[2] ? O.indexOf(g[2]) : a;
      for (let k = a; ; k = (k + 1) % 7) {
        days.add(O[k]);
        if (k === b) break;
      }
    }
    const t = [...tail.matchAll(/(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})/g)];
    if (
      !days.size ||
      (!t.length && !/休/.test(tail)) ||
      t.some((x) => x[1] > 23 || x[3] > 24 || x[2] > 59 || x[4] > 59)
    )
      throw l;
    days.forEach(
      (x) =>
        (out[D.indexOf(x)] = t
          .map((x) => x[1].padStart(2, 0) + ':' + x[2] + '-' + x[3].padStart(2, 0) + ':' + x[4])
          .join(' ')),
    );
  }
  return out;
}
function showHours(h) {
  if (!h) return '';
  const g = [];
  [1, 2, 3, 4, 5, 6, 0].forEach((d) => {
    const l = g[g.length - 1];
    l && l[1] === h[d] ? l[0].push(D[d]) : g.push([[D[d]], h[d]]);
  });
  return g
    .map(([d, t]) => (d.length > 1 ? d[0] + '-' + d[d.length - 1] : d[0]) + ' ' + (t || '休息'))
    .join('\n');
}

// Location and distance
const hasPos = (p) => Number.isFinite(p.lat) && Number.isFinite(p.lng);
const parsePos = (s) => {
  const m = String(s || '').match(/(-?\d{1,3}\.\d+)\s*[,， ]\s*(-?\d{1,3}\.\d+)/);
  if (!m) return null;
  const a = +m[1],
    b = +m[2];
  return Math.abs(a) <= 85 && Math.abs(b) <= 180 ? { lat: a, lng: b } : null;
};
// A full Google Maps address holds the name, coordinates, and ID. The ID converts to the official place ID.
const placeId = (a, b) => {
  const u = new Uint8Array(20),
    v = new DataView(u.buffer);
  u.set([10, 18, 9]);
  v.setBigUint64(3, BigInt(a), true);
  u[11] = 17;
  v.setBigUint64(12, BigInt(b), true);
  return btoa(String.fromCharCode(...u))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
};
function readUrl(u) {
  let t = u;
  try {
    t = decodeURIComponent(u.replace(/\+/g, ' '));
  } catch (e) {}
  const f = [...t.matchAll(/!1s(0x[0-9a-f]{1,16}):(0x[0-9a-f]{1,16})/gi)].pop(),
    n = t.match(/\/maps\/place\/([^/@]+)\//);
  return {
    name: n && !/^-?[\d.]+,/.test(n[1]) ? n[1].trim() : '',
    pos: urlPos(t),
    id: f ? BigInt(f[2]).toString() : '',
    placeId: f ? placeId(f[1], f[2]) : '',
  };
}
const urlPos = (u) => {
  const m = [...u.matchAll(/!3d(-?[\d.]+)!4d(-?[\d.]+)/g)].pop();
  return m ? parsePos(m[1] + ',' + m[2]) : null;
};
const SPOTS = Object.fromEntries(
  CFG.startPoints.filter(hasPos).map((p) => [String(p.name), { lat: p.lat, lng: p.lng }]),
);
if (!Object.keys(SPOTS).length) {
  const P = data.places.filter(hasPos),
    avg = (k) => P.reduce((a, p) => a + p[k], 0) / P.length;
  SPOTS['名單中心'] = P.length
    ? { lat: avg('lat'), lng: avg('lng') }
    : { lat: 25.0478, lng: 121.517 };
}
let from = { name: Object.keys(SPOTS)[0], ...Object.values(SPOTS)[0] },
  near = false,
  picked = '',
  fitKey = null,
  shown = [];
try {
  const f = JSON.parse(store.get('from'));
  if (f && hasPos(f)) from = { name: String(f.name), lat: f.lat, lng: f.lng };
} catch (e) {}
const km = (p) => {
  const R = Math.PI / 180,
    a =
      Math.sin(((p.lat - from.lat) * R) / 2) ** 2 +
      Math.cos(p.lat * R) * Math.cos(from.lat * R) * Math.sin(((p.lng - from.lng) * R) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
};
const far = (p) => {
  if (!hasPos(p)) return '';
  const d = km(p);
  return d < 1
    ? Math.round(d * 100) * 10 + ' 公尺'
    : (d < 20 ? d.toFixed(1) : Math.round(d)) + ' 公里';
};
const route = (p) =>
  hasPos(p)
    ? `<a href="https://www.google.com/maps/dir/?api=1&amp;destination=${p.lat},${p.lng}" target="_blank" rel="noopener">路線</a>`
    : '';
// ---- Map: Google when there is a key, OpenStreetMap when there is none or Google fails ----
let map = null,
  marks = [],
  mapKey = '',
  bounds = [],
  selId = '',
  selHtml = '',
  G = false;
const gnote = (t) => {
  $('gnote').textContent = t;
};
const spotHere = (lat, lng) => {
  if (picked) return shut();
  setFrom({ name: '地圖上選的位置', lat: +lat.toFixed(6), lng: +lng.toFixed(6) });
};
const script = (src) =>
  new Promise((ok, no) => {
    const x = document.createElement('script');
    x.src = src;
    x.onload = ok;
    x.onerror = () => no(Error('load'));
    document.head.append(x);
  });
function mapFit(P) {
  bounds = P;
  if (map && P.length) map.fit(P);
}
function mapSync() {
  if (!map?.box) return;
  const k = JSON.stringify([
    shown.map((p) => p.id + p.name + p.lat + p.lng + p.cats[0]),
    picked,
    from,
  ]);
  if (k === mapKey) return;
  mapKey = k;
  mapFill();
  mapPlace();
}
function mapBox(b) {
  b.classList.add('dots');
  let x = 0,
    y = 0;
  b.addEventListener('pointerdown', (e) => {
    x = e.clientX;
    y = e.clientY;
  });
  b.addEventListener('click', (e) => {
    const id = e.target.dataset.gid;
    if (!id) return;
    e.stopPropagation();
    if (!e.detail || Math.hypot(e.clientX - x, e.clientY - y) < 8) pick(id);
  });
  return b;
}
function mapFill() {
  const b = map.box,
    keep = b.contains(document.activeElement) && document.activeElement.dataset.gid;
  marks = [];
  b.replaceChildren();
  const mk = (tag, c, t) => {
    const d = document.createElement(tag);
    d.className = c;
    d.textContent = t || '';
    b.append(d);
    return d;
  };
  const h = mk('div', 'gh');
  h.title = '出發點：' + from.name;
  marks.push({ p: from, dot: h });
  const P = shown.filter(hasPos);
  for (const p of [...P.filter((p) => p.id === picked), ...P.filter((p) => p.id !== picked)]) {
    const on = p.id === picked,
      n = [...p.name],
      dot = mk('button', 'gd' + (on ? ' on' : '')),
      lab = mk('div', 'gl', n.length > 10 ? n.slice(0, 9).join('') + '…' : p.name);
    dot.type = 'button';
    dot.setAttribute('style', color(p.cats[0]));
    dot.title = p.name;
    dot.setAttribute('aria-label', p.name);
    dot.dataset.gid = lab.dataset.gid = p.id;
    map.guard?.(dot);
    map.guard?.(lab);
    marks.push({ p, dot, lab, on });
  }
  if (keep)
    [...b.querySelectorAll('button')]
      .find((x) => x.dataset.gid === keep)
      ?.focus({ preventScroll: true });
}
// Always show every dot. Show a name only if it does not overlap another name or dot.
function mapPlace() {
  if (!map?.box || !marks.length) return;
  const boxes = [];
  for (const m of marks) {
    const q = map.xy(m.p);
    if (!q) return;
    m.x = q.x;
    m.y = q.y;
    m.dot.style.left = q.x + 'px';
    m.dot.style.top = q.y + 'px';
    boxes.push([q.x - 7, q.y - 7, q.x + 7, q.y + 7, m]);
  }
  for (const m of marks) {
    if (!m.lab) continue;
    m.lab.style.display = '';
    const w = m.lab.offsetWidth,
      a = m.on ? 12 : 8;
    let ok = false;
    for (const x of [m.x + a, m.x - a - w]) {
      const c = [x, m.y - 10, x + w, m.y + 10];
      if (
        m.on ||
        !boxes.some((b) => b[4] !== m && c[0] < b[2] && c[2] > b[0] && c[1] < b[3] && c[3] > b[1])
      ) {
        m.lab.style.left = x + 'px';
        m.lab.style.top = m.y + 'px';
        boxes.push([...c, {}]);
        ok = true;
        break;
      }
    }
    if (!ok) m.lab.style.display = 'none';
  }
}
function mapUse(m) {
  map = m;
  mapKey = '';
  marks = [];
  mapTheme();
  if (bounds.length) map.fit(bounds);
  selHtml = '';
  draw();
}
function mapTheme() {
  $('map').classList.toggle('dark', dark());
  map?.theme?.();
  for (const c of [...gcards.values(), ...gthumb.values()])
    c.firstChild.style.colorScheme = dark() ? 'dark' : 'light';
}
async function osmStart(note = '') {
  G = false;
  map = null;
  $('list').classList.remove('gon');
  const el = document.createElement('div');
  $('map').replaceChildren(el);
  gnote(note);
  try {
    if (!window.L) {
      const c = document.createElement('link');
      c.rel = 'stylesheet';
      c.href = 'vendor/leaflet.css';
      const css = new Promise((ok, no) => {
        c.onload = ok;
        c.onerror = no;
      });
      document.head.append(c);
      await Promise.all([css, script('vendor/leaflet.js')]);
    }
    const m = L.map(el, { scrollWheelZoom: false }).setView([from.lat, from.lng], 14);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(m);
    el.addEventListener(
      'wheel',
      (e) => {
        const on = e.ctrlKey || e.metaKey;
        if (on) e.preventDefault();
        m.scrollWheelZoom[on ? 'enable' : 'disable']();
      },
      { passive: false, capture: true },
    );
    const box = mapBox(m.createPane('dots'));
    box.style.zIndex = 620;
    box.classList.add('leaflet-zoom-hide');
    m.on('zoomend viewreset moveend resize', mapPlace);
    m.on('click', (e) => spotHere(e.latlng.lat, e.latlng.lng));
    new ResizeObserver(() => m.invalidateSize()).observe(el);
    mapUse({
      box,
      xy: (p) => m.latLngToLayerPoint([p.lat, p.lng]),
      fit: (P) =>
        m.fitBounds(
          P.map((p) => [p.lat, p.lng]),
          { padding: [36, 36], maxZoom: 16, animate: false },
        ),
    });
  } catch (e) {
    console.error(e);
    gnote('地圖載入失敗，清單仍可正常使用。');
    draw();
  }
}
// Keep only water, parks, main roads, and district names on the Google base map, in the page colors.
function gstyle() {
  const D = dark(),
    c = D
      ? {
          bg: '#1c1b1a',
          water: '#16232f',
          park: '#1f2418',
          road: '#343331',
          main: '#403e3c',
          txt: '#878580',
          halo: '#100f0f',
        }
      : {
          bg: '#f2f0e5',
          water: '#c6dde8',
          park: '#e2e8cd',
          road: '#fffcf0',
          main: '#ffffff',
          txt: '#878580',
          halo: '#fffcf0',
        };
  const s = (featureType, elementType, ...stylers) => ({ featureType, elementType, stylers });
  return [
    s('all', 'geometry', { color: c.bg }),
    s('all', 'labels.icon', { visibility: 'off' }),
    s('all', 'labels.text.fill', { color: c.txt }),
    s('all', 'labels.text.stroke', { color: c.halo }),
    s('poi', 'all', { visibility: 'off' }),
    s('poi.park', 'geometry', { visibility: 'on' }, { color: c.park }),
    s('transit', 'all', { visibility: 'off' }),
    s('administrative', 'geometry', { visibility: 'off' }),
    s('administrative.neighborhood', 'all', { visibility: 'off' }),
    s('administrative.land_parcel', 'all', { visibility: 'off' }),
    s('water', 'geometry', { color: c.water }),
    s('water', 'labels', { visibility: 'off' }),
    s('road', 'geometry', { color: c.road }),
    s('road', 'geometry.stroke', { visibility: 'off' }),
    s('road', 'labels', { visibility: 'off' }),
    s('road.arterial', 'geometry', { color: c.main }),
    s('road.highway', 'geometry', { color: c.main }),
  ];
}
let gdead = false;
const googleOff = (why) => {
  if (gdead) return;
  gdead = true;
  console.warn('Google 地圖無法使用：' + why);
  osmStart('Google 地圖暫時無法使用，先改用 OpenStreetMap。');
};
window.gm_authFailure = () =>
  googleOff('金鑰不被接受，請檢查 config.js 的金鑰、網址限制和付款帳戶。');
async function mapStart() {
  const key = String(CFG.googleMapsKey || '').trim();
  if (!key) return osmStart();
  $('list').classList.toggle('gon', CFG.googleListPhotos);
  try {
    await new Promise((ok, no) => {
      window.__gready = ok;
      script(
        'https://maps.googleapis.com/maps/api/js?' +
          new URLSearchParams({
            key,
            v: 'weekly',
            loading: 'async',
            language: CFG.language,
            region: CFG.region,
            libraries: 'maps,places',
            callback: '__gready',
          }),
      ).catch(no);
    });
    const [{ Map: GMap }] = await Promise.all([
      google.maps.importLibrary('maps'),
      google.maps.importLibrary('places'),
    ]);
    const el = document.createElement('div');
    $('map').replaceChildren(el);
    const gm = new GMap(el, {
      center: { lat: from.lat, lng: from.lng },
      zoom: 14,
      styles: gstyle(),
      backgroundColor: 'transparent',
      clickableIcons: false,
      mapTypeControl: false,
      streetViewControl: false,
      fullscreenControl: false,
      gestureHandling: matchMedia('(pointer:coarse)').matches ? 'greedy' : 'cooperative',
    });
    gm.addListener('click', (e) => spotHere(e.latLng.lat(), e.latLng.lng()));
    const o = new google.maps.OverlayView(),
      me = {
        box: null,
        theme: () => gm.setOptions({ styles: gstyle() }),
        guard: (x) => google.maps.OverlayView.preventMapHitsFrom(x),
        xy: (p) => o.getProjection()?.fromLatLngToDivPixel(new google.maps.LatLng(p.lat, p.lng)),
        fit: (P) => {
          const b = new google.maps.LatLngBounds();
          P.forEach((p) => b.extend({ lat: p.lat, lng: p.lng }));
          gm.fitBounds(b, 36);
          if (P.length < 2) gm.setZoom(15);
        },
      };
    o.onAdd = () => {
      me.box = mapBox(document.createElement('div'));
      o.getPanes().overlayMouseTarget.append(me.box);
      if (map === me) mapSync();
    };
    o.draw = () => {
      if (map === me) mapPlace();
    };
    o.onRemove = () => me.box?.remove();
    o.setMap(gm);
    if (gdead) return;
    G = true;
    mapUse(me);
  } catch (e) {
    googleOff(e.message);
  }
}
let gcards = new Map(),
  gtimer = 0;
const byId = (id) => data.places.find((p) => p.id === id);
// Request each Google card once and reuse it. When switching quickly, wait for a pause before loading to save quota.
function gcard(p) {
  clearTimeout(gtimer);
  const id = p.placeId;
  if (!G || !id) return;
  const show = (c) => {
    const slot = $('google');
    if (!slot || picked !== p.id) return;
    if (c.firstChild !== slot.firstChild) slot.replaceChildren(c);
  };
  const card = $('sel').firstElementChild;
  card.classList.add('live'); // reserve the space so nothing jumps when it loads
  if (gcards.has(p.id)) return show(gcards.get(p.id));
  gtimer = setTimeout(() => {
    const c = document.createElement('div'),
      d = document.createElement('gmp-place-details'),
      q = document.createElement('gmp-place-details-place-request');
    q.place = id;
    q.setAttribute('place', id);
    d.append(q);
    for (const n of [
      'media',
      'rating',
      'price',
      'type',
      'opening-hours',
      'address',
      'phone-number',
      'website',
      'reviews',
      'attribution',
    ]) {
      const x = document.createElement('gmp-place-' + n);
      if (n === 'media') x.setAttribute('lightbox-preferred', '');
      d.append(x);
    }
    d.style.colorScheme = dark() ? 'dark' : 'light';
    c.append(d);
    d.addEventListener('gmp-load', () => {
      c.dataset.ok = '1';
      gnote('');
      show(c);
    });
    d.addEventListener('gmp-error', () => {
      gcards.delete(p.id);
      c.remove();
      if (picked === p.id) $('sel').firstElementChild?.classList.remove('live');
      gnote('Google 店家資料暫時載入不了，先顯示存下來的資料。');
    });
    gcards.set(p.id, c);
    show(c);
  }, 350);
}
// List thumbnails: load on scroll, once per place. On an error, stop and keep the color block.
let gthumb = new Map(),
  gwatch = null,
  gstop = false;
function gput(a, c) {
  const old = a.querySelector('.pic');
  if (old && c.dataset.ok === '1') {
    old.replaceWith(c);
    a.classList.add('gt');
  }
}
function gthumbs() {
  gwatch?.disconnect();
  if (!G || !CFG.googleListPhotos) return;
  const wait = new Map();
  gwatch = new IntersectionObserver(
    (E) =>
      E.forEach((e) => {
        const a = e.target;
        clearTimeout(wait.get(a));
        if (e.isIntersecting)
          wait.set(
            a,
            setTimeout(() => {
              gwatch.unobserve(a);
              gload(a.dataset.card);
            }, 400),
          );
      }),
    { rootMargin: '0px' },
  );
  for (const a of $('list').querySelectorAll('article')) {
    const id = a.dataset.card,
      c = gthumb.get(id);
    if (c) gput(a, c);
    else if (byId(id)?.placeId && !gstop && a.querySelector('div.pic')) gwatch.observe(a);
  }
}
function gload(id) {
  if (gthumb.has(id) || gstop || !G) return;
  const c = document.createElement('div'),
    d = document.createElement('gmp-place-details-compact'),
    q = document.createElement('gmp-place-details-place-request');
  c.className = 'gth loading';
  d.setAttribute('orientation', 'vertical');
  q.setAttribute('place', byId(id).placeId);
  d.append(q, document.createElement('gmp-place-media'));
  d.style.colorScheme = dark() ? 'dark' : 'light';
  c.append(d);
  gthumb.set(id, c);
  const at = () => [...$('list').children].find((a) => a.dataset.card === id);
  d.addEventListener('gmp-load', () => {
    c.dataset.ok = '1';
    c.className = 'gth';
    const a = at();
    if (a) gput(a, c);
  });
  d.addEventListener('gmp-error', () => {
    gthumb.delete(id);
    c.remove();
    gstop = true;
  });
  at()?.append(c);
}
$('gps').onclick = () => {
  const m = $('gpsmsg');
  if (!navigator.geolocation) {
    m.textContent = '這個瀏覽器不支援定位。';
    return;
  }
  m.textContent = '定位中…';
  navigator.geolocation.getCurrentPosition(
    (g) => {
      m.textContent = '誤差約 ' + Math.round(g.coords.accuracy) + ' 公尺';
      fitKey = '';
      setFrom({
        name: '我的位置',
        lat: +g.coords.latitude.toFixed(6),
        lng: +g.coords.longitude.toFixed(6),
      });
    },
    (e) => {
      m.textContent =
        e.code === 1
          ? '沒有取得定位權限，可以直接點地圖上的位置。'
          : '抓不到位置，可以直接點地圖上的位置。';
    },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
  );
};
function setFrom(f) {
  from = f;
  store.set('from', JSON.stringify(f));
  draw();
}
function drawFrom() {
  const n = Object.keys(SPOTS);
  $('from').innerHTML = [...n, ...(n.includes(from.name) ? [] : [from.name])]
    .map((v) => `<option${v === from.name ? ' selected' : ''}>${esc(v)}</option>`)
    .join('');
}
$('from').onchange = (e) => {
  const v = e.target.value;
  if (SPOTS[v]) {
    fitKey = '';
    setFrom({ name: v, ...SPOTS[v] });
  }
};
// Fit the area with the most filtered places. Far-away places stay reachable by panning or zooming out.
function fit() {
  const P = shown.filter(hasPos);
  if (!P.length) return mapFit([from]);
  const n = new Map();
  P.forEach((p) => n.set(p.city, (n.get(p.city) || 0) + 1));
  const top = [...n].sort((a, b) => b[1] - a[1])[0][0],
    G = P.filter((p) => p.city === top);
  mapFit(G.some((p) => km(p) < 15) ? [...G, from] : G);
}
function drawSel() {
  const p = shown.find((x) => x.id === picked);
  if (!p) {
    picked = '';
    $('sel').innerHTML = '';
    return;
  }
  const h = detail(p),
    old = $('sel').querySelector('.scrolls'),
    same = old && selId === p.id;
  if (same && h === selHtml) return;
  const y = same ? old.scrollTop : 0;
  selId = p.id;
  selHtml = h;
  $('sel').innerHTML = h;
  gcard(p);
  if (y) $('sel').querySelector('.scrolls').scrollTop = y;
}
// Step through the list in its current filter and order, wrapping at the end. The map does not move.
function turn(d) {
  const a = order(),
    i = a.findIndex((p) => p.id === picked);
  if (i < 0 || a.length < 2) return;
  picked = a[(i + d + a.length) % a.length].id;
  drawSel();
  mapSync();
}
{
  let x0 = null,
    y0 = 0;
  const el = $('sel');
  el.addEventListener(
    'touchstart',
    (e) => {
      // Swipes on the Google card belong to its own photo strip.
      x0 = e.touches.length === 1 && !e.target.closest('#google') ? e.touches[0].clientX : null;
      y0 = e.touches[0].clientY;
    },
    { passive: true },
  );
  el.addEventListener(
    'touchend',
    (e) => {
      if (x0 === null) return;
      const t = e.changedTouches[0],
        dx = t.clientX - x0,
        dy = t.clientY - y0;
      x0 = null;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) turn(dx < 0 ? 1 : -1);
    },
    { passive: true },
  );
  el.addEventListener(
    'touchcancel',
    () => {
      x0 = null;
    },
    { passive: true },
  );
}
const shut = () => {
  if (picked) pick(picked);
};
addEventListener('keydown', (e) => {
  if (
    document.querySelector('dialog[open]') ||
    !picked ||
    /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)
  )
    return;
  if (e.key === 'Escape') shut();
  else if (e.key === 'ArrowRight') turn(1);
  else if (e.key === 'ArrowLeft') turn(-1);
});
function pick(id) {
  picked = id === picked ? '' : id;
  drawSel();
  mapSync();
}
const uniq = (a) => [...new Set(a)];
const split = (s) =>
  uniq(
    s
      .split(/[,，、]/)
      .map((x) => x.trim())
      .filter(Boolean),
  );
const count = (k) => {
  const m = new Map();
  data.places.forEach((p) =>
    []
      .concat(p[k])
      .filter(Boolean)
      .forEach((v) => m.set(v, (m.get(v) || 0) + 1)),
  );
  return [...m].sort((a, b) => b[1] - a[1]);
};
const chip = (v, n, on) =>
  `<button type="button" data-v="${esc(v)}" aria-pressed="${on}">${esc(v || '全部')}${n ? ' ' + n : ''}</button>`;
// Photos are shrunk and stored in places.json. A file in the photos folder also works, as "photos/name.jpg".
const okPhoto = (x) =>
  /^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$|^photos\/[^"'<>&\s:]+\.(jpe?g|png|webp)$/i.test(
    x || '',
  );
let photo = '',
  job = 0;
function setPhoto(x) {
  photo = okPhoto(x) ? x : '';
  $('prev').hidden = $('nophoto').hidden = !photo;
  if (photo) $('prev').src = photo;
  else $('prev').removeAttribute('src');
}
async function take(file) {
  if (!file) return;
  const j = ++job;
  $('msg').textContent = '處理照片中…';
  try {
    const b = await createImageBitmap(file),
      k = Math.min(1, 640 / Math.max(b.width, b.height)),
      c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(b.width * k));
    c.height = Math.max(1, Math.round(b.height * k));
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(b, 0, 0, c.width, c.height);
    if (j !== job) return;
    setPhoto(c.toDataURL('image/jpeg', 0.72));
    $('msg').textContent = '';
  } catch (e) {
    if (j === job) $('msg').textContent = '這張照片讀不出來，請改用 JPG 或 PNG。';
  }
}
// Each place has categories (cats) and tags. A tag belongs to the category it appears with most often.
const clean = (p) => {
  const o = {};
  for (const k of [
    'id',
    'placeId',
    'name',
    'url',
    'lat',
    'lng',
    'city',
    'cats',
    'tags',
    'price',
    'hours',
    'note',
    'addr',
    'tel',
    'rate',
    'reviews',
    'rated',
    'photo',
  ])
    if (p[k] !== undefined && p[k] !== null && p[k] !== '') o[k] = p[k];
  return o;
};
const NONE = '未分類';
const norm = (p) => {
  if (!p.cats?.length) p.cats = [NONE];
  p.tags = p.tags || [];
  p.city = p.city || '';
};
data.places.forEach(norm);
published.forEach(norm);
// The draft remembers a hash of every published place it started from. If places.json has changed since,
// apply only the changes made here to the new version, so places published elsewhere are kept.
const mark = (p) => hash(JSON.stringify(clean(p)));
const marks0 = Object.fromEntries(published.map((p) => [p.id, mark(p)]));
if (drafted && !loadError) {
  const base = draft.base || {},
    mine = new Map(data.places.map((p) => [p.id, p])),
    live = new Set(published.map((p) => p.id)),
    changed = (p) => base[p.id] !== mark(p);
  if (JSON.stringify(base) !== JSON.stringify(marks0)) {
    data.places = [
      ...data.places.filter((p) => !live.has(p.id) && changed(p)),
      ...published
        .filter((p) => mine.has(p.id) || changed(p))
        .map((p) => (mine.has(p.id) && changed(mine.get(p.id)) ? mine.get(p.id) : p)),
    ];
    merged = saveDraft(data.places);
  }
}
// Drop the draft once it has been published.
if (drafted && JSON.stringify(data.places.map(clean)) === JSON.stringify(published.map(clean))) {
  store.del('draft');
  drafted = merged = false;
}
function saveDraft(places) {
  return store.set('draft', JSON.stringify({ base: marks0, places: places.map(clean) }));
}
function subs(cs) {
  const m = new Map();
  data.places.forEach((p) =>
    p.tags.forEach((t) => {
      const x = m.get(t) || new Map();
      p.cats.forEach((c) => x.set(c, (x.get(c) || 0) + 1));
      m.set(t, x);
    }),
  );
  return count('tags')
    .map((x) => x[0])
    .filter((t) => cs.includes([...m.get(t)].sort((a, b) => b[1] - a[1])[0][0]));
}
const COLOR = CFG.categories,
  HUES = [
    'pink',
    'peach',
    'yellow',
    'red',
    'teal',
    'mauve',
    'blue',
    'green',
    'sky',
    'flamingo',
    'lavender',
    'gray',
    'brown',
  ];
const color = (c) =>
  `--c:var(--${HUES.includes(COLOR[c]) ? COLOR[c] : HUES[[...c].reduce((a, x) => a + x.codePointAt(0), 0) % HUES.length]})`;
const card = (p, st = status(p)) =>
  `<article data-card="${esc(p.id)}">${okPhoto(p.photo) ? `<button type="button" class="pic" data-pic="${esc(p.id)}" aria-label="放大 ${esc(p.name)} 的照片"><img src="${p.photo}" alt="" loading="lazy"></button>` : `<div class="pic" style="${color(p.cats[0])}" aria-hidden="true">${esc((p.tags[0] || '店家').slice(0, 4)).replace(/^(..)(.+)$/, '$1<br>$2')}</div>`}<div><h3><button type="button" aria-haspopup="true">${esc(p.name)}</button></h3><p>${esc([p.city, ...p.tags].filter(Boolean).join('・'))}${hasPos(p) ? `・<span class="dist">直線 ${far(p)}</span>` : ''}</p><p>${st ? `<span class="${st.open ? 'open' : ''}">${esc(st.text)}</span>` : '營業時間不明'}${p.price ? '・每人約 ' + esc(money(p.price)) : ''}</p>${rated(p) ? `<p>★ ${p.rate.toFixed(1)}（${esc(num(p.reviews || 0))}）</p>` : ''}${p.note ? `<p>${esc(p.note)}</p>` : ''}<div class="act">${/^https:\/\//.test(p.url) ? `<a href="${esc(p.url)}" target="_blank" rel="noopener">Google 地圖</a>` : ''}${route(p)}${EDIT ? `<button type="button" data-id="${esc(p.id)}" aria-label="編輯 ${esc(p.name)}">編輯</button>` : ''}</div></div></article>`;
const num = (n) => Number(n).toLocaleString('en-US'),
  rated = (p) => Number.isFinite(p.rate) && p.rate > 0;
// Detail card for the selected dot, laid out like Google Maps. Rating, address, and phone are stored values, not live ones.
const order = () => shown;
const turnBar = (p) => {
  const a = order();
  return a.length < 2
    ? ''
    : `<div class="turn"><button type="button" data-turn="-1">‹ 上一家</button><span>${a.indexOf(p) + 1} / ${a.length}</span><button type="button" data-turn="1">下一家 ›</button></div>`;
};
function detail(p) {
  const st = status(p),
    link = /^https:\/\//.test(p.url),
    row = (k, v) => (v ? `<dt>${k}</dt><dd>${v}</dd>` : '');
  return `<section aria-label="${esc(p.name)}"><button type="button" id="shut" aria-label="關閉 ${esc(p.name)} 的資料">×</button><div class="scrolls">${okPhoto(p.photo) ? `<button type="button" class="hero" data-pic="${esc(p.id)}" aria-label="放大 ${esc(p.name)} 的照片"><img src="${p.photo}" alt=""></button>` : `<div class="hero none" style="${color(p.cats[0])}" aria-hidden="true">${esc(p.tags[0] || '店家')}</div>`}
<div class="info"><h3>${esc(p.name)}</h3><p class="saved">${rated(p) ? `${p.rate.toFixed(1)}<span class="stars" style="--r:${Math.min(5, p.rate)}" aria-hidden="true">★★★★★</span>(${esc(num(p.reviews || 0))})` : '沒有評分'}${p.price ? '・' + esc(money(p.price)) : ''}</p>
<p>${esc([...p.tags, ...p.cats.filter((c) => c !== NONE && !p.tags.includes(c))].join('・'))}</p><p><span class="saved">${st ? `<span class="${st.open ? 'open' : ''}">${esc(st.text)}</span>` : '營業時間不明'}${hasPos(p) ? '・' : ''}</span>${hasPos(p) ? `<span class="dist">直線 ${far(p)}</span>` : ''}</p>
${p.note ? `<p class="note">備註：${esc(p.note)}</p>` : ''}<div class="go">${link ? `<a class="main" href="${esc(p.url)}" target="_blank" rel="noopener">看照片、菜單和評論</a>` : ''}${route(p)}${EDIT ? `<button type="button" data-id="${esc(p.id)}">${p.photo ? '編輯' : '編輯／加照片'}</button>` : ''}</div>
<div id="google"></div><dl class="saved">${row('地址', esc(p.addr || ''))}${row('電話', p.tel ? `<a href="tel:${esc(String(p.tel).replace(/[^\d+]/g, ''))}">${esc(p.tel)}</a>` : '')}${row('營業時間', esc(showHours(p.hours)))}</dl>${rated(p) ? `<small class="saved">名單主人的評分${p.rated ? '，' + esc(p.rated.replace(/-/g, '/')) : ''}</small>` : ''}</div></div>${turnBar(p)}</section>`;
}
let seen = '';
const sig = () => data.places.map((p) => status(p)?.text).join();
function draw() {
  const K = count('cats'),
    C = count('city');
  if (!K.some((x) => x[0] === cat)) cat = '';
  const S = cat ? subs([cat]) : [];
  tags = tags.filter((t) => S.includes(t));
  if (!C.some((x) => x[0] === city)) city = '';
  $('cities').innerHTML = chip('', 0, !city) + C.map(([v, n]) => chip(v, n, v === city)).join('');
  $('cats').innerHTML =
    chip('', 0, !cat) +
    K.map(([v, n]) => chip(v, n, v === cat).replace('<button', `<button style="${color(v)}"`)).join(
      '',
    );
  $('tags').innerHTML = S.length > 1 ? S.map((v) => chip(v, 0, tags.includes(v))).join('') : '';
  $('state').innerHTML =
    chip('營業中', 0, now) +
    PRICE.map((v) =>
      chip(v, 0, prices.includes(v)).replace('>' + esc(v), '>' + esc(money(v))),
    ).join('');
  const st = new Map(data.places.map((p) => [p, status(p)]));
  seen = sig();
  const k = q.trim().toLowerCase();
  const hit = data.places.filter(
    (p) =>
      (!cat || p.cats.includes(cat)) &&
      (!city || p.city === city) &&
      (!now || st.get(p)?.open) &&
      (!prices.length || prices.includes(p.price)) &&
      (!tags.length || tags.some((t) => p.tags.includes(t))) &&
      (!k || [p.name, p.city, p.note, ...p.cats, ...p.tags].join(' ').toLowerCase().includes(k)),
  );
  if (near) hit.sort((a, b) => (hasPos(a) ? km(a) : 1e9) - (hasPos(b) ? km(b) : 1e9));
  $('count').textContent = hit.length + ' 家店';
  $('clear').hidden = !(city || cat || tags.length || k || now || prices.length);
  $('list').innerHTML =
    hit.map((p) => card(p)).join('') ||
    `<p>${esc(loadError || (data.places.length ? '沒有符合的店，換個標籤或清除篩選試試。' : '名單還是空的。在網址後面加上 ?edit 就能新增第一家店。'))}</p>`;
  gthumbs();
  shown = hit;
  drawFrom();
  $('near').setAttribute('aria-pressed', near);
  const fk = [city, cat, tags, k, now, prices].join('|');
  if (fk !== fitKey) {
    fitKey = fk;
    fit();
  }
  drawSel();
  mapSync();
}
const F = ['name', 'url', 'pos', 'city', 'cats', 'tags', 'price', 'hours', 'note'];
const read = () => ({ ...Object.fromEntries(F.map((k) => [k, $('f-' + k).value])), photo });
function picks() {
  const cs = split($('f-cats').value),
    on = split($('f-tags').value);
  // Categories from config.js first, then any others already in use.
  const all = new Set([...Object.keys(COLOR), ...count('cats').map((x) => x[0])]);
  $('cpick').innerHTML = [...all]
    .filter((v) => v !== NONE)
    .map((v) => chip(v, 0, cs.includes(v)))
    .join('');
  $('pick').innerHTML = subs(cs)
    .map((v) => chip(v, 0, on.includes(v)))
    .join('');
}
function open(id, vals) {
  editing = id;
  armed = false;
  const p = data.places.find((x) => x.id === id);
  const v =
    vals ||
    (p
      ? {
          ...p,
          cats: p.cats.filter((c) => c !== NONE).join(', '),
          tags: p.tags.join(', '),
          hours: showHours(p.hours),
          pos: hasPos(p) ? p.lat + ', ' + p.lng : '',
        }
      : { city, cats: cat === NONE ? '' : cat });
  // Keep a price that is no longer in config.js, so saving does not erase it.
  $('f-price').querySelector('[data-old]')?.remove();
  if (v.price && !PRICE.includes(v.price)) {
    const o = new Option(money(v.price), v.price);
    o.dataset.old = '1';
    $('f-price').append(o);
  }
  F.forEach((k) => ($('f-' + k).value = v[k] || ''));
  job++;
  $('f-photo').value = '';
  setPhoto(v.photo);
  $('dt').textContent = p ? '編輯店家' : '新增店家';
  $('del').hidden = !p;
  $('del').textContent = '刪除';
  $('msg').textContent = '';
  $('cl').innerHTML = count('city')
    .map(([c]) => `<option value="${esc(c)}">`)
    .join('');
  picks();
  $('urlmsg').textContent = '';
  $('dlg').showModal();
}
// Edit mode: changes stay in this browser until places.json is downloaded and uploaded to GitHub.
const repo = (() => {
  const m = location.hostname.match(/^([\w-]+)\.github\.io$/i);
  if (!m) return '';
  const d = location.pathname.split('/')[1];
  return `https://github.com/${m[1]}/${d && !/\.html$/.test(d) ? d : m[1] + '.github.io'}`;
})();
function editBar() {
  $('add').hidden = !EDIT;
  $('editbar').hidden = !EDIT;
  $('editmsg').textContent = drafted
    ? (merged ? '名單在別處更新過，已經合併你的修改。' : '有還沒公開的修改。') +
      '下載後上傳到 GitHub 就會更新。'
    : '編輯模式：修改只會先存在這個瀏覽器。';
  $('drop').hidden = !drafted;
  $('up').hidden = !repo || !drafted;
  if (repo) $('up').href = repo + '/upload';
}
function commit(places) {
  if (!saveDraft(places)) {
    $('msg').textContent =
      '照片太多，瀏覽器存不下。請先下載 places.json，或把照片放進 photos 資料夾。';
    return;
  }
  data.places = places;
  drafted = true;
  $('dlg').close();
  editBar();
  draw();
}
$('dl').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(data.places.map(clean), null, 1) + '\n'], {
      type: 'application/json',
    }),
  );
  a.download = 'places.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
$('drop').onclick = () => {
  if ($('drop').dataset.sure) {
    store.del('draft');
    location.reload();
    return;
  }
  $('drop').dataset.sure = 1;
  $('drop').textContent = '確定放棄？';
};
let link = {};
$('f-url').oninput = () => {
  const u = $('f-url').value.trim();
  link = readUrl(u);
  if (link.name) $('f-name').value = link.name;
  if (link.pos) $('f-pos').value = link.pos.lat + ', ' + link.pos.lng;
  $('urlmsg').textContent = !u
    ? ''
    : /\/\/(maps\.app\.goo\.gl|goo\.gl)\//.test(u)
      ? '這是短網址，讀不到店家資料。請在瀏覽器打開它，再複製網址列的完整網址。'
      : link.name && link.pos
        ? '已填好店名和位置。'
        : '';
};
$('form').onsubmit = (e) => {
  e.preventDefault();
  const v = read(),
    name = v.name.trim(),
    url = v.url.trim();
  if (!name) {
    $('msg').textContent = '請填店名。';
    return $('f-name').focus();
  }
  if (url && !/^https:\/\//.test(url)) {
    $('msg').textContent = '連結要以 https:// 開頭。';
    return $('f-url').focus();
  }
  let hours;
  try {
    hours = parseHours(v.hours);
  } catch (l) {
    $('msg').textContent = '看不懂這行營業時間：' + l;
    return $('f-hours').focus();
  }
  const loc = v.pos.trim() ? parsePos(v.pos) : urlPos(url),
    old = data.places.find((p) => p.id === editing),
    fresh = !old || url !== old.url,
    info = fresh ? readUrl(url) : {};
  if (
    info.id &&
    data.places.some((p) => p !== old && (p.id === info.id || p.placeId === info.placeId))
  ) {
    $('msg').textContent = '這家店已經在名單裡了。';
    return;
  }
  if (v.pos.trim() && !loc) {
    $('msg').textContent = '座標要像 22.9971, 120.2133 這樣。';
    return $('f-pos').focus();
  }
  const p = {
    ...old,
    id: old?.id || info.id || 'p' + Date.now().toString(36),
    placeId: fresh ? info.placeId || undefined : old.placeId,
    name,
    url: info.id ? 'https://maps.google.com/?cid=' + info.id : url,
    lat: loc?.lat,
    lng: loc?.lng,
    city: v.city.trim(),
    cats: split(v.cats).length ? split(v.cats) : [NONE],
    tags: split(v.tags),
    price: v.price,
    hours,
    photo: v.photo || undefined,
    note: v.note.trim(),
  };
  norm(p);
  commit(old ? data.places.map((x) => (x === old ? p : x)) : [p, ...data.places]);
};
$('del').onclick = () => {
  if (!armed) {
    armed = true;
    $('del').textContent = '確定刪除？';
    return;
  }
  commit(data.places.filter((p) => p.id !== editing));
};
$('f-photo').onchange = (e) => take(e.target.files[0]);
$('nophoto').onclick = () => {
  job++;
  $('f-photo').value = '';
  $('msg').textContent = '';
  setPhoto('');
};
$('dlg').addEventListener('paste', (e) => {
  const f = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith('image/'));
  if (f) {
    e.preventDefault();
    take(f);
  }
});
$('big').onclick = () => $('big').close();
$('cancel').onclick = () => $('dlg').close();
$('add').onclick = () => open(null);
$('f-tags').oninput = $('f-cats').oninput = picks;
for (const [box, f] of [
  ['pick', 'f-tags'],
  ['cpick', 'f-cats'],
])
  $(box).onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const a = split($(f).value),
      v = b.dataset.v;
    $(f).value = (a.includes(v) ? a.filter((x) => x !== v) : [...a, v]).join(', ');
    picks();
    refocus(box, v);
  };
$('list').onclick = $('sel').onclick = (e) => {
  if (e.target.closest('#shut')) return shut();
  const n = e.target.closest('[data-turn]');
  if (n) {
    const d = n.dataset.turn;
    turn(+d);
    $('sel').querySelector(`[data-turn="${d}"]`)?.focus({ preventScroll: true });
    return;
  }
  const g = e.target.closest('[data-pic]');
  if (g) {
    const p = data.places.find((x) => x.id === g.dataset.pic),
      i = $('big').querySelector('img');
    i.src = p.photo;
    i.alt = p.name;
    return $('big').showModal();
  }
  const b = e.target.closest('button[data-id]');
  if (b) return open(b.dataset.id);
  const a = e.target.closest('[data-card]');
  const th = e.target.closest('.gth');
  if (th && e.clientY - th.getBoundingClientRect().top > 110) return;
  if (a && !e.target.closest('a')) {
    picked = a.dataset.card;
    drawSel();
    mapSync();
  }
};
const refocus = (box, v) => [...$(box).children].find((b) => b.dataset.v === v)?.focus();
$('cats').onclick = (e) => {
  const b = e.target.closest('button');
  if (b) {
    const v = b.dataset.v;
    cat = v === cat ? '' : v;
    tags = [];
    draw();
    refocus('cats', v);
  }
};
$('cities').onclick = (e) => {
  const b = e.target.closest('button');
  if (b) {
    city = b.dataset.v;
    draw();
    refocus('cities', b.dataset.v);
  }
};
$('tags').onclick = (e) => {
  const b = e.target.closest('button');
  if (b) {
    const v = b.dataset.v;
    tags = !v ? [] : tags.includes(v) ? tags.filter((t) => t !== v) : [...tags, v];
    draw();
    refocus('tags', v);
  }
};
$('state').onclick = (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const v = b.dataset.v;
  if (v === '營業中') now = !now;
  else prices = prices.includes(v) ? prices.filter((x) => x !== v) : [...prices, v];
  draw();
  refocus('state', v);
};
setInterval(() => {
  if (!$('dlg').open && sig() !== seen) draw();
}, 30000);
$('q').oninput = (e) => {
  q = e.target.value;
  draw();
};
$('near').onclick = () => {
  near = !near;
  draw();
};
$('clear').onclick = () => {
  city = '';
  cat = '';
  tags = [];
  now = false;
  prices = [];
  q = $('q').value = '';
  draw();
  $('q').focus();
};
editBar();
draw();
mapStart();
