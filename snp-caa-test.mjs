// Последняя идея: MP3TAG/MusicBrainz图片 через "coverartarchive.org" напрямую из РФ?
// Проверим CAA без weserv (редирект на archive.org — блокирован), и archive.org напрямую.
const tests = [
  ["CAA direct (redirect)", "https://coverartarchive.org/release-group/1d98b0bc-5832-49d2-a93e-463032631a2f/front-500", false],
  ["archive.org direct", "https://archive.org/services/img/f1418001-7f1e-46af-bfdb-95faeded8841", false],
  ["weserv (повторно)", "https://images.weserv.nl/?url=coverartarchive.org/release-group/1d98b0bc-5832-49d2-a93e-463032631a2f/front-500", false],
  ["wsrv.nl (новый домен weserv)", "https://wsrv.nl/?url=coverartarchive.org/release-group/1d98b0bc-5832-49d2-a93e-463032631a2f/front-500", false],
];
for (const [name, url, proxy] of tests) {
  const t0 = Date.now();
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(15000), redirect: "manual", headers: { "User-Agent": "Mozilla/5.0" } });
    console.log(`${name}: ${r.status} ${Date.now() - t0}ms loc=${(r.headers.get("location") || "").slice(0, 50)}`);
  } catch (e) {
    console.log(`${name}: FAIL ${Date.now() - t0}ms ${e.message}`);
  }
}
