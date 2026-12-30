import { DeleteIcon, RefreshIcon, useAction, useHost, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { PreferenceSectionProps } from "@earendil-works/pi-roam/v1/web/preferences";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
	type CleanupConfig,
	type CleanupPreview,
	type CleanupRunSummary,
	type CleanupStatus,
	type FileTypePreset,
	UploadCleanupService,
} from "../contract.ts";
import { messages } from "../messages.ts";
import "./upload-cleanup.css";

const INTERVAL_OPTIONS = [
	{ hours: 6, labelKey: "interval6h" as const },
	{ hours: 24, labelKey: "interval24h" as const },
	{ hours: 168, labelKey: "interval168h" as const },
] as const;

const PRESET_OPTIONS: readonly { readonly id: FileTypePreset; readonly hint: string }[] = [
	{ id: "videos", hint: ".mov, .mp4, .webm, .m4v" },
	{ id: "images", hint: ".png, .jpg, .jpeg, .webp, .gif, .heic" },
	{ id: "all", hint: "Every file type" },
];

function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
	const units = ["B", "KB", "MB", "GB", "TB"];
	let value = bytes;
	let unitIdx = 0;
	while (value >= 1024 && unitIdx < units.length - 1) {
		value /= 1024;
		unitIdx += 1;
	}
	const digits = unitIdx === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
	return `${value.toFixed(digits)} ${units[unitIdx]}`;
}

function formatFileCount(count: number): string {
	return count === 1 ? "1 file" : `${count.toLocaleString()} files`;
}

function formatTimestamp(ms: number): string {
	try {
		return new Intl.DateTimeFormat(undefined, {
			month: "short",
			day: "numeric",
			hour: "numeric",
			minute: "2-digit",
		}).format(new Date(ms));
	} catch {
		return new Date(ms).toLocaleString();
	}
}

function parseCustomExtensionsText(text: string): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	for (const raw of text.split(/[\s,;]+/)) {
		let cleaned = raw.trim().toLowerCase();
		if (cleaned.startsWith("*")) cleaned = cleaned.slice(1);
		if (!cleaned) continue;
		if (!cleaned.startsWith(".")) cleaned = `.${cleaned}`;
		if (cleaned.includes("/") || cleaned.includes("\\") || cleaned.includes("..")) continue;
		if (!/^\.[a-z0-9][a-z0-9._-]{0,30}$/.test(cleaned)) continue;
		if (!seen.has(cleaned)) {
			seen.add(cleaned);
			result.push(cleaned);
		}
	}
	return result;
}

function clampDays(raw: string, fallback: number, min = 1): number {
	const parsed = Number.parseInt(raw.trim(), 10);
	if (!Number.isFinite(parsed)) return fallback;
	return Math.min(3_650, Math.max(min, parsed));
}

function parseRootsText(text: string): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const token of text.split(/[\n,]+/)) {
		const trimmed = token.trim();
		if (trimmed && !seen.has(trimmed)) {
			seen.add(trimmed);
			out.push(trimmed);
		}
	}
	return out;
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((v, i) => v === b[i]);
}

export function UploadCleanupSettings(_props: PreferenceSectionProps) {
	const host = useHost();
	const { t } = useMessages(messages);
	const { run: runLoad } = useAction();
	const { run: runSave } = useAction();
	const { overlap: runPreview } = useAction();
	const { run: runCleanup } = useAction();
	const mountedRef = useRef(true);
	const didInitRef = useRef(false);

	const daysInputId = useId();
	const customExtInputId = useId();
	const scratchDaysInputId = useId();
	const worktreeDaysInputId = useId();
	const worktreeRootsInputId = useId();
	const worktreeHookInputId = useId();

	const [status, setStatus] = useState<CleanupStatus | null>(null);
	const [livePreview, setLivePreview] = useState<CleanupPreview | null>(null);
	const [daysDraft, setDaysDraft] = useState("14");
	const [customExtDraft, setCustomExtDraft] = useState("");
	const [scratchDaysDraft, setScratchDaysDraft] = useState("14");
	const [worktreeDaysDraft, setWorktreeDaysDraft] = useState("7");
	const [worktreeRootsDraft, setWorktreeRootsDraft] = useState("~/worktrees");
	const [worktreeHookDraft, setWorktreeHookDraft] = useState("");
	const [loading, setLoading] = useState(true);
	const [refreshing, setRefreshing] = useState(false);
	const [saving, setSaving] = useState(false);
	const [savedNotice, setSavedNotice] = useState(false);
	const [running, setRunning] = useState(false);
	const [confirmingAll, setConfirmingAll] = useState(false);
	const [recentRun, setRecentRun] = useState<CleanupRunSummary | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);

	const applyStatus = useCallback((next: CleanupStatus) => {
		setStatus(next);
		setLivePreview(next.preview);
		setDaysDraft(String(next.config.maxAgeDays));
		setCustomExtDraft(next.config.customExtensions.join(", "));
		setScratchDaysDraft(String(next.config.scratchMaxAgeDays ?? 14));
		setWorktreeDaysDraft(String(next.config.worktreeMaxAgeDays ?? 7));
		setWorktreeRootsDraft((next.config.worktreeRoots ?? ["~/worktrees"]).join(", "));
		setWorktreeHookDraft(next.config.worktreePreRemoveCommand ?? "");
	}, []);

	const fetchStatus = useCallback(
		async (isRefresh: boolean) => {
			if (isRefresh) setRefreshing(true);
			else setLoading(true);
			setError(null);
			try {
				const result = await runLoad((ctx) =>
					host.root(async (root) => {
						const service = await root.get(UploadCleanupService, {});
						return await service.status({}, root);
					}, ctx),
				);
				if (!mountedRef.current || result === undefined) return;
				if (result.kind === "done") {
					applyStatus(result.value);
				} else if (result.kind === "failed") {
					setError(typeof result.error === "string" ? result.error : t("loadFailed"));
				}
			} catch (err) {
				if (!mountedRef.current) return;
				setError(err instanceof Error ? err.message : t("loadFailed"));
			} finally {
				if (mountedRef.current) {
					setLoading(false);
					setRefreshing(false);
				}
			}
		},
		[applyStatus, host, runLoad, t],
	);

	useEffect(() => {
		if (didInitRef.current) return;
		didInitRef.current = true;
		void fetchStatus(false);
	}, [fetchStatus]);

	const commitConfig = useCallback(
		async (nextConfig: CleanupConfig) => {
			setSaving(true);
			setError(null);
			setSavedNotice(false);
			try {
				const result = await runSave((ctx) =>
					host.root(async (root) => {
						const service = await root.get(UploadCleanupService, {});
						return await service.updateConfig(nextConfig, root);
					}, ctx),
				);
				if (!mountedRef.current || result === undefined) return;
				if (result.kind === "done") {
					applyStatus(result.value);
					setSavedNotice(true);
				} else if (result.kind === "failed") {
					setError(typeof result.error === "string" ? result.error : t("saveFailed"));
				}
			} catch (err) {
				if (!mountedRef.current) return;
				setError(err instanceof Error ? err.message : t("saveFailed"));
			} finally {
				if (mountedRef.current) {
					setSaving(false);
				}
			}
		},
		[applyStatus, host, runSave, t],
	);

	const parsedCustomDraft = useMemo(() => parseCustomExtensionsText(customExtDraft), [customExtDraft]);
	const parsedWorktreeRootsDraft = useMemo(() => parseRootsText(worktreeRootsDraft), [worktreeRootsDraft]);

	const draftConfig = useMemo<CleanupConfig | null>(() => {
		if (!status) return null;
		return {
			...status.config,
			maxAgeDays: clampDays(daysDraft, status.config.maxAgeDays, 1),
			customExtensions: parsedCustomDraft,
			scratchMaxAgeDays: clampDays(scratchDaysDraft, status.config.scratchMaxAgeDays ?? 14, 0),
			worktreeMaxAgeDays: clampDays(worktreeDaysDraft, status.config.worktreeMaxAgeDays ?? 7, 0),
			worktreeRoots: parsedWorktreeRootsDraft,
			worktreePreRemoveCommand: worktreeHookDraft.trim(),
		};
	}, [
		status,
		daysDraft,
		parsedCustomDraft,
		scratchDaysDraft,
		worktreeDaysDraft,
		parsedWorktreeRootsDraft,
		worktreeHookDraft,
	]);

	const hasUnsavedTextEdits = useMemo(() => {
		if (!status || !draftConfig) return false;
		return (
			draftConfig.maxAgeDays !== status.config.maxAgeDays ||
			!arraysEqual(draftConfig.customExtensions, status.config.customExtensions) ||
			draftConfig.scratchMaxAgeDays !== (status.config.scratchMaxAgeDays ?? 14) ||
			draftConfig.worktreeMaxAgeDays !== (status.config.worktreeMaxAgeDays ?? 7) ||
			!arraysEqual(draftConfig.worktreeRoots ?? [], status.config.worktreeRoots ?? []) ||
			(draftConfig.worktreePreRemoveCommand ?? "") !== (status.config.worktreePreRemoveCommand ?? "")
		);
	}, [status, draftConfig]);

	// Refresh dry-run preview when text inputs are edited so the user sees the impact before saving.
	useEffect(() => {
		if (!hasUnsavedTextEdits || !draftConfig) return;
		const timer = setTimeout(() => {
			void (async () => {
				try {
					const result = await runPreview((ctx) =>
						host.root(async (root) => {
							const service = await root.get(UploadCleanupService, {});
							return await service.preview(draftConfig, root);
						}, ctx),
					);
					if (mountedRef.current && result?.kind === "done") {
						setLivePreview(result.value);
					}
				} catch {
					// Ignore transient preview errors while typing.
				}
			})();
		}, 250);
		return () => clearTimeout(timer);
	}, [draftConfig, hasUnsavedTextEdits, host, runPreview]);

	// Clear "Saved" indicator gently after a couple seconds.
	useEffect(() => {
		if (!savedNotice) return;
		const timer = setTimeout(() => setSavedNotice(false), 2000);
		return () => clearTimeout(timer);
	}, [savedNotice]);

	const handleToggleEnabled = () => {
		if (!draftConfig) return;
		void commitConfig({ ...draftConfig, enabled: !draftConfig.enabled });
	};

	const handleSelectInterval = (hours: number) => {
		if (!draftConfig) return;
		void commitConfig({ ...draftConfig, intervalHours: hours });
	};

	const handleTogglePreset = (preset: FileTypePreset) => {
		if (!draftConfig) return;
		let nextTypes: FileTypePreset[];
		if (preset === "all") {
			nextTypes = draftConfig.fileTypes.includes("all") ? ["videos", "images"] : ["all"];
		} else if (draftConfig.fileTypes.includes("all")) {
			nextTypes = [preset];
		} else if (draftConfig.fileTypes.includes(preset)) {
			nextTypes = draftConfig.fileTypes.filter((p) => p !== preset);
		} else {
			nextTypes = [...draftConfig.fileTypes, preset];
		}
		void commitConfig({ ...draftConfig, fileTypes: nextTypes });
	};

	const handleSaveTextEdits = () => {
		if (!draftConfig) return;
		void commitConfig(draftConfig);
	};

	const handleRunNow = async (all: boolean) => {
		if (!status) return;
		// Save pending text edits first so "Clean up matching" always runs the rules shown on screen.
		if (!all && hasUnsavedTextEdits && draftConfig) {
			await commitConfig(draftConfig);
		}
		setConfirmingAll(false);
		setRunning(true);
		setError(null);
		setRecentRun(null);
		try {
			const result = await runCleanup((ctx) =>
				host.root(async (root) => {
					const service = await root.get(UploadCleanupService, {});
					return await service.runNow({ all }, root);
				}, ctx),
			);
			if (!mountedRef.current || result === undefined) return;
			if (result.kind === "done") {
				applyStatus(result.value.status);
				setRecentRun(result.value.summary);
			} else if (result.kind === "failed") {
				setError(typeof result.error === "string" ? result.error : t("runFailed"));
			}
		} catch (err) {
			if (!mountedRef.current) return;
			setError(err instanceof Error ? err.message : t("runFailed"));
		} finally {
			if (mountedRef.current) {
				setRunning(false);
			}
		}
	};

	if (loading && !status) {
		return (
			<div className="anw-uc">
				<div className="anw-uc__loading">{t("loading")}</div>
			</div>
		);
	}

	if (error && !status) {
		return (
			<div className="anw-uc">
				<div className="anw-uc__error-card">
					<p className="anw-uc__error-text">{error}</p>
					<button className="anw-uc__btn" onClick={() => void fetchStatus(false)} type="button">
						{t("retry")}
					</button>
				</div>
			</div>
		);
	}

	if (!status || !draftConfig) return null;

	const { stats, config, lastRun, nextRunAt } = status;
	const preview = livePreview ?? status.preview;
	const totalBytes = stats.totalBytes;
	const videosPct = totalBytes > 0 ? (stats.videos.bytes / totalBytes) * 100 : 0;
	const imagesPct = totalBytes > 0 ? (stats.images.bytes / totalBytes) * 100 : 0;
	const otherPct = totalBytes > 0 ? Math.max(0, 100 - videosPct - imagesPct) : 0;

	return (
		<div className="anw-uc">
			{error && (
				<div className="anw-uc__banner anw-uc__banner--error" role="alert">
					{error}
				</div>
			)}

			{/* Storage Overview */}
			<section className="anw-uc__card">
				<div className="anw-uc__card-head">
					<div className="anw-uc__card-title-wrap">
						<h3 className="anw-uc__card-title">{t("storageHeading")}</h3>
						<span className="anw-uc__path" title={status.uploadsDir}>
							{status.uploadsDir}
						</span>
					</div>
					<button
						aria-label={t("refresh")}
						className="anw-uc__icon-btn"
						disabled={refreshing}
						onClick={() => void fetchStatus(true)}
						title={t("refresh")}
						type="button"
					>
						<span className={refreshing ? "anw-uc__spin" : undefined}>
							<RefreshIcon />
						</span>
					</button>
				</div>

				<div className="anw-uc__hero-row">
					<span className="anw-uc__hero-size">{formatBytes(stats.totalBytes)}</span>
					<span className="anw-uc__hero-count">{formatFileCount(stats.totalCount)}</span>
				</div>

				{stats.totalCount > 0 ? (
					<>
						<div aria-hidden="true" className="anw-uc__bar">
							{videosPct > 0 && (
								<div className="anw-uc__bar-seg anw-uc__bar-seg--videos" style={{ width: `${videosPct}%` }} />
							)}
							{imagesPct > 0 && (
								<div className="anw-uc__bar-seg anw-uc__bar-seg--images" style={{ width: `${imagesPct}%` }} />
							)}
							{otherPct > 0 && (
								<div className="anw-uc__bar-seg anw-uc__bar-seg--other" style={{ width: `${otherPct}%` }} />
							)}
						</div>

						<div className="anw-uc__breakdown">
							<div className="anw-uc__stat-pill">
								<span className="anw-uc__stat-label">
									<span className="anw-uc__dot anw-uc__dot--videos" />
									{t("videosLabel")}
								</span>
								<span className="anw-uc__stat-value">{formatBytes(stats.videos.bytes)}</span>
								<span className="anw-uc__stat-sub">{formatFileCount(stats.videos.count)}</span>
							</div>
							<div className="anw-uc__stat-pill">
								<span className="anw-uc__stat-label">
									<span className="anw-uc__dot anw-uc__dot--images" />
									{t("imagesLabel")}
								</span>
								<span className="anw-uc__stat-value">{formatBytes(stats.images.bytes)}</span>
								<span className="anw-uc__stat-sub">{formatFileCount(stats.images.count)}</span>
							</div>
							<div className="anw-uc__stat-pill">
								<span className="anw-uc__stat-label">
									<span className="anw-uc__dot anw-uc__dot--other" />
									{t("otherLabel")}
								</span>
								<span className="anw-uc__stat-value">{formatBytes(stats.other.bytes)}</span>
								<span className="anw-uc__stat-sub">{formatFileCount(stats.other.count)}</span>
							</div>
						</div>
					</>
				) : (
					<p className="anw-uc__empty">{t("emptyStorage")}</p>
				)}
			</section>

			{/* Schedule & Rules */}
			<section className="anw-uc__card">
				<div className="anw-uc__card-head">
					<h3 className="anw-uc__card-title">{t("scheduleHeading")}</h3>
					{saving ? (
						<span className="anw-uc__save-state">{t("saving")}</span>
					) : savedNotice ? (
						<span className="anw-uc__save-state anw-uc__save-state--ok">{t("saved")}</span>
					) : null}
				</div>

				{/* Enable toggle */}
				<div className="anw-uc__row">
					<div className="anw-uc__row-text">
						<span className="anw-uc__label">{t("enableLabel")}</span>
						<span className="anw-uc__hint">{t("enableDescription")}</span>
					</div>
					<button
						aria-checked={config.enabled}
						aria-label={t("enableLabel")}
						className="anw-uc__switch"
						data-checked={config.enabled ? "true" : "false"}
						disabled={saving}
						onClick={handleToggleEnabled}
						role="switch"
						type="button"
					>
						<span className="anw-uc__switch-thumb" />
					</button>
				</div>

				{/* Interval selector */}
				<div className="anw-uc__row">
					<span className="anw-uc__label">{t("intervalLabel")}</span>
					<fieldset aria-label={t("intervalLabel")} className="anw-uc__segmented">
						{INTERVAL_OPTIONS.map((opt) => {
							const active = config.intervalHours === opt.hours;
							return (
								<button
									aria-pressed={active}
									className="anw-uc__seg-btn"
									data-active={active ? "true" : "false"}
									disabled={saving}
									key={opt.hours}
									onClick={() => handleSelectInterval(opt.hours)}
									type="button"
								>
									{t(opt.labelKey)}
								</button>
							);
						})}
					</fieldset>
				</div>

				{/* Max age days */}
				<div className="anw-uc__row">
					<label className="anw-uc__label" htmlFor={daysInputId}>
						{t("maxAgeLabel")}
					</label>
					<div className="anw-uc__number-wrap">
						<input
							className="anw-uc__number-input"
							id={daysInputId}
							max={3650}
							min={1}
							onBlur={() => {
								if (hasUnsavedTextEdits) handleSaveTextEdits();
							}}
							onChange={(e) => setDaysDraft(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter" && hasUnsavedTextEdits) {
									handleSaveTextEdits();
								}
							}}
							type="number"
							value={daysDraft}
						/>
						<span className="anw-uc__unit">{t("daysUnit")}</span>
					</div>
				</div>

				{/* File type presets */}
				<div className="anw-uc__field">
					<div className="anw-uc__field-head">
						<span className="anw-uc__label">{t("fileTypesLabel")}</span>
						<span className="anw-uc__hint">{t("fileTypesHint")}</span>
					</div>
					<div className="anw-uc__preset-grid">
						{PRESET_OPTIONS.map((preset) => {
							const active = config.fileTypes.includes(preset.id);
							const label =
								preset.id === "videos"
									? t("videosLabel")
									: preset.id === "images"
										? t("imagesLabel")
										: t("allFilesLabel");
							return (
								<button
									aria-pressed={active}
									className="anw-uc__preset-chip"
									data-active={active ? "true" : "false"}
									disabled={saving}
									key={preset.id}
									onClick={() => handleTogglePreset(preset.id)}
									type="button"
								>
									<span className="anw-uc__preset-name">{label}</span>
									<span className="anw-uc__preset-hint">{preset.hint}</span>
								</button>
							);
						})}
					</div>
				</div>

				{/* Custom extensions */}
				<div className="anw-uc__field">
					<label className="anw-uc__label" htmlFor={customExtInputId}>
						{t("customExtensionsLabel")}
					</label>
					<div className="anw-uc__custom-row">
						<input
							className="anw-uc__text-input"
							id={customExtInputId}
							onBlur={() => {
								if (hasUnsavedTextEdits) handleSaveTextEdits();
							}}
							onChange={(e) => setCustomExtDraft(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter" && hasUnsavedTextEdits) {
									handleSaveTextEdits();
								}
							}}
							placeholder={t("customExtensionsPlaceholder")}
							type="text"
							value={customExtDraft}
						/>
						{hasUnsavedTextEdits && (
							<button
								className="anw-uc__btn anw-uc__btn--subtle"
								disabled={saving}
								onClick={handleSaveTextEdits}
								type="button"
							>
								{t("saveChanges")}
							</button>
						)}
					</div>
					<span className="anw-uc__hint">{t("customExtensionsHint")}</span>
					{parsedCustomDraft.length > 0 && (
						<div className="anw-uc__ext-tags">
							{parsedCustomDraft.map((ext) => (
								<span className="anw-uc__ext-tag" key={ext}>
									{ext}
								</span>
							))}
						</div>
					)}
				</div>
			</section>

			{/* Scratch folders cleanup */}
			<section className="anw-uc__card">
				<div className="anw-uc__card-head">
					<h3 className="anw-uc__card-title">Scratch folders</h3>
					{status.scratchStats ? (
						<span className="anw-uc__hint">
							{status.scratchStats.totalCount} folders ({formatBytes(status.scratchStats.totalBytes)}) ·{" "}
							{status.scratchStats.emptyCount} empty
						</span>
					) : null}
				</div>

				<div className="anw-uc__row">
					<div className="anw-uc__row-text">
						<span className="anw-uc__label">Clean up old scratch folders</span>
						<span className="anw-uc__hint">
							Remove aged session scratch folders under {status.scratchDir ?? "Pi's scratch folder"}.
						</span>
					</div>
					<button
						aria-checked={config.scratchEnabled === true}
						aria-label="Clean up old scratch folders"
						className="anw-uc__switch"
						data-checked={config.scratchEnabled === true ? "true" : "false"}
						disabled={saving}
						onClick={() =>
							void commitConfig({ ...draftConfig, scratchEnabled: !(config.scratchEnabled === true) })
						}
						role="switch"
						type="button"
					>
						<span className="anw-uc__switch-thumb" />
					</button>
				</div>

				<div className="anw-uc__row">
					<div className="anw-uc__row-text">
						<span className="anw-uc__label">Only remove empty scratch folders</span>
						<span className="anw-uc__hint">Skip any scratch folder that still contains files.</span>
					</div>
					<button
						aria-checked={config.scratchEmptyOnly !== false}
						aria-label="Only remove empty scratch folders"
						className="anw-uc__switch"
						data-checked={config.scratchEmptyOnly !== false ? "true" : "false"}
						disabled={saving}
						onClick={() =>
							void commitConfig({ ...draftConfig, scratchEmptyOnly: !(config.scratchEmptyOnly !== false) })
						}
						role="switch"
						type="button"
					>
						<span className="anw-uc__switch-thumb" />
					</button>
				</div>

				<div className="anw-uc__row">
					<label className="anw-uc__label" htmlFor={scratchDaysInputId}>
						Remove scratch folders older than
					</label>
					<div className="anw-uc__number-wrap">
						<input
							className="anw-uc__number-input"
							id={scratchDaysInputId}
							max={3650}
							min={0}
							onBlur={() => {
								if (hasUnsavedTextEdits) handleSaveTextEdits();
							}}
							onChange={(e) => setScratchDaysDraft(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter" && hasUnsavedTextEdits) handleSaveTextEdits();
							}}
							type="number"
							value={scratchDaysDraft}
						/>
						<span className="anw-uc__unit">{t("daysUnit")}</span>
					</div>
				</div>
			</section>

			{/* Git worktrees cleanup */}
			<section className="anw-uc__card">
				<div className="anw-uc__card-head">
					<h3 className="anw-uc__card-title">Git worktrees</h3>
					{status.worktreeStats ? (
						<span className="anw-uc__hint">
							{status.worktreeStats.totalCount} total ({formatBytes(status.worktreeStats.totalBytes)}) ·{" "}
							{status.worktreeStats.matchCount} clean &amp; merged
						</span>
					) : null}
				</div>

				<div className="anw-uc__row">
					<div className="anw-uc__row-text">
						<span className="anw-uc__label">Clean up merged git worktrees</span>
						<span className="anw-uc__hint">
							Removes clean linked worktrees whose changes are merged or squash-merged into the default branch.
							Dirty and unmerged worktrees are never removed.
						</span>
					</div>
					<button
						aria-checked={config.worktreesEnabled === true}
						aria-label="Clean up merged git worktrees"
						className="anw-uc__switch"
						data-checked={config.worktreesEnabled === true ? "true" : "false"}
						disabled={saving}
						onClick={() =>
							void commitConfig({ ...draftConfig, worktreesEnabled: !(config.worktreesEnabled === true) })
						}
						role="switch"
						type="button"
					>
						<span className="anw-uc__switch-thumb" />
					</button>
				</div>

				<div className="anw-uc__row">
					<div className="anw-uc__row-text">
						<span className="anw-uc__label">Check GitHub PRs for squash merges</span>
						<span className="anw-uc__hint">
							Uses gh CLI as a fallback when conflict resolutions change the squash patch hash.
						</span>
					</div>
					<button
						aria-checked={config.worktreeCheckGitHubPr !== false}
						aria-label="Check GitHub PRs for squash merges"
						className="anw-uc__switch"
						data-checked={config.worktreeCheckGitHubPr !== false ? "true" : "false"}
						disabled={saving}
						onClick={() =>
							void commitConfig({
								...draftConfig,
								worktreeCheckGitHubPr: !(config.worktreeCheckGitHubPr !== false),
							})
						}
						role="switch"
						type="button"
					>
						<span className="anw-uc__switch-thumb" />
					</button>
				</div>

				<div className="anw-uc__row">
					<label className="anw-uc__label" htmlFor={worktreeDaysInputId}>
						Remove merged worktrees older than
					</label>
					<div className="anw-uc__number-wrap">
						<input
							className="anw-uc__number-input"
							id={worktreeDaysInputId}
							max={3650}
							min={0}
							onBlur={() => {
								if (hasUnsavedTextEdits) handleSaveTextEdits();
							}}
							onChange={(e) => setWorktreeDaysDraft(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter" && hasUnsavedTextEdits) handleSaveTextEdits();
							}}
							type="number"
							value={worktreeDaysDraft}
						/>
						<span className="anw-uc__unit">{t("daysUnit")}</span>
					</div>
				</div>

				<div className="anw-uc__field">
					<label className="anw-uc__label" htmlFor={worktreeRootsInputId}>
						Worktree directories to scan
					</label>
					<input
						className="anw-uc__text-input"
						id={worktreeRootsInputId}
						onBlur={() => {
							if (hasUnsavedTextEdits) handleSaveTextEdits();
						}}
						onChange={(e) => setWorktreeRootsDraft(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter" && hasUnsavedTextEdits) handleSaveTextEdits();
						}}
						placeholder="~/worktrees"
						type="text"
						value={worktreeRootsDraft}
					/>
					<span className="anw-uc__hint">Comma-separated directories containing linked git worktrees.</span>
				</div>

				<div className="anw-uc__field">
					<label className="anw-uc__label" htmlFor={worktreeHookInputId}>
						Pre-remove hook command (optional)
					</label>
					<input
						className="anw-uc__text-input"
						id={worktreeHookInputId}
						onBlur={() => {
							if (hasUnsavedTextEdits) handleSaveTextEdits();
						}}
						onChange={(e) => setWorktreeHookDraft(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter" && hasUnsavedTextEdits) handleSaveTextEdits();
						}}
						placeholder='e.g. wt rm "$WORKTREE_PATH"'
						type="text"
						value={worktreeHookDraft}
					/>
					<span className="anw-uc__hint">
						Optional shell command run before git worktree remove. Env vars: WORKTREE_PATH, REPO_ROOT, BRANCH,
						REASON.
					</span>
				</div>
			</section>

			{/* Preview & Manual Run */}
			<section className="anw-uc__card">
				<h3 className="anw-uc__card-title">{t("previewHeading")}</h3>

				<div className="anw-uc__preview-box">
					<div className="anw-uc__preview-copy">
						{preview.matchCount > 0 ||
						(preview.scratchMatchCount ?? 0) > 0 ||
						(preview.worktreeMatchCount ?? 0) > 0 ? (
							<>
								<span className="anw-uc__preview-strong">
									{[
										preview.matchCount > 0
											? `${formatFileCount(preview.matchCount)} (${formatBytes(preview.matchBytes)})`
											: null,
										(preview.scratchMatchCount ?? 0) > 0
											? `${preview.scratchMatchCount} scratch (${formatBytes(preview.scratchMatchBytes ?? 0)})`
											: null,
										(preview.worktreeMatchCount ?? 0) > 0
											? `${preview.worktreeMatchCount} worktrees (${formatBytes(preview.worktreeMatchBytes ?? 0)})`
											: null,
									]
										.filter(Boolean)
										.join(" · ")}
								</span>
								<span className="anw-uc__hint">
									match your current rules and will be removed on the next cleanup.
								</span>
							</>
						) : stats.totalCount > 0 ? (
							<span className="anw-uc__hint">
								0 of {formatBytes(stats.totalBytes)} match your current rules (files must be older than{" "}
								{draftConfig.maxAgeDays} {draftConfig.maxAgeDays === 1 ? "day" : "days"}).
							</span>
						) : (
							<span className="anw-uc__hint">{t("noMatches")}</span>
						)}
					</div>

					<div className="anw-uc__action-row">
						<button
							className="anw-uc__btn anw-uc__btn--primary"
							disabled={running || saving}
							onClick={() => void handleRunNow(false)}
							type="button"
						>
							<DeleteIcon />
							<span>{running ? t("cleaning") : t("cleanNow")}</span>
						</button>
						{stats.totalCount > 0 && !confirmingAll && (
							<button
								className="anw-uc__btn anw-uc__btn--danger-subtle"
								disabled={running || saving}
								onClick={() => setConfirmingAll(true)}
								type="button"
							>
								{t("cleanAll")}
							</button>
						)}
					</div>
				</div>

				{confirmingAll && (
					<div className="anw-uc__confirm-box" role="alert">
						<span className="anw-uc__confirm-text">
							Delete all {formatFileCount(stats.totalCount)} ({formatBytes(stats.totalBytes)}) right now,
							ignoring age and file type rules?
						</span>
						<div className="anw-uc__action-row">
							<button
								className="anw-uc__btn anw-uc__btn--danger"
								disabled={running}
								onClick={() => void handleRunNow(true)}
								type="button"
							>
								{running ? t("cleaning") : t("confirmDeleteAll")}
							</button>
							<button
								className="anw-uc__btn anw-uc__btn--subtle"
								disabled={running}
								onClick={() => setConfirmingAll(false)}
								type="button"
							>
								{t("cancel")}
							</button>
						</div>
					</div>
				)}

				{recentRun && (
					<output className="anw-uc__banner anw-uc__banner--ok">
						{recentRun.error
							? recentRun.error
							: recentRun.removedCount > 0 ||
									(recentRun.scratchRemovedCount ?? 0) > 0 ||
									(recentRun.worktreesRemovedCount ?? 0) > 0
								? `Removed ${[
										recentRun.removedCount > 0
											? `${formatFileCount(recentRun.removedCount)} (${formatBytes(recentRun.bytesFreed)})`
											: null,
										(recentRun.scratchRemovedCount ?? 0) > 0
											? `${recentRun.scratchRemovedCount} scratch (${formatBytes(recentRun.scratchBytesFreed ?? 0)})`
											: null,
										(recentRun.worktreesRemovedCount ?? 0) > 0
											? `${recentRun.worktreesRemovedCount} worktrees (${formatBytes(recentRun.worktreesBytesFreed ?? 0)})`
											: null,
									]
										.filter(Boolean)
										.join(", ")}.`
								: "Cleanup completed. Nothing matched."}
					</output>
				)}

				<div className="anw-uc__meta-grid">
					<div className="anw-uc__meta-item">
						<span className="anw-uc__meta-label">{t("lastRunLabel")}</span>
						{lastRun ? (
							<span className="anw-uc__meta-value">
								{formatTimestamp(lastRun.timestamp)} ·{" "}
								{lastRun.trigger === "manual" ? t("triggerManual") : t("triggerScheduled")} ·{" "}
								{lastRun.error
									? lastRun.error
									: `${formatFileCount(lastRun.removedCount)} (${formatBytes(lastRun.bytesFreed)})`}
							</span>
						) : (
							<span className="anw-uc__meta-value anw-uc__meta-value--muted">{t("neverRun")}</span>
						)}
					</div>

					<div className="anw-uc__meta-item">
						<span className="anw-uc__meta-label">{t("nextRunLabel")}</span>
						<span className="anw-uc__meta-value">
							{config.enabled && nextRunAt ? formatTimestamp(nextRunAt) : t("scheduledPaused")}
						</span>
					</div>
				</div>
			</section>
		</div>
	);
}
