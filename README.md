# Millennium-плагин: Steam Now Playing

Перенос `steam-now-playing` в плагин Millennium. Папка лежит **вне** репозитория
бота, в git ничего не попадает.

## Что умеет

- **Источники**: stats.fm (`/streams/current`), резервный last.fm
  (`user.getrecenttracks`), порядок как в боте.
- **Обложка**: из last.fm/stats.fm, фолбэк в iTunes Search (100x100 -> 600x600),
  кэш по треку.
- **Витрина профиля** (главное): тумблер включения; при включении раскрываются
  настройки — тип витрины (избранная иллюстрация / витрина иллюстраций),
  ориентация (горизонтально/вертикально/обычная), номер слота, дедупликация
  (по альбому / по треку), тумблер «чистить при закрытии Steam».
- **Заливка** выполняется отдельным нод-скриптом бота
  (`steam-now-playing/scripts/plugin-showcase.js`), который вызывается
  плагином по необходимости: при смене трека/альбома, по кнопке «Залить
  сейчас» или для очистки артов.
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
- **Auth**: не нужен — скрипт использует сохранённый `tokens.json` бота.

## Нод-скрипт

`steam-now-playing/scripts/plugin-showcase.js`:

```sh
node scripts/plugin-showcase.js upload --json <utf8.json>   # залить карточку
node scripts/plugin-showcase.js cleanup                     # удалить арты бота
node scripts/plugin-showcase.js cache-size                  # {"files":N,"bytes":M}
node scripts/plugin-showcase.js clear-cache                 # очистить cache/cards
node scripts/plugin-showcase.js state                       # последняя операция
```

`--json` принимает `{artist,title,album,cover,type,stretch,slot,dedup,force}`.
Кириллица передаётся файлом, потому что Lua на Windows работает с ANSI.

## Как плагин вызывает скрипт

1. PowerShell один раз находит `plugin-showcase.js` и пишет лаунчер
   `%TEMP%\snp_node.cmd` в кодировке OEM (cmd читает её корректно, даже если
   путь содержит кириллицу).
2. Lua дёргает лаунчер: синхронно (`io.popen`) для состояния/кеша и в фоне
   (`start /b`) для заливки и очистки.
3. Фоновые логи: `%TEMP%\snp-plugin.log`, состояние:
   `steam-now-playing/cache/plugin-state.json`.

## Сборка

```sh
npm install          # или bun install
npx starlight pack   # соберёт и поставит плагин (output_path=auto)
npx starlight watch  # dev-режим с HMR
```

После изменения фронтенда перезагрузи Steam UI. Включение: Steam → Настройки →
Millennium → Plugins → Steam Now Playing.

## Важное ограничение

Статус и заливка идут из нод-демона, который держит Steam-сессию постоянно
(`steam-user`). Поэтому бот и плагин одновременно не работают: логин второго
может выбить первого с аккаунта. Держи включённым что-то одно.
