const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');

const root = path.join(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');
const index = read('public/index.html');

function request(server, requestPath, headers = {}) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1', port, path: requestPath, method: 'GET', headers,
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks),
      }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('SEO head, structured data and visible landing identify Sikka Safe Speed from Storexia', () => {
  assert.match(index, /<html lang="ar" dir="rtl">/);
  assert.match(index, /<title>Sikka Safe Speed \| سكة — منصة توصيل ركاب مصرية من Storexia<\/title>/);
  assert.match(index, /<meta name="description" content="[^"]*Sikka Safe Speed[^"]*"/);
  assert.match(index, /<meta name="robots" content="index, follow" \/>/);
  assert.doesNotMatch(index, /noindex/i);
  assert.match(index, /<link rel="canonical" href="https:\/\/sikka\.storexia\.site\/" \/>/);
  for (const property of ['og:type', 'og:site_name', 'og:locale', 'og:title', 'og:description', 'og:url', 'og:image']) {
    assert.match(index, new RegExp(`property="${property}"`));
  }
  for (const name of ['twitter:card', 'twitter:title', 'twitter:description', 'twitter:image']) {
    assert.match(index, new RegExp(`name="${name}"`));
  }
  const jsonLd = index.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(jsonLd, 'JSON-LD exists');
  const graph = JSON.parse(jsonLd[1])['@graph'];
  assert.deepEqual(graph.map((item) => item['@type']).sort(), [
    'Organization', 'SoftwareApplication', 'WebSite',
  ]);
  assert.equal(JSON.stringify(graph).includes('aggregateRating'), false);
  assert.equal(JSON.stringify(graph).includes('"offers"'), false);
  assert.match(index, /id="landing" class="screen landing-screen active"/);
  assert.match(index, /Sikka Safe Speed منصة توصيل ركاب مصرية من Storexia/);
  assert.match(index, /href="\/privacy\.html"/);
  assert.match(index, /href="\/terms\.html"/);
  assert.match(index, /href="\/contact\.html"/);
  assert.match(index, /id="landingInstallBtn"/);
  assert.match(index, /assets\/ride-car-city\.svg/);
  assert.match(index, /assets\/ride-car-intercity\.svg/);
});

test('robots, sitemap and indexable legal/contact pages agree', () => {
  const robots = read('public/robots.txt');
  assert.match(robots, /^User-agent: \*$/m);
  assert.match(robots, /^Allow: \/$/m);
  assert.match(robots, /^Disallow: \/api\/$/m);
  assert.match(robots, /^Sitemap: https:\/\/sikka\.storexia\.site\/sitemap\.xml$/m);

  const sitemap = read('public/sitemap.xml');
  const locations = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
  assert.deepEqual(locations, [
    'https://sikka.storexia.site/',
    'https://sikka.storexia.site/cities/',
    'https://sikka.storexia.site/cities/assiut.html',
    'https://sikka.storexia.site/cities/el-badari.html',
    'https://sikka.storexia.site/cities/sidfa.html',
    'https://sikka.storexia.site/cities/cairo.html',
    'https://sikka.storexia.site/cities/alexandria.html',
    'https://sikka.storexia.site/cities/mansoura.html',
    'https://sikka.storexia.site/privacy.html',
    'https://sikka.storexia.site/terms.html',
    'https://sikka.storexia.site/contact.html',
  ]);

  for (const page of ['privacy.html', 'terms.html', 'contact.html']) {
    const html = read(`public/${page}`);
    assert.match(html, /<html lang="ar" dir="rtl">/);
    assert.match(html, /Sikka Safe Speed/);
    assert.match(html, /Storexia/);
    assert.match(html, new RegExp(`rel="canonical" href="https://sikka\\.storexia\\.site/${page}"`));
    assert.match(html, /<meta name="description"/);
    assert.match(html, /<meta name="robots" content="index, follow" \/>/);
    assert.doesNotMatch(html, /noindex/i);
  }
});

test('landing DOM ids and navigation targets are consistent', () => {
  const ids = [...index.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length, 'duplicate element ids');
  const idSet = new Set(ids);
  for (const match of index.matchAll(/data-go="([^"]+)"/g)) {
    assert.ok(idSet.has(match[1]), `data-go target exists: ${match[1]}`);
  }
  const activeScreens = [...index.matchAll(/class="screen[^"]*\bactive\b[^"]*"/g)];
  assert.equal(activeScreens.length, 1);
});

test('performance loading hints defer scripts and lazy-load noncritical assets', () => {
  const externalScripts = [...index.matchAll(/<script([^>]+)src="([^"]+)"([^>]*)><\/script>/g)];
  assert.ok(externalScripts.length >= 8);
  for (const script of externalScripts) {
    assert.match(`${script[1]} ${script[3]}`, /\bdefer\b/, `deferred: ${script[2]}`);
  }
  // CSP blocks inline handlers, so preload/onload stylesheet swaps never run.
  assert.match(index, /<link rel="stylesheet" href="css\/leaflet\.css" \/>/);
  assert.match(index, /<link rel="stylesheet" href="css\/features\.css" \/>/);
  assert.doesNotMatch(index, /rel="preload" as="style"[^>]*onload=/);
  // Font is embedded as data URI: no Google Fonts dependency at all.
  assert.doesNotMatch(index, /fonts\.googleapis\.com|fonts\.gstatic\.com/);
  assert.match(index, /<link rel="stylesheet" href="css\/font\.css" \/>/);
  assert.match(index, /loading="lazy" decoding="async"/);
  assert.match(read('public/css/style.css'), /content-visibility:\s*auto/);
});

test('coordinator wiring mounts comms/promos/push and coupon lifecycle safely', () => {
  const server = read('src/index.js');
  assert.match(server, /createCommsRouter\(\{/);
  assert.match(server, /createPromosRouter\(\{/);
  assert.match(server, /onNotify: createPushNotificationHook\(pushService\)/);
  assert.match(server, /await ensureCommsSchema\(\{ query \}\);/);
  assert.match(server, /await ensurePromosSchema\(\{ query \}\);/);
  assert.match(server, /promoHelpers\.previewCoupon/);
  assert.match(server, /promoHelpers\.reserveCoupon/);
  assert.equal((server.match(/promoHelpers\.repriceCouponReservation/g) || []).length, 2);
  assert.match(server, /promoHelpers\.redeemCouponForRide/);
  assert.match(server, /promoHelpers\.consumeDriverCommissionOffer/);

  const acceptStart = server.indexOf("app.post('/api/rides/:id/accept'");
  const offersStart = server.indexOf("app.post('/api/rides/:id/offers'");
  const cancelStart = server.indexOf("app.post('/api/rides/:id/cancel'");
  assert.ok(acceptStart >= 0 && offersStart > acceptStart && cancelStart > offersStart);
  assert.doesNotMatch(server.slice(acceptStart, offersStart), /reason: 'ride_cancelled'/);
  assert.match(server.slice(cancelStart), /releaseCouponForRide\(\{\s*rideId: ride\.id, reason: 'ride_cancelled'/);
  assert.match(read('public/js/app.js'), /get map\(\) \{ return map; \}/);
});

test('static server gzips public assets, sets safe cache, and never gzips API', async (t) => {
  process.env.DATABASE_URL ||= 'postgres://sikka:sikka@127.0.0.1:5432/sikka';
  process.env.JWT_SECRET ||= 'test-only-jwt-secret-for-static-routes';
  delete require.cache[require.resolve('../src/index')];
  const { app } = require('../src/index');
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once('listening', resolve));

  const home = await request(server, '/', { 'Accept-Encoding': 'gzip' });
  assert.equal(home.status, 200);
  assert.equal(home.headers['content-encoding'], 'gzip');
  assert.match(home.headers.vary || '', /Accept-Encoding/);
  assert.equal(home.headers['cache-control'], 'no-cache');
  assert.match(zlib.gunzipSync(home.body).toString('utf8'), /Sikka Safe Speed/);

  const robots = await request(server, '/robots.txt', { 'Accept-Encoding': 'gzip' });
  assert.equal(robots.status, 200);
  assert.equal(robots.headers['cache-control'], 'no-cache');
  assert.match(robots.body.toString('utf8'), /Sitemap: https:\/\/sikka\.storexia\.site\/sitemap\.xml/);

  const sitemap = await request(server, '/sitemap.xml', { 'Accept-Encoding': 'gzip' });
  assert.equal(sitemap.status, 200);
  assert.equal(sitemap.headers['cache-control'], 'no-cache');
  assert.match(zlib.gunzipSync(sitemap.body).toString('utf8'), /<urlset/);

  const script = await request(server, '/js/app.js', { 'Accept-Encoding': 'gzip' });
  assert.equal(script.status, 200);
  assert.equal(script.headers['content-encoding'], 'gzip');
  assert.match(script.headers['cache-control'], /max-age=3600/);
  assert.match(script.headers['cache-control'], /stale-while-revalidate=86400/);

  const api = await request(server, '/api/not-a-real-route', { 'Accept-Encoding': 'gzip' });
  assert.equal(api.status, 404);
  assert.equal(api.headers['content-encoding'], undefined);
});
