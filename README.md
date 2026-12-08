# Millennium-плагин: Steam Now Playing

Плагин Millennium: показывает текущий трек (stats.fm / last.fm) на витрине
профиля Steam и в статусе «Играет в …». Самодостаточный проект — нод-скрипт
встроен сюда (`scripts/` + `src/`), отдельная копия бота не нужна.
Готовые сборки: [Releases](https://github.com/Kukiv1272/millennium-snp-plugin/releases).

## Что умеет

- **Источники**: stats.fm (`/streams/current`) — основной; last.fm
  (`user.getrecenttracks`) — запасной, запрашивается только если stats.fm не
  настроен или не ответил. Встроенный ключ last.fm сервис может блокировать
  (ответ 403), так что основной источник — stats.fm.
- **Обложка**: из last.fm/stats.fm, фолбэк в iTunes Search (100x100 -> 600x600),
  кэш по треку.
- **Витрина профиля** (главное): тумблер включения; при включении раскрываются
  настройки — тип витрины (избранная иллюстрация / витрина иллюстраций),
  ориентация (горизонтально/вертикально/обычная), номер слота, дедупликация
  (по альбому / по треку), тумблер «чистить при закрытии Steam».
- **Пауза**: на паузе/остановке витрина очищается, в настройках показывается
  «Пауза» с последним треком. При возобновлении карточка заливается заново.
- **Заливка** выполняется встроенным нод-скриптом (`scripts/plugin-showcase.js`):
  при смене трека/альбома, по кнопке «Залить сейчас» или для очистки артов.
- **Статус «Играет в …»** (`gamesPlayed`) ставится из того же нод-демона:
  он держит постоянную Steam-сессию и меняет текст при смене трека, снимает
  при остановке музыки. Шаблон — `STATUS_TEMPLATE` или «Слушаю {title} • {artist}».
- **Чистка при закрытии Steam**: демон следит за heartbeat плагина; когда Steam
  закрыт, при включённом тумблере удаляет арты бота, затем выходит.
- **Прокси** определяется автоматически: сначала пробуем напрямую, при
  недоступности — ищем живой локальный прокси (переменные `HTTPS_PROXY`,
  затем типовые порты 10809, 10808, 7890 и др.). Поля в настройках нет.
  Это нужно и для last.fm (403 в РФ/BY), и для загрузки файла на UGC-ingest
  (`depot-ingest.discovery.steamserver.net`), который из РФ/BY не проходит
  TLS напрямую.
- **Кеш карточек**: показывается суммарный объём и число файлов, кнопка
  очистки с подтверждением (второе нажатие в течение 3 секунд). Лежит в
  `<millennium>\cache\snp` — путь считает сам Millennium (`get_install_path`),
  поэтому он не зависит от места установки Steam и Millennium.

## Архитектура

Сеть и Steam-сессия живут в **нод-демоне**, а не в Lua: LuaJIT-бэкенд
Millennium падает при сетевых вызовах и запуске процессов из RPC-потока.
Lua только пишет/читает файлы-команды в `%TEMP%`:

| Файл | Назначение |
| --- | --- |
| `snp-cmd.json` | очередь команд (upload / cleanup / status / …) |
| `snp-config.json` | настройки: ники, путь кеша, витрина |
| `snp-nowplaying.json` | текущий трек для UI |
| `snp-state.json` | результат последней операции |
| `snp-size.json` | размер кеша |
| `snp-daemon.beat` / `snp-plugin.beat` | heartbeat демона и плагина |

## Установка

Нужен Windows x64 и Millennium 3.6+.

1. Скачайте `com.kukiv1272.snp.star` из [последнего релиза](https://github.com/Kukiv1272/millennium-snp-plugin/releases/latest).
2. Положите файл в `C:\Program Files (x86)\Steam\millennium\plugins\`.
3. Перезапустите Steam.
4. При первом запуске плагин сам извлечёт свою нод-часть в
   `<millennium>\data\com.kukiv1272.snp\app` и откроет **видимое окно консоли**
   для входа в Steam: QR-код прямо в консоли или логин + пароль со Steam Guard.

Токен сохраняется в `<millennium>\data\com.kukiv1272.snp\tokens.json` — он
переживает обновления плагина (в отличие от содержимого самого `.star`), в git
не попадает. Если окно закрылось без входа, его можно открыть кнопкой
«Открыть окно входа» в настройках плагина.

На целевой машине не нужны ни клон репозитория, ни установленный Node.js, ни
`npm install`: `node.exe` и `node_modules` лежат внутри `.star`.

## Сборка из исходников

```sh
npm install          # зависимости и Lua-языковой сервер
npm run build        # prebuild режет node.exe на части <64 МБ, затем pack
                     # собирает ОДИН .star: Lua, фронтенд, нод-скрипт,
                     # node_modules и node.exe внутри
npx starlight watch  # dev-режим с HMR
```

`npm run build` требует `vendor/node.exe` (portable Node для Windows). При первом
запуске `scripts/split-node.mjs` сам переносит `runtime/node.exe` в `vendor/`,
если `vendor/node.exe` ещё нет.

Полученный `.star` самодостаточен. Millennium **не** распаковывает ассеты в
`plugins\<id>\`: он отдаёт их бэкенду через `millennium.assets`. Поэтому при
первом запуске (и после обновления `.star`) бэкенд сам извлекает нод-часть в
постоянную папку `<millennium>\data\com.kukiv1272.snp\app\` и запускает
`node.exe` оттуда.

`node.exe` (~100 МБ) едет в `.star` двумя частями: у распаковщика Millennium
жёсткий лимит 64 МБ на ассет, поэтому сборка режет его, а бэкенд склеивает
обратно в `app\runtime\node.exe`.

Альтернатива окну входа — скопировать готовый `tokens.json` из бота
[steam-now-playing](https://github.com/Kukiv1272/steam-now-playing) в
`<millennium>\data\com.kukiv1272.snp\tokens.json`.

## Нод-скрипт

```sh
node scripts/plugin-showcase.js upload --json <utf8.json>   # залить карточку
node scripts/plugin-showcase.js cleanup                     # удалить арты бота
node scripts/plugin-showcase.js cache-size                  # {"files":N,"bytes":M}
node scripts/plugin-showcase.js clear-cache                 # очистить кеш
node scripts/plugin-showcase.js state                       # последняя операция
```

`--json` принимает `{artist,title,album,cover,type,stretch,slot,dedup,force}`.
Кириллица передаётся файлом, потому что Lua на Windows работает с ANSI.

## Как плагин запускает демон

1. Бэкенд получает id плагина и путь установки Millennium из Lua-глобалов
   `MILLENNIUM_PLUGIN_SECRET_NAME` / `MILLENNIUM_PLUGIN_SECRET_BACKEND_ABSOLUTE`
   (`os.getenv` их не видит) и `millennium.get_install_path()`.
2. Если в `<millennium>\data\<id>\app` ещё нет `scripts\plugin-showcase.js` и
   `runtime\node.exe`, бэкенд извлекает нод-часть из `.star` через
   `millennium.assets` в корутине (чтобы не подвешивать загрузку Steam) и
   склеивает `node.exe` из частей.
3. Пути пишутся в UTF-8-файл `%TEMP%\snp-paths.json` (кириллицу нельзя передать
   через командную строку). PowerShell читает его и создаёт лаунчеры
   `%TEMP%\snp_node.cmd` / `snp_daemon.cmd` в кодировке OEM.
4. Демон запускается скрыто через WMI (`Win32_Process Create` + VBS) — процесс
   живёт вне дерева Steam и переживает перезагрузку плагина.
5. В `%TEMP%\snp-build.txt` пишется build-id сборки. Демон раз в 5 секунд
   сверяет его и при обновлении `.star` перезапускает себя сам своим же
   `node.exe` (с паузой, чтобы не подняться дважды).
6. Окно входа открывает бэкенд из процесса Steam — там интерактивный рабочий
   стол; окно, запущенное демоном, оказывается невидимым. Повторно при
   перезапуске бэкенда оно не открывается, если уже открыто.

## Важное ограничение

Статус и заливка идут из нод-демона, который держит Steam-сессию постоянно
(`steam-user`). Поэтому бот и плагин одновременно не работают: логин второго
может выбить первого с аккаунта. Держи включённым что-то одно.
