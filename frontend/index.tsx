import {
	definePlugin,
	Field,
	DialogButton,
	TextField,
	Toggle,
	Dropdown,
	usePluginConfig,
	IconsModule,
} from 'millennium';
import { useEffect, useState } from 'react';

interface LoginState {
	state: string;
	url?: string;
}

interface NowPlaying {
	ok: boolean;
	playing?: boolean;
	artist?: string;
	title?: string;
	album?: string;
	coverUrl?: string | null;
	source?: string;
	error?: string;
	login?: LoginState | null;
	logged_in?: boolean;
}

interface ShowcaseState {
	ok: boolean;
	enabled: boolean;
	cache_bytes: number;
	cache_files: number;
	daemon: boolean;
	last: {
		action?: string;
		ok?: boolean;
		error?: string;
		ts?: string;
		reused?: boolean;
		fileId?: string;
		removed?: number;
	};
}

const POLL_MS = 15000;
const TICK_MS = 30000;
const PLUGIN_ID = 'com.kukiv1272.snp';

type Lang = 'ru' | 'en';

const STRINGS: Record<Lang, Record<string, string>> = {
	ru: {
		statsfm_desc: 'Источник текущего трека',
		ph_statsfm: 'ник на stats.fm',
		lb_desc: 'Второй источник: «сейчас играет» и прослушивания за последние 30 минут',
		ph_lb: 'ник на listenbrainz.org',
		login_title: 'Вход в Steam',
		login_console: 'Открылось окно консоли — войди там (QR или логин-пароль). После входа это сообщение пропадёт.',
		login_scanned: 'Отсканировано — подтверди вход в приложении',
		login_state: 'Вход: {detail}',
		login_default: 'Откроется окно консоли: QR-код или логин с паролем',
		login_open_again: 'Открыть окно ещё раз',
		login_open: 'Открыть окно входа',
		login_opened: 'Окно входа открыто — войди в нём',
		login_failed: 'Не удалось открыть окно',
		login_restart: 'Кнопка заработает после перезапуска Steam',
		showcase_title: 'Витрина профиля',
		showcase_desc: 'Показывать карточку трека в витрине профиля',
		status_title: 'Статус «Играет в …»',
		status_desc: 'Показывать трек в статусе профиля',
		now_title: 'Сейчас играет',
		refresh: 'Обновить',
		more: 'Дополнительно',
		less: 'Свернуть',
		type_title: 'Тип витрины',
		type_featured: 'Избранная иллюстрация (одна большая)',
		type_artwork: 'Витрина иллюстраций (2×2)',
		orient_title: 'Ориентация',
		orient_wide: 'Горизонтально (баннер)',
		orient_vertical: 'Вертикально',
		orient_none: 'Обычная карточка',
		slot_title: 'Номер витрины',
		slot_desc: 'Слот на профиле, с нуля',
		dedup_title: 'Дедупликация',
		dedup_album: 'По альбому (реже заливки)',
		dedup_track: 'По треку (всегда актуально)',
		clear_exit_title: 'Чистить при закрытии Steam',
		clear_exit_desc: 'Удалять арты бота из галереи при выгрузке плагина',
		state_title: 'Состояние',
		upload: 'Залить сейчас',
		cleanup_title: 'Арты бота',
		cleanup_desc: 'Удалить все карточки бота из «Иллюстраций»',
		cleanup_btn: 'Очистить витрину',
		cache_title: 'Кеш карточек',
		cache_desc: '{size} · {count} файлов{daemon}',
		daemon_down: ' · демон не запущен',
		clear_cache: 'Очистить кеш',
		confirm: 'Точно удалить?',
		relogin_title: 'Повторный вход в Steam',
		relogin_desc: 'Открыть окно входа заново (QR или логин-пароль)',
		playing: 'Играет',
		paused: 'Пауза',
		login_hint_console: 'Вход: войди в открывшемся окне консоли',
		login_hint_scanned: 'Вход: отсканировано, подтверди в приложении',
		loading: 'Загрузка...',
		last_error: 'Ошибка',
		removed: ' · удалено: {count}',
		reused: ' · переиспользован арт',
		last_never: 'Ещё не запускалось',
		rpc_missing: 'Millennium RPC недоступен',
		unknown_error: 'неизвестная ошибка',
	},
	en: {
		statsfm_desc: 'Source of the current track',
		ph_statsfm: 'stats.fm username',
		lb_desc: 'Second source: "playing now" and listens from the last 30 minutes',
		ph_lb: 'listenbrainz.org username',
		login_title: 'Steam login',
		login_console: 'The console window is open — log in there (QR or username/password). This message disappears after login.',
		login_scanned: 'Scanned — approve the login in the app',
		login_state: 'Login: {detail}',
		login_default: 'Opens a console window: QR code or username and password',
		login_open_again: 'Open the window again',
		login_open: 'Open login window',
		login_opened: 'Login window opened — log in there',
		login_failed: 'Could not open the window',
		login_restart: 'The button works after a Steam restart',
		showcase_title: 'Profile showcase',
		showcase_desc: 'Show the track card in your profile showcase',
		status_title: 'Profile status',
		status_desc: 'Show the track in your profile status',
		now_title: 'Now playing',
		refresh: 'Refresh',
		more: 'Advanced',
		less: 'Collapse',
		type_title: 'Showcase type',
		type_featured: 'Featured artwork (one large)',
		type_artwork: 'Artwork showcase (2×2)',
		orient_title: 'Orientation',
		orient_wide: 'Horizontal (banner)',
		orient_vertical: 'Vertical',
		orient_none: 'Regular card',
		slot_title: 'Showcase number',
		slot_desc: 'Slot on the profile, starting at zero',
		dedup_title: 'Deduplication',
		dedup_album: 'By album (fewer uploads)',
		dedup_track: 'By track (always up to date)',
		clear_exit_title: 'Clean up on Steam exit',
		clear_exit_desc: "Remove the bot's artworks from the gallery when the plugin unloads",
		state_title: 'State',
		upload: 'Upload now',
		cleanup_title: 'Bot artworks',
		cleanup_desc: "Remove all the bot's cards from Artwork",
		cleanup_btn: 'Clear showcase',
		cache_title: 'Card cache',
		cache_desc: '{size} · {count} files{daemon}',
		daemon_down: ' · daemon is not running',
		clear_cache: 'Clear cache',
		confirm: 'Really delete?',
		relogin_title: 'Log in to Steam again',
		relogin_desc: 'Open the login window again (QR or username/password)',
		playing: 'Playing',
		paused: 'Paused',
		login_hint_console: 'Login: log in in the opened console window',
		login_hint_scanned: 'Login: scanned, approve it in the app',
		loading: 'Loading...',
		last_error: 'Error',
		removed: ' · removed: {count}',
		reused: ' · artwork reused',
		last_never: 'Not started yet',
		rpc_missing: 'Millennium RPC is not available',
		unknown_error: 'unknown error',
	},
};

function langFromSteam(value?: string): Lang {
	const v = String(value ?? '').toLowerCase();
	return v.startsWith('ru') ? 'ru' : 'en';
}

function tr(lang: Lang, key: string, vars?: Record<string, string | number>): string {
	let s = STRINGS[lang][key] ?? STRINGS.en[key] ?? key;
	if (vars) {
		for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
	}
	return s;
}

async function readSteamLang(): Promise<Lang> {
	try {
		const steam = (window as unknown as { SteamClient?: { Settings?: { GetCurrentLanguage?: () => Promise<string> } } }).SteamClient;
		const fn = steam?.Settings?.GetCurrentLanguage;
		if (typeof fn === 'function') return langFromSteam(await fn.call(steam!.Settings));
	} catch {}
	return 'en';
}

function useSteamLang(): Lang {
	const [lang, setLang] = useState<Lang>('en');
	useEffect(() => {
		let alive = true;
		readSteamLang().then((v) => alive && setLang(v));
		const onLocale = (e: Event) => {
			const detail = (e as CustomEvent<{ language?: string }>).detail;
			if (detail?.language) setLang(langFromSteam(detail.language));
		};
		window.addEventListener('millennium-locale-updated', onLocale);
		return () => {
			alive = false;
			window.removeEventListener('millennium-locale-updated', onLocale);
		};
	}, []);
	return lang;
}

interface RpcApi {
	callServerMethod?: (plugin: string, method: string, args?: unknown) => Promise<unknown>;
}

interface RpcFfi {
	call: (payloadType: number, plugin: string, method: string, args?: unknown) => Promise<unknown>;
}

function call<T = unknown>(name: string, args: Record<string, unknown> = {}): Promise<T> {
	const w = window as unknown as { MILLENNIUM_API?: RpcApi; Millennium?: RpcApi; MILLENNIUM_PRIVATE_INTERNAL_FOREIGN_FUNCTION_INTERFACE_DO_NOT_USE?: RpcFfi };
	const api = w.MILLENNIUM_API ?? w.Millennium;
	const ffi = w.MILLENNIUM_PRIVATE_INTERNAL_FOREIGN_FUNCTION_INTERFACE_DO_NOT_USE;
	const run = api?.callServerMethod
		? () => api.callServerMethod!(PLUGIN_ID, name, args)
		: ffi
			? () => ffi.call(0, PLUGIN_ID, name, args)
			: null;
	if (!run) return Promise.reject(new Error(tr('en', 'rpc_missing')));
	return run().then((res) => {
		let value: unknown = res;
		for (let i = 0; i < 2 && typeof value === 'string'; i++) {
			try {
				value = JSON.parse(value);
			} catch {
				break;
			}
		}
		return value as T;
	});
}

function fmtBytes(n: number, lang: Lang): string {
	const units = lang === 'ru' ? ['Б', 'КБ', 'МБ', 'ГБ'] : ['B', 'KB', 'MB', 'GB'];
	if (!n) return `0 ${units[0]}`;
	let v = n;
	let i = 0;
	while (v >= 1024 && i < units.length - 1) {
		v /= 1024;
		i++;
	}
	return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

const SettingsContent = () => {
	const lang = useSteamLang();
	const t = (key: string, vars?: Record<string, string | number>) => tr(lang, key, vars);

	const [statsfm, setStatsfm] = usePluginConfig<string>('statsfm_username');
	const [listenbrainz, setListenbrainz] = usePluginConfig<string>('listenbrainz_username');

	const [enabled, setEnabled] = usePluginConfig<boolean>('showcase_enabled');
	const [type, setType] = usePluginConfig<number>('showcase_type');
	const [stretch, setStretch] = usePluginConfig<string>('showcase_stretch');
	const [slot, setSlot] = usePluginConfig<string>('showcase_slot');
	const [dedup, setDedup] = usePluginConfig<string>('showcase_dedup');
	const [clearOnExit, setClearOnExit] = usePluginConfig<boolean>('showcase_clear_on_exit');
	const [statusEnabled, setStatusEnabled] = usePluginConfig<boolean>('status_enabled');

	const [track, setTrack] = useState<NowPlaying | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [login, setLogin] = useState<LoginState | null>(null);
	const [loggedIn, setLoggedIn] = useState<boolean | null>(null);
	const [state, setState] = useState<ShowcaseState | null>(null);
	const [tick, setTick] = useState(0);
	const [confirmClear, setConfirmClear] = useState(false);
	const [busy, setBusy] = useState<string | null>(null);
	const [loginHint, setLoginHint] = useState<string | null>(null);
	const [showAdvanced, setShowAdvanced] = useState(false);

	useEffect(() => {
		let alive = true;
		console.log('[snp] -> getNowPlaying');
		Promise.resolve(call<NowPlaying>('getNowPlaying'))
			.then((r) => {
				if (!alive) return;
				console.log('[snp] <- getNowPlaying', r?.ok, r?.error ?? '');
				setLogin(r?.login ?? null);
				setLoggedIn(r?.logged_in ?? null);
				if (r && r.ok) {
					setTrack(r);
					setError(null);
				} else {
					setTrack(null);
					setError(r?.error ?? tr(lang, 'unknown_error'));
				}
			})
			.catch((e: Error) => alive && setError(e.message));
		return () => {
			alive = false;
		};
	}, [tick, statsfm, listenbrainz]);

	const refreshState = () => {
		console.log('[snp] -> getShowcaseState');
		Promise.resolve(call<ShowcaseState>('getShowcaseState'))
			.then((s) => {
				console.log('[snp] <- getShowcaseState', s?.cache_bytes, s?.cache_files, s?.daemon);
				setState(s);
			})
			.catch((e) => console.log('[snp] !! getShowcaseState', String(e)));
	};

	useEffect(() => {
		refreshState();
		const id = setInterval(refreshState, 10000);
		return () => clearInterval(id);
	}, []);

	useEffect(() => {
		const id = setInterval(() => setTick((t) => t + 1), POLL_MS);
		return () => clearInterval(id);
	}, []);

	useEffect(() => {
		if (!confirmClear) return;
		const id = setTimeout(() => setConfirmClear(false), 3000);
		return () => clearTimeout(id);
	}, [confirmClear]);

	const doUpload = () => {
		setBusy('upload');
		Promise.resolve(call<{ ok: boolean; error?: string }>('uploadNow')).finally(() => {
			setBusy(null);
			setTimeout(refreshState, 4000);
		});
	};

	const doCleanup = () => {
		setBusy('cleanup');
		Promise.resolve(call('cleanupShowcase')).finally(() => {
			setBusy(null);
			setTimeout(refreshState, 4000);
		});
	};

	const doClearCache = () => {
		if (!confirmClear) {
			setConfirmClear(true);
			return;
		}
		setConfirmClear(false);
		setBusy('cache');
		Promise.resolve(call('clearCache')).finally(() => {
			setBusy(null);
			setTimeout(refreshState, 2500);
		});
	};

	const doOpenLogin = () => {
		setBusy('login');
		setLoginHint(null);
		Promise.resolve(call<{ ok: boolean }>('openLogin'))
			.then((r) => setLoginHint(r?.ok ? t('login_opened') : t('login_failed')))
			.catch(() => setLoginHint(t('login_restart')))
			.finally(() => setBusy(null));
	};

	const statusLine = login
		? login.state === 'console'
			? t('login_hint_console')
			: login.state === 'scanned'
				? t('login_hint_scanned')
				: login.state === 'error'
					? t('login_state', { detail: login.detail || t('unknown_error') })
					: t('login_state', { detail: login.state })
		: track
			? `${track.playing ? t('playing') : t('paused')} · ${track.artist} — ${track.title}${track.source ? ` · ${track.source}` : ''}`
			: (error ?? t('loading'));

	const last = state?.last;
	const lastLine = last?.ts
		? `${last.ok ? 'OK' : t('last_error')}${last.error ? `: ${last.error}` : ''}${last.removed != null ? t('removed', { count: last.removed }) : ''}${last.reused ? t('reused') : ''}`
		: t('last_never');

	const showLogin = login !== null || loggedIn !== true;

	const TYPE_OPTIONS = [
		{ data: 22, label: t('type_featured') },
		{ data: 13, label: t('type_artwork') },
	];

	const STRETCH_OPTIONS = [
		{ data: 'wide', label: t('orient_wide') },
		{ data: 'vertical', label: t('orient_vertical') },
		{ data: 'none', label: t('orient_none') },
	];

	const DEDUP_OPTIONS = [
		{ data: 'album', label: t('dedup_album') },
		{ data: 'track', label: t('dedup_track') },
	];

	const cacheDescription = state
		? t('cache_desc', {
				size: fmtBytes(state.cache_bytes, lang),
				count: state.cache_files,
				daemon: state.daemon ? '' : t('daemon_down'),
			})
		: '...';

	return (
		<>
			<Field label="stats.fm username" description={t('statsfm_desc')} icon={<IconsModule.Settings />} bottomSeparator="standard" childrenLayout="below">
				<TextField value={statsfm ?? ''} placeholder={t('ph_statsfm')} bShowClearAction onChange={(e) => setStatsfm(e.target.value)} />
			</Field>

			<Field label="ListenBrainz username" description={t('lb_desc')} icon={<IconsModule.Settings />} bottomSeparator="standard" childrenLayout="below">
				<TextField value={listenbrainz ?? ''} placeholder={t('ph_lb')} bShowClearAction onChange={(e) => setListenbrainz(e.target.value)} />
			</Field>

			{showLogin ? (
				<Field
					label={t('login_title')}
					description={
						loginHint ??
						(login && login.state !== 'ok'
							? login.state === 'console'
								? t('login_console')
								: login.state === 'scanned'
									? t('login_scanned')
									: t('login_state', { detail: login.detail || login.state })
							: t('login_default'))
					}
					icon={<IconsModule.Settings />}
					bottomSeparator="standard"
				>
					<DialogButton onClick={doOpenLogin} disabled={busy === 'login'}>
						{login?.state === 'console' ? t('login_open_again') : t('login_open')}
					</DialogButton>
				</Field>
			) : null}

			<Field label={t('showcase_title')} description={t('showcase_desc')} icon={<IconsModule.Settings />} bottomSeparator="standard">
				<Toggle value={enabled === true} onChange={setEnabled} />
			</Field>

			<Field label={t('status_title')} description={t('status_desc')} icon={<IconsModule.Checkmark />} bottomSeparator="standard">
				<Toggle value={statusEnabled !== false} onChange={(v) => setStatusEnabled(v)} />
			</Field>

			<Field label={t('now_title')} description={statusLine} icon={<IconsModule.Checkmark />} bottomSeparator="standard">
				<DialogButton onClick={() => setTick((t) => t + 1)}>{t('refresh')}</DialogButton>
			</Field>

			{track?.coverUrl ? (
				<img
					src={track.coverUrl}
					alt="cover"
					style={{ width: '184px', height: '184px', borderRadius: '4px', objectFit: 'cover', margin: '8px 0' }}
				/>
			) : null}

			<Field bottomSeparator={showAdvanced ? 'standard' : 'thick'}>
				<DialogButton onClick={() => setShowAdvanced((v) => !v)}>{showAdvanced ? t('less') : t('more')}</DialogButton>
			</Field>

			{showAdvanced ? (
				<>
					<Field label={t('type_title')} bottomSeparator="standard">
						<Dropdown
							rgOptions={TYPE_OPTIONS}
							selectedOption={TYPE_OPTIONS.findIndex((o) => o.data === (type ?? 22))}
							onChange={(o) => setType(o.data)}
							strDefaultLabel={TYPE_OPTIONS.find((o) => o.data === (type ?? 22))?.label as string}
						/>
					</Field>

					<Field label={t('orient_title')} bottomSeparator="standard">
						<Dropdown
							rgOptions={STRETCH_OPTIONS}
							selectedOption={STRETCH_OPTIONS.findIndex((o) => o.data === (stretch ?? 'wide'))}
							onChange={(o) => setStretch(o.data)}
							strDefaultLabel={STRETCH_OPTIONS.find((o) => o.data === (stretch ?? 'wide'))?.label as string}
						/>
					</Field>

					<Field label={t('slot_title')} description={t('slot_desc')} bottomSeparator="standard">
						<TextField value={slot ?? '0'} mustBeNumeric style={{ width: '80px' }} onChange={(e) => setSlot(e.target.value || '0')} />
					</Field>

					<Field label={t('dedup_title')} bottomSeparator="standard">
						<Dropdown
							rgOptions={DEDUP_OPTIONS}
							selectedOption={DEDUP_OPTIONS.findIndex((o) => o.data === (dedup ?? 'album'))}
							onChange={(o) => setDedup(o.data)}
							strDefaultLabel={DEDUP_OPTIONS.find((o) => o.data === (dedup ?? 'album'))?.label as string}
						/>
					</Field>

					<Field label={t('clear_exit_title')} description={t('clear_exit_desc')} bottomSeparator="standard">
						<Toggle value={clearOnExit === true} onChange={setClearOnExit} />
					</Field>

					<Field label={t('state_title')} description={lastLine} bottomSeparator="standard">
						<DialogButton onClick={doUpload} disabled={busy === 'upload'}>
							{busy === 'upload' ? '...' : t('upload')}
						</DialogButton>
					</Field>

					<Field label={t('cleanup_title')} description={t('cleanup_desc')} bottomSeparator="standard">
						<DialogButton onClick={doCleanup} disabled={busy === 'cleanup'}>
							{busy === 'cleanup' ? '...' : t('cleanup_btn')}
						</DialogButton>
					</Field>

					<Field label={t('cache_title')} description={cacheDescription} bottomSeparator="standard">
						<DialogButton onClick={doClearCache} disabled={busy === 'cache'}>
							{confirmClear ? t('confirm') : t('clear_cache')}
						</DialogButton>
					</Field>

					<Field label={t('relogin_title')} description={t('relogin_desc')} bottomSeparator="thick">
						<DialogButton onClick={doOpenLogin} disabled={busy === 'login'}>
							{busy === 'login' ? '...' : t('login_open')}
						</DialogButton>
					</Field>
				</>
			) : null}
		</>
	);
};

async function syncLanguage() {
	try {
		const lang = await readSteamLang();
		await call('setLanguage', { lang });
		console.log('[snp] language ->', lang);
	} catch (e) {
		console.log('[snp] !! setLanguage', String(e));
	}
}

export default definePlugin(() => {
	console.log('[snp] frontend loaded');

	syncLanguage();
	window.addEventListener('millennium-locale-updated', () => {
		syncLanguage();
	});

	setInterval(() => {
		console.log('[snp] -> tick');
		Promise.resolve(call('tick'))
			.then((r) => console.log('[snp] <- tick', JSON.stringify(r)))
			.catch((e) => console.log('[snp] !! tick', String(e)));
	}, TICK_MS);

	return {
		title: 'Steam Now Playing',
		icon: <IconsModule.Settings />,
		content: <SettingsContent />,
	};
});
