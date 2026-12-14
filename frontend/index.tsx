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

function fmtBytes(n: number): string {
	if (!n) return '0 ╨С';
	const units = ['╨С', '╨Ъ╨С', '╨Ь╨С', '╨У╨С'];
	let v = n;
	let i = 0;
	while (v >= 1024 && i < units.length - 1) {
		v /= 1024;
		i++;
	}
	return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

const TYPE_OPTIONS = [
	{ data: 22, label: '╨Ш╨╖╨▒╤А╨░╨╜╨╜╨░╤П ╨╕╨╗╨╗╤О╤Б╤В╤А╨░╤Ж╨╕╤П (╨╛╨┤╨╜╨░ ╨▒╨╛╨╗╤М╤И╨░╤П)' },
	{ data: 13, label: '╨Т╨╕╤В╤А╨╕╨╜╨░ ╨╕╨╗╨╗╤О╤Б╤В╤А╨░╤Ж╨╕╨╣ (2├Ч2)' },
];

const STRETCH_OPTIONS = [
	{ data: 'wide', label: '╨У╨╛╤А╨╕╨╖╨╛╨╜╤В╨░╨╗╤М╨╜╨╛ (╨▒╨░╨╜╨╜╨╡╤А)' },
	{ data: 'vertical', label: '╨Т╨╡╤А╤В╨╕╨║╨░╨╗╤М╨╜╨╛' },
	{ data: 'none', label: '╨Ю╨▒╤Л╤З╨╜╨░╤П ╨║╨░╤А╤В╨╛╤З╨║╨░' },
];

const DEDUP_OPTIONS = [
	{ data: 'album', label: '╨Я╨╛ ╨░╨╗╤М╨▒╨╛╨╝╤Г (╤А╨╡╨╢╨╡ ╨╖╨░╨╗╨╕╨▓╨║╨╕)' },
	{ data: 'track', label: '╨Я╨╛ ╤В╤А╨╡╨║╤Г (╨▓╤Б╨╡╨│╨┤╨░ ╨░╨║╤В╤Г╨░╨╗╤М╨╜╨╛)' },
];


const SettingsContent = () => {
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

	// ╨в╨╡╨║╤Г╤Й╨╕╨╣ ╤В╤А╨╡╨║
	useEffect(() => {
		let alive = true;
		console.log('[snp] -> getNowPlaying');
		Promise.resolve(backend.getNowPlaying() as unknown as Promise<NowPlaying>)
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
					setError(r?.error ?? 'unknown error');
				}
			})
			.catch((e: Error) => alive && setError(e.message));
		return () => {
			alive = false;
		};
	}, [tick, statsfm, listenbrainz]);

	// ╨б╨╛╤Б╤В╨╛╤П╨╜╨╕╨╡ ╨▓╨╕╤В╤А╨╕╨╜╤Л ╨╕ ╨║╨╡╤И╨░
	const refreshState = () => {
		console.log('[snp] -> getShowcaseState');
		Promise.resolve(backend.getShowcaseState() as unknown as Promise<ShowcaseState>)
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

	// ╨Ю╤З╨╕╤Б╤В╨║╨░ ╨┐╨╛╨┤╤В╨▓╨╡╤А╨╢╨┤╨╡╨╜╨╕╤П ╤З╨╡╤А╨╡╨╖ 3 ╤Б╨╡╨║╤Г╨╜╨┤╤Л
	useEffect(() => {
		if (!confirmClear) return;
		const id = setTimeout(() => setConfirmClear(false), 3000);
		return () => clearTimeout(id);
	}, [confirmClear]);

	const doUpload = () => {
		setBusy('upload');
		Promise.resolve(backend.uploadNow() as unknown as Promise<{ ok: boolean; error?: string }>)
			.finally(() => {
				setBusy(null);
				setTimeout(refreshState, 4000);
			});
	};

	const doCleanup = () => {
		setBusy('cleanup');
		Promise.resolve(backend.cleanupShowcase() as unknown as Promise<unknown>).finally(() => {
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
		Promise.resolve(backend.clearCache() as unknown as Promise<unknown>).finally(() => {
			setBusy(null);
			setTimeout(refreshState, 2500);
		});
	};

	const doOpenLogin = () => {
		setBusy('login');
		setLoginHint(null);
		Promise.resolve(backend.openLogin() as unknown as Promise<{ ok: boolean }>)
			.then((r) => setLoginHint(r?.ok ? '╨Ю╨║╨╜╨╛ ╨▓╤Е╨╛╨┤╨░ ╨╛╤В╨║╤А╤Л╤В╨╛ тАФ ╨▓╨╛╨╣╨┤╨╕ ╨▓ ╨╜╤С╨╝' : '╨Э╨╡ ╤Г╨┤╨░╨╗╨╛╤Б╤М ╨╛╤В╨║╤А╤Л╤В╤М ╨╛╨║╨╜╨╛'))
			.catch(() => setLoginHint('╨Ъ╨╜╨╛╨┐╨║╨░ ╨╖╨░╤А╨░╨▒╨╛╤В╨░╨╡╤В ╨┐╨╛╤Б╨╗╨╡ ╨┐╨╡╤А╨╡╨╖╨░╨┐╤Г╤Б╨║╨░ Steam'))
			.finally(() => setBusy(null));
	};

	const statusLine = login
		? login.state === 'console'
			? '╨Т╤Е╨╛╨┤: ╨▓╨╛╨╣╨┤╨╕ ╨▓ ╨╛╤В╨║╤А╤Л╨▓╤И╨╡╨╝╤Б╤П ╨╛╨║╨╜╨╡ ╨║╨╛╨╜╤Б╨╛╨╗╨╕'
			: login.state === 'scanned'
				? '╨Т╤Е╨╛╨┤: ╨╛╤В╤Б╨║╨░╨╜╨╕╤А╨╛╨▓╨░╨╜╨╛, ╨┐╨╛╨┤╤В╨▓╨╡╤А╨┤╨╕ ╨▓ ╨┐╤А╨╕╨╗╨╛╨╢╨╡╨╜╨╕╨╕'
				: login.state === 'error'
					? `╨Т╤Е╨╛╨┤: ${login.detail || '╨╛╤И╨╕╨▒╨║╨░'}`
					: `╨Т╤Е╨╛╨┤: ${login.state}`
		: track
			? `${track.playing ? '╨Ш╨│╤А╨░╨╡╤В' : '╨Я╨░╤Г╨╖╨░'} ┬╖ ${track.artist} тАФ ${track.title}${track.source ? ` ┬╖ ${track.source}` : ''}`
			: (error ?? '╨Ч╨░╨│╤А╤Г╨╖╨║╨░...');

	const last = state?.last;
	const lastLine = last?.ts
		? `${last.ok ? 'OK' : '╨Ю╤И╨╕╨▒╨║╨░'}${last.error ? `: ${last.error}` : ''}${last.removed != null ? ` ┬╖ ╤Г╨┤╨░╨╗╨╡╨╜╨╛: ${last.removed}` : ''}${last.reused ? ' ┬╖ ╨┐╨╡╤А╨╡╨╕╤Б╨┐╨╛╨╗╤М╨╖╨╛╨▓╨░╨╜ ╨░╤А╤В' : ''}`
		: '╨Х╤Й╤С ╨╜╨╡ ╨╖╨░╨┐╤Г╤Б╨║╨░╨╗╨╛╤Б╤М';

	// ╨Т╤Е╨╛╨┤ ╨▓╤Л╨┐╨╛╨╗╨╜╨╡╨╜ (╤В╨╛╨║╨╡╨╜ ╤Б╨╛╤Е╤А╨░╨╜╤С╨╜, ╨┐╨░╨╜╨╡╨╗╤М ╨╜╨╡ ╨┐╤А╨╛╤Б╨╕╤В ╨╗╨╛╨│╨╕╨╜) тАФ ╨┐╤Г╨╜╨║╤В ╤Б╨║╤А╤Л╨▓╨░╨╡╨╝.
	const showLogin = login !== null || loggedIn !== true;

	return (
		<>
			{/* --- Основное ------------------------------------------------------ */}
			<Field
				label="stats.fm username"
				description="Источник текущего трека"
				icon={<IconsModule.Settings />}
				bottomSeparator="standard"
				childrenLayout="below"
			>
				<TextField value={statsfm ?? ''} placeholder="ник на stats.fm" bShowClearAction onChange={(e) => setStatsfm(e.target.value)} />
			</Field>

			<Field
				label="ListenBrainz username"
				description="Второй источник: «сейчас играет» и прослушивания за последние 30 минут"
				icon={<IconsModule.Settings />}
				bottomSeparator="standard"
				childrenLayout="below"
			>
				<TextField value={listenbrainz ?? ''} placeholder="ник на listenbrainz.org" bShowClearAction onChange={(e) => setListenbrainz(e.target.value)} />
			</Field>

			{showLogin ? (
				<Field
					label="Вход в Steam"
					description={
						loginHint ??
						(login && login.state !== 'ok'
							? login.state === 'console'
								? 'Открылось окно консоли — войди там (QR или логин-пароль). После входа это сообщение пропадёт.'
								: login.state === 'scanned'
									? 'Отсканировано — подтверди вход в приложении'
									: `Вход: ${login.detail || login.state}`
							: 'Откроется окно консоли: QR-код или логин с паролем')
					}
					icon={<IconsModule.Settings />}
					bottomSeparator="standard"
				>
					<DialogButton onClick={doOpenLogin} disabled={busy === 'login'}>
						{login?.state === 'console' ? 'Открыть окно ещё раз' : 'Открыть окно входа'}
					</DialogButton>
				</Field>
			) : null}

			<Field
				label="Витрина профиля"
				description="Показывать карточку трека в витрине профиля"
				icon={<IconsModule.Settings />}
				bottomSeparator="standard"
			>
				<Toggle value={enabled === true} onChange={setEnabled} />
			</Field>

			<Field
				label="Статус «Играет в …»"
				description="Показывать трек в статусе профиля"
				icon={<IconsModule.Checkmark />}
				bottomSeparator="standard"
			>
				<Toggle value={statusEnabled !== false} onChange={(v) => setStatusEnabled(v)} />
			</Field>

			<Field label="Сейчас играет" description={statusLine} icon={<IconsModule.Checkmark />} bottomSeparator="standard">
				<DialogButton onClick={() => setTick((t) => t + 1)}>Обновить</DialogButton>
			</Field>

			{track?.coverUrl ? (
				<img
					src={track.coverUrl}
					alt="cover"
					style={{ width: '184px', height: '184px', borderRadius: '4px', objectFit: 'cover', margin: '8px 0' }}
				/>
			) : null}

			{/* --- Дополнительно (свёрнуто по умолчанию) -------------------------- */}
			<Field bottomSeparator={showAdvanced ? 'standard' : 'thick'}>
				<DialogButton onClick={() => setShowAdvanced((v) => !v)}>
					{showAdvanced ? '▴ Скрыть дополнительные настройки' : '▾ Дополнительные настройки'}
				</DialogButton>
			</Field>

			{showAdvanced ? (
				<>
					<Field label="Тип витрины" bottomSeparator="standard">
						<Dropdown
							rgOptions={TYPE_OPTIONS}
							selectedOption={TYPE_OPTIONS.findIndex((o) => o.data === (type ?? 22))}
							onChange={(o) => setType(o.data)}
							strDefaultLabel={TYPE_OPTIONS.find((o) => o.data === (type ?? 22))?.label as string}
						/>
					</Field>

					<Field label="Ориентация" bottomSeparator="standard">
						<Dropdown
							rgOptions={STRETCH_OPTIONS}
							selectedOption={STRETCH_OPTIONS.findIndex((o) => o.data === (stretch ?? 'wide'))}
							onChange={(o) => setStretch(o.data)}
							strDefaultLabel={STRETCH_OPTIONS.find((o) => o.data === (stretch ?? 'wide'))?.label as string}
						/>
					</Field>

					<Field label="Номер витрины" description="Слот на профиле, с нуля" bottomSeparator="standard">
						<TextField
							value={slot ?? '0'}
							mustBeNumeric
							style={{ width: '80px' }}
							onChange={(e) => setSlot(e.target.value || '0')}
						/>
					</Field>

					<Field label="Дедупликация" bottomSeparator="standard">
						<Dropdown
							rgOptions={DEDUP_OPTIONS}
							selectedOption={DEDUP_OPTIONS.findIndex((o) => o.data === (dedup ?? 'album'))}
							onChange={(o) => setDedup(o.data)}
							strDefaultLabel={DEDUP_OPTIONS.find((o) => o.data === (dedup ?? 'album'))?.label as string}
						/>
					</Field>

					<Field
						label="Чистить при закрытии Steam"
						description="Удалять арты бота из галереи при выгрузке плагина"
						bottomSeparator="standard"
					>
						<Toggle value={clearOnExit === true} onChange={setClearOnExit} />
					</Field>

					<Field label="Состояние" description={lastLine} bottomSeparator="standard">
						<DialogButton onClick={doUpload} disabled={busy === 'upload'}>
							{busy === 'upload' ? '...' : 'Залить сейчас'}
						</DialogButton>
					</Field>

					<Field label="Арты бота" description="Удалить все карточки бота из «Иллюстраций»" bottomSeparator="standard">
						<DialogButton onClick={doCleanup} disabled={busy === 'cleanup'}>
							{busy === 'cleanup' ? '...' : 'Очистить витрину'}
						</DialogButton>
					</Field>

					<Field
						label="Кеш карточек"
						description={state ? `${fmtBytes(state.cache_bytes)} · ${state.cache_files} файлов${state.daemon ? '' : ' · демон не запущен'}` : '...'}
						bottomSeparator="standard"
					>
						<DialogButton onClick={doClearCache} disabled={busy === 'cache'}>
							{confirmClear ? 'Точно удалить?' : 'Очистить кеш'}
						</DialogButton>
					</Field>

					<Field
						label="Повторный вход в Steam"
						description="Открыть окно входа заново (QR или логин-пароль)"
						bottomSeparator="thick"
					>
						<DialogButton onClick={doOpenLogin} disabled={busy === 'login'}>
							{busy === 'login' ? '...' : 'Открыть окно входа'}
						</DialogButton>
					</Field>
				</>
			) : null}

		</>
	);
};

export default definePlugin(() => {
	console.log('[snp] frontend loaded');

	// Тик работает, пока открыт клиент: опрос источников + авто-заливка.
	setInterval(() => {
		console.log('[snp] -> tick');
		Promise.resolve(backend.tick() as unknown as Promise<unknown>)
			.then((r) => console.log('[snp] <- tick', JSON.stringify(r)))
			.catch((e) => console.log('[snp] !! tick', String(e)));
	}, TICK_MS);

	return {
		title: 'Steam Now Playing',
		icon: <IconsModule.Settings />,
		content: <SettingsContent />,
	};
});