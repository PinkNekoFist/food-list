// Fallback, needed only when store.py cannot read a list.
// Run it on a Google Maps list page to collect the full link of every place.
// It returns at once and keeps working in the background. See window.__list for progress and results.
(() => {
  if (window.__list && !window.__list.done) return 'Already running';
  const L = (window.__list = { done: false, total: 0, items: [], failed: [], error: '' });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const panel = () =>
    [...document.querySelectorAll('[role=main]')].find((m) =>
      /\d+\s*(個地點|places?\b)/i.test(m.innerText),
    );
  // Places are buttons that share one class, the most common one in the list.
  const rows = () => {
    const g = new Map();
    for (const b of panel()?.querySelectorAll('button') || [])
      if (/\p{L}|\p{N}/u.test(b.innerText)) g.set(b.className, [...(g.get(b.className) || []), b]);
    return [...g.values()].sort((a, b) => b.length - a.length)[0] || [];
  };
  const lines = (b) =>
    b.innerText
      .split('\n')
      .map((x) => x.trim())
      .filter((x) => /\p{L}|\p{N}/u.test(x));
  const until = async (f, ms) => {
    for (let t = 0; t < ms; t += 200) {
      const v = f();
      if (v) return v;
      await sleep(200);
    }
    return null;
  };
  // The list loads more places as it scrolls.
  const load = async (n) => {
    for (let i = 0, still = 0, last = -1; i < 80 && rows().length < n && still < 6; i++) {
      const r = rows();
      r[r.length - 1]?.scrollIntoView({ block: 'end' });
      let b = r[r.length - 1];
      while (b && b.scrollHeight <= b.clientHeight + 100) b = b.parentElement;
      if (b) b.scrollTop = b.scrollHeight;
      await sleep(500);
      still = rows().length === last ? still + 1 : 0;
      last = rows().length;
    }
    return rows().length;
  };
  // In a narrow window the place page covers the list, so go back. In a wide one the list stays visible.
  const back = async () => {
    await until(
      () =>
        [...document.querySelectorAll('[role=main][aria-label]')].some(
          (m) => m !== panel() && m.querySelector('h1'),
        ),
      5000,
    );
    await sleep(300);
    for (let i = 0; i < 3 && !panel(); i++) {
      [...document.querySelectorAll('button')]
        .find((b) => b.offsetWidth && /^(返回|Back)/.test(b.getAttribute('aria-label') || ''))
        ?.click();
      await until(panel, 4000);
    }
    await sleep(250);
  };
  (async () => {
    if (!(await until(panel, 10000)))
      throw Error('List not found. Check that it is shared publicly.');
    L.name = document.querySelector('h1')?.innerText.trim() || '';
    L.total = +panel().innerText.match(/(\d+)\s*(?:個地點|places?\b)/i)[1];
    const found = await load(L.total);
    if (found !== L.total) throw Error(`The list has ${L.total} places, but only ${found} loaded`);
    for (let i = 0; i < L.total; i++) {
      await until(() => panel() && rows().length, 8000);
      await load(i + 1);
      const row = rows()[i];
      if (!row) throw Error(`Cannot read place ${i + 1}`);
      const name = lines(row)[0],
        before = location.href;
      let url = '';
      for (let t = 0; t < 2 && !url; t++) {
        rows()[i]?.click();
        url =
          (await until(
            () =>
              /\/maps\/place\/.*!1s0x[0-9a-f]+:0x[0-9a-f]+.*!3d-?[\d.]+!4d-?[\d.]+/i.test(
                location.href,
              ) &&
              location.href !== before &&
              location.href,
            7000,
          )) || '';
        await back();
      }
      if (!url) {
        L.failed.push(name);
        continue;
      }
      // Keep only the ID and coordinates so the result stays short.
      const id = url.match(/!1s0x[0-9a-f]+:0x[0-9a-f]+/gi)?.pop(),
        pos = url.match(/!3d-?[\d.]+!4d-?[\d.]+/g)?.pop();
      // The list may show an English name. The one in the address is more reliable.
      let real = name;
      try {
        real = decodeURIComponent(url.match(/\/place\/([^/]+)\//)[1].replace(/\+/g, ' '));
      } catch {}
      L.items.push({
        name: real,
        url: `https://www.google.com/maps/place/${encodeURIComponent(real).replace(/'/g, '%27')}/data=${id}${pos}`,
      });
    }
  })()
    .catch((e) => {
      L.error = e.message;
    })
    .finally(() => {
      L.done = true;
    });
  return 'Started';
})();
