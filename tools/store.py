#!/usr/bin/env python3
"""Read, add, and check places. Uses only the Python standard library.

python3 tools/store.py read "<Google Maps place or list links, or shared text containing them>"
python3 tools/store.py read - < FILE       (read links from a file)
python3 tools/store.py add < NEW.json      (one place object, or an array of them)
python3 tools/store.py check
"""

import base64, http.client, json, os, re, struct, sys, urllib.error, urllib.parse, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PLACES = ROOT / 'places.json'
KEYS = [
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
]
LIST_MAX = 500
EXAMPLES = {'example-1', 'example-2'}
GOOGLE = re.compile(r'(www\.|maps\.)?google\.(com|[a-z]{2}|com?\.[a-z]{2})')
SHORT = {'maps.app.goo.gl', 'goo.gl'}
SPAN = r'([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-4]):[0-5]\d'


def fail(msg):
    sys.exit('Error: ' + msg)


def load():
    try:
        data = json.loads(PLACES.read_text(encoding='utf-8'))
    except json.JSONDecodeError as e:
        fail(f'places.json is not valid JSON, line {e.lineno}: {e.msg}')
    if not isinstance(data, list):
        fail('the top level of places.json must be an array [ ]')
    return data


def allowed_prices():
    m = re.search(
        r'^\s*prices:\s*\[(.*?)\]', (ROOT / 'config.js').read_text(encoding='utf-8'), re.S | re.M
    )
    return [a or b for a, b in re.findall(r"'([^']*)'|\"([^\"]*)\"", m[1])] if m else None


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a):
        return None


def expand(url):
    """Follow redirects between Google addresses only. Never connect to any other site."""
    opener = urllib.request.build_opener(NoRedirect)
    for _ in range(6):
        u = urllib.parse.urlsplit(url)
        host = (u.hostname or '').lower()
        if u.scheme != 'https' or not (host in SHORT or GOOGLE.fullmatch(host)):
            fail('not an https Google Maps link: ' + url)
        if host not in SHORT:
            return url
        try:
            opener.open(urllib.request.Request(url, headers={'User-Agent': 'curl/8'}), timeout=15)
            fail('this short link does not lead to a place')
        except urllib.error.HTTPError as e:
            if e.code not in (301, 302, 303, 307, 308) or not e.headers.get('Location'):
                fail(f'cannot open the short link (HTTP {e.code})')
            url = urllib.parse.urljoin(url, e.headers['Location'])
        except (OSError, http.client.HTTPException) as e:
            fail(f'cannot reach Google: {getattr(e, "reason", None) or e or type(e).__name__}')
    fail('too many redirects')


def place_id(a, b):
    return (
        base64.urlsafe_b64encode(
            b'\x0a\x12\x09' + struct.pack('<Q', a) + b'\x11' + struct.pack('<Q', b)
        )
        .decode()
        .rstrip('=')
    )


def read_list(list_id, places):
    """Read a public list through the undocumented endpoint the Google Maps page uses. It may stop working."""
    page = f'https://www.google.com/maps/placelists/list/{list_id}?hl=zh-TW'
    backup = f'. To read it with a browser, open {page} and run tools/read-google-list.js'
    api = 'https://www.google.com/maps/preview/entitylist/getlist?' + urllib.parse.urlencode(
        {'authuser': 0, 'hl': 'zh-TW', 'pb': f'!1m4!1s{list_id}!2e1!3m1!1e1!2e2!3e2!4i{LIST_MAX}'}
    )
    try:
        req = urllib.request.Request(api, headers={'User-Agent': 'Mozilla/5.0'})
        raw = urllib.request.build_opener(NoRedirect).open(req, timeout=30).read().decode('utf-8')
        data = json.loads(raw.split('\n', 1)[1])[0]
        name, items = data[4], data[8] or []
    except urllib.error.HTTPError as e:
        fail(
            f'cannot read the list (HTTP {e.code}). It may be private, or the link may have expired'
            + backup
        )
    except (OSError, http.client.HTTPException) as e:
        fail(f'cannot reach Google: {e}')
    except (ValueError, LookupError, TypeError):
        fail(
            'cannot read the list. It may be private, the link may be wrong, or Google may have changed the format'
            + backup
        )
    out = []
    for x in items:
        try:
            a, b = (int(n) % 2**64 for n in x[1][6])
            p = {
                'title': x[2].strip(),
                'id': str(b),
                'placeId': place_id(a, b),
                'url': f'https://maps.google.com/?cid={b}',
                'lat': round(x[1][5][2], 6),
                'lng': round(x[1][5][3], 6),
            }
            if x[3]:
                p['list_note'] = x[3]
            old = next((q for q in places if same(q, p)), None)
            p['already_added'] = old['name'] if old else False
        except (ValueError, LookupError, TypeError, AttributeError):
            p = {
                'title': x[2] if isinstance(x, list) and len(x) > 2 else '',
                'error': 'not a place, or its ID could not be read',
            }
        out.append(p)
    print(f'List "{name}": {len(out)} places.', file=sys.stderr)
    if len(out) >= LIST_MAX:
        print(
            f'Warning: at most {LIST_MAX} places can be read at once. Some may be missing.',
            file=sys.stderr,
        )
    return out


def parse(link, places):
    url = expand(link)
    t = urllib.parse.unquote_plus(url)
    lst = re.search(r'/placelists/list/([\w-]+)', t) or re.search(r'!11m\d+!2s([\w-]{15,})', t)
    if lst and '/maps/place/' not in t:
        return {'list': lst[1]}
    ids = re.findall(r'!1s(0x[0-9a-f]{1,16}):(0x[0-9a-f]{1,16})', t, re.I)
    pos = re.findall(r'!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)', t)
    title = re.search(r'/maps/place/([^@]+?)/(?:@|data=)', t)
    cid = re.search(r'[?&]cid=(\d+)', t)
    out = {'title': title[1].strip() if title else ''}
    if ids:
        a, b = (int(x, 16) for x in ids[-1])
        out['id'], out['placeId'] = str(b), place_id(a, b)
    elif cid:
        out['id'] = cid[1]
    if 'id' in out:
        out['url'] = 'https://maps.google.com/?cid=' + out['id']
    if pos:
        out['lat'], out['lng'] = (round(float(x), 6) for x in pos[-1])
    old = next((p for p in places if same(p, out)), None)
    out['already_added'] = old['name'] if old else False
    out['missing'] = [
        n for n, ok in [('name', title), ('coordinates', pos), ('place ID', ids)] if not ok
    ]
    if out['missing']:
        out['full_url'] = url
    return out


def find_links(text):
    """Find links in shared text. A place name may hold any character, but what follows it is plain ASCII."""
    out = []
    for link in re.findall(r'https://(?:(?!https://)[^\s<>"])+', text):
        host = urllib.parse.urlsplit(link).netloc.lower()
        if GOOGLE.fullmatch(host):
            m = re.match(r'.*?(?:/data=|\?)[!-~]*', link)
        else:
            m = re.match(r'[!-~]+', link)
        out.append(m[0].rstrip(".,;:!)]'") if m else link)
    return list(dict.fromkeys(out))


def read(text):
    links = find_links(text)
    if not links:
        fail('no https link found')
    places = load()
    if len(links) == 1:
        one = parse(links[0], places)
        if 'list' not in one:
            print(json.dumps(one, ensure_ascii=False, indent=1))
            return
    found, out, seen = [], [], set()
    for link in links:
        try:
            r = parse(link, places)
            found += read_list(r['list'], places) if 'list' in r else [r]
        except SystemExit as e:
            if len(links) == 1:
                raise
            found.append({'link': link, 'error': str(e)})
    for r in found:
        if not r.get('id') or r['id'] not in seen:
            out.append(r)
        seen.add(r.get('id'))
    todo = [r for r in out if not r.get('already_added')]
    print('[\n' + ',\n'.join(json.dumps(r, ensure_ascii=False) for r in todo) + '\n]')
    print(
        f'Total: {len(out)}. Already added: {len(out) - len(todo)}. To do: {len(todo)}.',
        file=sys.stderr,
    )


def same(a, b):
    return any(a.get(k) and a.get(k) == b.get(k) for k in ('id', 'placeId'))


def problems(p, prices):
    if not isinstance(p, dict):
        return ['each place must be an object { }']
    e = []
    text = lambda k: isinstance(p.get(k, ''), str)
    number = lambda k: isinstance(p[k], (int, float)) and not isinstance(p[k], bool)
    if not text('name') or not p.get('name', '').strip():
        e.append('name is missing')
    e += [f'unknown field {k}' for k in p if k not in KEYS]
    e += [
        f'{k} must be text'
        for k in ('id', 'placeId', 'url', 'city', 'price', 'note', 'addr', 'tel', 'rated', 'photo')
        if not text(k)
    ]
    if text('url') and p.get('url') and not p['url'].startswith('https://'):
        e.append('url must start with https://')
    if ('lat' in p) != ('lng' in p):
        e.append('lat and lng must be given together')
    elif 'lat' in p and not (
        number('lat') and number('lng') and abs(p['lat']) <= 85 and abs(p['lng']) <= 180
    ):
        e.append('lat or lng is not valid')
    for k in ('cats', 'tags'):
        if k in p and not (
            isinstance(p[k], list) and all(isinstance(x, str) and x.strip() for x in p[k])
        ):
            e.append(f'{k} must be an array of text')
    if prices and p.get('price') and p['price'] not in prices:
        e.append('price must be one of: ' + ', '.join(prices))
    h = p.get('hours')
    if h is not None and not (
        isinstance(h, list)
        and len(h) == 7
        and all(isinstance(x, str) and re.fullmatch(rf'({SPAN}( {SPAN})*)?', x) for x in h)
    ):
        e.append(
            'hours must have 7 entries starting on Sunday, each like "11:00-14:00 17:00-21:00", or "" when closed'
        )
    return e


def validate(data):
    prices, bad = allowed_prices(), []
    for i, p in enumerate(data):
        name = p.get('name') if isinstance(p, dict) else None
        bad += [f'Place {i + 1} ({name or "no name"}): {x}' for x in problems(p, prices)]
        if isinstance(p, dict):
            bad += [
                f'Place {i + 1} ({name}) is the same place as "{q.get("name")}"'
                for q in data[:i]
                if isinstance(q, dict) and same(p, q)
            ]
    if bad:
        fail('\n' + '\n'.join(bad))


def add():
    try:
        new = json.load(sys.stdin)
    except json.JSONDecodeError as e:
        fail(f'the input is not valid JSON, line {e.lineno}: {e.msg}')
    new = new if isinstance(new, list) else [new]
    if not new:
        fail('no places to add')
    old = load()
    kept = [p for p in old if not (isinstance(p, dict) and p.get('id') in EXAMPLES)]
    data = new + kept
    validate(data)
    data = [{k: p[k] for k in KEYS if p.get(k) not in (None, '')} for p in data]
    tmp = PLACES.with_suffix('.tmp')
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
    os.replace(tmp, PLACES)
    print(f'Added {len(new)}: ' + ', '.join(p['name'] for p in new) + f'. Total: {len(data)}.')
    if len(kept) != len(old):
        print('Example places removed.')


if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else ''
    if cmd == 'read' and len(sys.argv) > 2:
        read(sys.stdin.read() if sys.argv[2:] == ['-'] else ' '.join(sys.argv[2:]))
    elif cmd == 'add':
        add()
    elif cmd == 'check':
        d = load()
        validate(d)
        print(f'No problems. Total: {len(d)}.')
    else:
        sys.exit(__doc__)
