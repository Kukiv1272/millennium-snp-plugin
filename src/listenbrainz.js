// ListenBrainz: публичные данные без токена.
// playing-now отдаёт трек, который клиент прислал как «сейчас играет»;
// если такого нет — берём последний listen (например, импорт из last.fm)
// и показываем его как паузу, но только в пределах общего окна паузы.
const API = "https://api.listenbrainz.org/1";

// Cover Art Archive отвечает 307 на archive.org, а card.js редиректы не
// разворачивает. Поэтому сразу просим обложку через images.weserv.nl —
// он сам сходит по редиректу (и это уже запасной путь для CDN в card.js).
function coverUrlFor(release, group) {
  const id = release || group;
  if (!id) return "";
  const kind = release ? "release" : "release-group";
  return `https://images.weserv.nl/?url=coverartarchive.org/${kind}/${id}/front-500`;
}

export function trackFromListen(listen, playing) {
  const meta = listen?.track_metadata || {};
  const info = meta.additional_info || {};
  return {
    ok: true,
    playing,
    artist: meta.artist_name || (info.artist_names || []).join(", ") || "",
    title: meta.track_name || "",
    album: meta.release_name || "",
    coverUrl: coverUrlFor(info.release_mbid, info.release_group_mbid),
    source: "ListenBrainz",
  };
}

export async function pollListenbrainz(user, fetchJson, proxy, maxAgeMs = 30 * 60 * 1000) {
  const base = `${API}/user/${encodeURIComponent(user)}`;
  const now = await fetchJson(`${base}/playing-now`, proxy);
  const current = now?.payload?.listens?.[0];
  if (current) return trackFromListen(current, true);

  const recent = await fetchJson(`${base}/listens?count=1`, proxy);
  const last = recent?.payload?.listens?.[0];
  if (!last?.listened_at) return null;
  if (Date.now() - Number(last.listened_at) * 1000 > maxAgeMs) return null;
  return trackFromListen(last, false);
}
