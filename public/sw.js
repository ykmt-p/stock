// 圏外でもアプリを開けるようにするための Service Worker。
// 画面のファイル（HTML・JS・CSS・画像）は、電波があるときは毎回新しいものを取りにいき、
// 取れたら端末に保存する。取れないときだけ保存したものを使う（新しい版を出したときに古い画面が残り続けないため）。
// API（/api/）は扱わない。ログイン切れや家族の変更を、古い応答で隠さないため。
const CACHE = 'stock-shell-v1';

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // 消すのは画面のファイルの古い版だけ。メモの画像（stock-memos-）はアプリが管理しているので触らない
      for (const key of await caches.keys()) if (key.startsWith('stock-shell-') && key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  event.respondWith(networkFirst(req));
});

const networkFirst = async (req) => {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    // Access のログイン画面への転送や失敗の応答は保存しない（保存すると圏外でログイン画面が出てしまう）
    if (res.ok && res.type === 'basic' && !res.redirected) await cache.put(cacheKey(req), res.clone());
    return res;
  } catch (e) {
    const hit = await cache.match(cacheKey(req));
    if (hit) return hit;
    throw e;
  }
};

// 画面を開く要求は、ハッシュや問い合わせ文字列の違いにかかわらず同じ1ページとして保存する
const cacheKey = (req) => (req.mode === 'navigate' ? new Request(new URL('/', self.location.origin)) : req);
