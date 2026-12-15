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
	if (!n) return '0 Р‘';
	const units = ['Р‘', 'РљР‘', 'РњР‘', 'Р“Р‘'];
	let v = n;
	let i = 0;
	while (v >= 1024 && i < units.length - 1) {
		v /= 1024;
		i++;
	}
	return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

const TYPE_OPTIONS = [
	{ data: 22, label: 'РР·Р±СЂР°РЅРЅР°СЏ РёР»Р»СЋСЃС‚СЂР°С†РёСЏ (РѕРґРЅР° Р±РѕР»СЊС€Р°СЏ)' },
	{ data: 13, label: 'Р’РёС‚СЂРёРЅР° РёР»Р»СЋСЃС‚СЂР°С†РёР№ (2Г—2)' },
];

const STRETCH_OPTIONS = [
	{ data: 'wide', label: 'Р“РѕСЂРёР·РѕРЅС‚Р°Р»СЊРЅРѕ (Р±Р°РЅРЅРµСЂ)' },
	{ data: 'vertical', label: 'Р’РµСЂС‚РёРєР°Р»СЊРЅРѕ' },
	{ data: 'none', label: 'РћР±С‹С‡РЅР°СЏ РєР°СЂС‚РѕС‡РєР°' },
];

const DEDUP_OPTIONS = [
	{ data: 'album', label: 'РџРѕ Р°Р»СЊР±РѕРјСѓ (СЂРµР¶Рµ Р·Р°Р»РёРІРєРё)' },
	{ data: 'track', label: 'РџРѕ С‚СЂРµРєСѓ (РІСЃРµРіРґР° Р°РєС‚СѓР°Р»СЊРЅРѕ)' },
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
			.then((r) => setLoginHint(r?.ok ? 'РћРєРЅРѕ РІС…РѕРґР° РѕС‚РєСЂС‹С‚Рѕ вЂ” РІРѕР№РґРё РІ РЅС‘Рј' : 'РќРµ СѓРґР°Р»РѕСЃСЊ РѕС‚РєСЂС‹С‚СЊ РѕРєРЅРѕ'))
			.catch(() => setLoginHint('РљРЅРѕРїРєР° Р·Р°СЂР°Р±РѕС‚Р°РµС‚ РїРѕСЃР»Рµ РїРµСЂРµР·Р°РїСѓСЃРєР° Steam'))
			.finally(() => setBusy(null));
	};

	const statusLine = login
		? login.state === 'console'
			? 'Р’С…РѕРґ: РІРѕР№РґРё РІ РѕС‚РєСЂС‹РІС€РµРјСЃСЏ РѕРєРЅРµ РєРѕРЅСЃРѕР»Рё'
			: login.state === 'scanned'
				? 'Р’С…РѕРґ: РѕС‚СЃРєР°РЅРёСЂРѕРІР°РЅРѕ, РїРѕРґС‚РІРµСЂРґРё РІ РїСЂРёР»РѕР¶РµРЅРёРё'
				: login.state === 'error'
					? `Р’С…РѕРґ: ${login.detail || 'РѕС€РёР±РєР°'}`
					: `Р’С…РѕРґ: ${login.state}`
		: track
			? `${track.playing ? 'РРіСЂР°РµС‚' : 'РџР°СѓР·Р°'} В· ${track.artist} вЂ” ${track.title}${track.source ? ` В· ${track.source}` : ''}`
			: (error ?? 'Р—Р°РіСЂСѓР·РєР°...');

	const last = state?.last;
	const lastLine = last?.ts
		? `${last.ok ? 'OK' : 'РћС€РёР±РєР°'}${last.error ? `: ${last.error}` : ''}${last.removed != null ? ` В· СѓРґР°Р»РµРЅРѕ: ${last.removed}` : ''}${last.reused ? ' В· РїРµСЂРµРёСЃРїРѕР»СЊР·РѕРІР°РЅ Р°СЂС‚' : ''}`
		: 'Р•С‰С‘ РЅРµ Р·Р°РїСѓСЃРєР°Р»РѕСЃСЊ';

	
	const showLogin = login !== null || loggedIn !== true;

	return (
		<>
			<Field
				label="stats.fm username"
				description="РСЃС‚РѕС‡РЅРёРє С‚РµРєСѓС‰РµРіРѕ С‚СЂРµРєР°"
				icon={<IconsModule.Settings />}
				bottomSeparator="standard"
				childrenLayout="below"
			>
				<TextField value={statsfm ?? ''} placeholder="РЅРёРє РЅР° stats.fm" bShowClearAction onChange={(e) => setStatsfm(e.target.value)} />
			</Field>

			<Field
				label="ListenBrainz username"
				description="Р’С‚РѕСЂРѕР№ РёСЃС‚РѕС‡РЅРёРє: В«СЃРµР№С‡Р°СЃ РёРіСЂР°РµС‚В» Рё РїСЂРѕСЃР»СѓС€РёРІР°РЅРёСЏ Р·Р° РїРѕСЃР»РµРґРЅРёРµ 30 РјРёРЅСѓС‚"
				icon={<IconsModule.Settings />}
				bottomSeparator="standard"
				childrenLayout="below"
			>
				<TextField value={listenbrainz ?? ''} placeholder="РЅРёРє РЅР° listenbrainz.org" bShowClearAction onChange={(e) => setListenbrainz(e.target.value)} />
			</Field>

			{showLogin ? (
				<Field
					label="Р’С…РѕРґ РІ Steam"
					description={
						loginHint ??
						(login && login.state !== 'ok'
							? login.state === 'console'
								? 'РћС‚РєСЂС‹Р»РѕСЃСЊ РѕРєРЅРѕ РєРѕРЅСЃРѕР»Рё вЂ” РІРѕР№РґРё С‚Р°Рј (QR РёР»Рё Р»РѕРіРёРЅ-РїР°СЂРѕР»СЊ). РџРѕСЃР»Рµ РІС…РѕРґР° СЌС‚Рѕ СЃРѕРѕР±С‰РµРЅРёРµ РїСЂРѕРїР°РґС‘С‚.'
								: login.state === 'scanned'
									? 'РћС‚СЃРєР°РЅРёСЂРѕРІР°РЅРѕ вЂ” РїРѕРґС‚РІРµСЂРґРё РІС…РѕРґ РІ РїСЂРёР»РѕР¶РµРЅРёРё'
									: `Р’С…РѕРґ: ${login.detail || login.state}`
							: 'РћС‚РєСЂРѕРµС‚СЃСЏ РѕРєРЅРѕ РєРѕРЅСЃРѕР»Рё: QR-РєРѕРґ РёР»Рё Р»РѕРіРёРЅ СЃ РїР°СЂРѕР»РµРј')
					}
					icon={<IconsModule.Settings />}
					bottomSeparator="standard"
				>
					<DialogButton onClick={doOpenLogin} disabled={busy === 'login'}>
						{login?.state === 'console' ? 'РћС‚РєСЂС‹С‚СЊ РѕРєРЅРѕ РµС‰С‘ СЂР°Р·' : 'РћС‚РєСЂС‹С‚СЊ РѕРєРЅРѕ РІС…РѕРґР°'}
					</DialogButton>
				</Field>
			) : null}

			<Field
				label="Р’РёС‚СЂРёРЅР° РїСЂРѕС„РёР»СЏ"
				description="РџРѕРєР°Р·С‹РІР°С‚СЊ РєР°СЂС‚РѕС‡РєСѓ С‚СЂРµРєР° РІ РІРёС‚СЂРёРЅРµ РїСЂРѕС„РёР»СЏ"
				icon={<IconsModule.Settings />}
				bottomSeparator="standard"
			>
				<Toggle value={enabled === true} onChange={setEnabled} />
			</Field>

			<Field
				label="РЎС‚Р°С‚СѓСЃ В«РРіСЂР°РµС‚ РІ вЂ¦В»"
				description="РџРѕРєР°Р·С‹РІР°С‚СЊ С‚СЂРµРє РІ СЃС‚Р°С‚СѓСЃРµ РїСЂРѕС„РёР»СЏ"
				icon={<IconsModule.Checkmark />}
				bottomSeparator="standard"
			>
				<Toggle value={statusEnabled !== false} onChange={(v) => setStatusEnabled(v)} />
			</Field>

			<Field label="РЎРµР№С‡Р°СЃ РёРіСЂР°РµС‚" description={statusLine} icon={<IconsModule.Checkmark />} bottomSeparator="standard">
				<DialogButton onClick={() => setTick((t) => t + 1)}>РћР±РЅРѕРІРёС‚СЊ</DialogButton>
			</Field>

			{track?.coverUrl ? (
				<img
					src={track.coverUrl}
					alt="cover"
					style={{ width: '184px', height: '184px', borderRadius: '4px', objectFit: 'cover', margin: '8px 0' }}
				/>
			) : null}

			<Field bottomSeparator={showAdvanced ? 'standard' : 'thick'}>
				<DialogButton onClick={() => setShowAdvanced((v) => !v)}>
					{showAdvanced ? 'РЎРІРµСЂРЅСѓС‚СЊ' : 'Р”РѕРїРѕР»РЅРёС‚РµР»СЊРЅРѕ'}
				</DialogButton>
			</Field>

			{showAdvanced ? (
				<>
					<Field label="РўРёРї РІРёС‚СЂРёРЅС‹" bottomSeparator="standard">
						<Dropdown
							rgOptions={TYPE_OPTIONS}
							selectedOption={TYPE_OPTIONS.findIndex((o) => o.data === (type ?? 22))}
							onChange={(o) => setType(o.data)}
							strDefaultLabel={TYPE_OPTIONS.find((o) => o.data === (type ?? 22))?.label as string}
						/>
					</Field>

					<Field label="РћСЂРёРµРЅС‚Р°С†РёСЏ" bottomSeparator="standard">
						<Dropdown
							rgOptions={STRETCH_OPTIONS}
							selectedOption={STRETCH_OPTIONS.findIndex((o) => o.data === (stretch ?? 'wide'))}
							onChange={(o) => setStretch(o.data)}
							strDefaultLabel={STRETCH_OPTIONS.find((o) => o.data === (stretch ?? 'wide'))?.label as string}
						/>
					</Field>

					<Field label="РќРѕРјРµСЂ РІРёС‚СЂРёРЅС‹" description="РЎР»РѕС‚ РЅР° РїСЂРѕС„РёР»Рµ, СЃ РЅСѓР»СЏ" bottomSeparator="standard">
						<TextField
							value={slot ?? '0'}
							mustBeNumeric
							style={{ width: '80px' }}
							onChange={(e) => setSlot(e.target.value || '0')}
						/>
					</Field>

					<Field label="Р”РµРґСѓРїР»РёРєР°С†РёСЏ" bottomSeparator="standard">
						<Dropdown
							rgOptions={DEDUP_OPTIONS}
							selectedOption={DEDUP_OPTIONS.findIndex((o) => o.data === (dedup ?? 'album'))}
							onChange={(o) => setDedup(o.data)}
							strDefaultLabel={DEDUP_OPTIONS.find((o) => o.data === (dedup ?? 'album'))?.label as string}
						/>
					</Field>

					<Field
						label="Р§РёСЃС‚РёС‚СЊ РїСЂРё Р·Р°РєСЂС‹С‚РёРё Steam"
						description="РЈРґР°Р»СЏС‚СЊ Р°СЂС‚С‹ Р±РѕС‚Р° РёР· РіР°Р»РµСЂРµРё РїСЂРё РІС‹РіСЂСѓР·РєРµ РїР»Р°РіРёРЅР°"
						bottomSeparator="standard"
					>
						<Toggle value={clearOnExit === true} onChange={setClearOnExit} />
					</Field>

					<Field label="РЎРѕСЃС‚РѕСЏРЅРёРµ" description={lastLine} bottomSeparator="standard">
						<DialogButton onClick={doUpload} disabled={busy === 'upload'}>
							{busy === 'upload' ? '...' : 'Р—Р°Р»РёС‚СЊ СЃРµР№С‡Р°СЃ'}
						</DialogButton>
					</Field>

					<Field label="РђСЂС‚С‹ Р±РѕС‚Р°" description="РЈРґР°Р»РёС‚СЊ РІСЃРµ РєР°СЂС‚РѕС‡РєРё Р±РѕС‚Р° РёР· В«РР»Р»СЋСЃС‚СЂР°С†РёР№В»" bottomSeparator="standard">
						<DialogButton onClick={doCleanup} disabled={busy === 'cleanup'}>
							{busy === 'cleanup' ? '...' : 'РћС‡РёСЃС‚РёС‚СЊ РІРёС‚СЂРёРЅСѓ'}
						</DialogButton>
					</Field>

					<Field
						label="РљРµС€ РєР°СЂС‚РѕС‡РµРє"
						description={state ? `${fmtBytes(state.cache_bytes)} В· ${state.cache_files} С„Р°Р№Р»РѕРІ${state.daemon ? '' : ' В· РґРµРјРѕРЅ РЅРµ Р·Р°РїСѓС‰РµРЅ'}` : '...'}
						bottomSeparator="standard"
					>
						<DialogButton onClick={doClearCache} disabled={busy === 'cache'}>
							{confirmClear ? 'РўРѕС‡РЅРѕ СѓРґР°Р»РёС‚СЊ?' : 'РћС‡РёСЃС‚РёС‚СЊ РєРµС€'}
						</DialogButton>
					</Field>

					<Field
						label="РџРѕРІС‚РѕСЂРЅС‹Р№ РІС…РѕРґ РІ Steam"
						description="РћС‚РєСЂС‹С‚СЊ РѕРєРЅРѕ РІС…РѕРґР° Р·Р°РЅРѕРІРѕ (QR РёР»Рё Р»РѕРіРёРЅ-РїР°СЂРѕР»СЊ)"
						bottomSeparator="thick"
					>
						<DialogButton onClick={doOpenLogin} disabled={busy === 'login'}>
							{busy === 'login' ? '...' : 'РћС‚РєСЂС‹С‚СЊ РѕРєРЅРѕ РІС…РѕРґР°'}
						</DialogButton>
					</Field>
				</>
			) : null}

		</>
	);
};

export default definePlugin(() => {
	console.log('[snp] frontend loaded');

	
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