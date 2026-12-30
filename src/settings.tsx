import { useAction, useHost, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { PreferenceSectionProps } from "@earendil-works/pi-roam/v1/web/preferences";
import { type KeyboardEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
	type CleanupConfig,
	type CleanupPreview,
	type CleanupRunSummary,
	type CleanupStatus,
	type FileTypePreset,
	UploadCleanupService,
} from "../contract.ts";
import { messages } from "../messages.ts";
import {
	clampDaysInput,
	DEFAULT_CONFIG,
	DEFAULT_SCRATCH_MAX_AGE_DAYS,
	DEFAULT_WORKTREE_MAX_AGE_DAYS,
	DEFAULT_WORKTREE_ROOTS,
	IMAGE_EXTENSIONS,
	normalizeExtensionList,
	normalizeWorktreeRoots,
	VIDEO_EXTENSIONS,
} from "./config.ts";
import {
	PreviewAndRunCard,
	ScratchCleanupCard,
	StorageOverviewCard,
	ToggleRow,
	WorktreesCleanupCard,
} from "./settings-sections.tsx";
import "./upload-cleanup.css";

const INTERVAL_OPTIONS = [
	{ hours: 6, labelKey: "interval6h" as const },
	{ hours: 24, labelKey: "interval24h" as const },
	{ hours: 168, labelKey: "interval168h" as const },
] as const;

const PRESET_OPTIONS: readonly { readonly id: FileTypePreset; readonly hint: string }[] = [
	{ id: "videos", hint: [...VIDEO_EXTENSIONS].join(", ") },
	{ id: "images", hint: [...IMAGE_EXTENSIONS].join(", ") },
	{ id: "all", hint: "Every file type" },
];

type DraftInputs = {
	readonly days: string;
	readonly customExt: string;
	readonly scratchDays: string;
	readonly worktreeDays: string;
	readonly worktreeRoots: string;
	readonly worktreeHook: string;
};

const INITIAL_DRAFTS: DraftInputs = {
	days: String(DEFAULT_CONFIG.maxAgeDays),
	customExt: "",
	scratchDays: String(DEFAULT_SCRATCH_MAX_AGE_DAYS),
	worktreeDays: String(DEFAULT_WORKTREE_MAX_AGE_DAYS),
	worktreeRoots: DEFAULT_WORKTREE_ROOTS.join(", "),
	worktreeHook: "",
};

function draftsFromConfig(config: CleanupConfig): DraftInputs {
	return {
		days: String(config.maxAgeDays),
		customExt: config.customExtensions.join(", "),
		scratchDays: String(config.scratchMaxAgeDays ?? DEFAULT_SCRATCH_MAX_AGE_DAYS),
		worktreeDays: String(config.worktreeMaxAgeDays ?? DEFAULT_WORKTREE_MAX_AGE_DAYS),
		worktreeRoots: (config.worktreeRoots ?? DEFAULT_WORKTREE_ROOTS).join(", "),
		worktreeHook: config.worktreePreRemoveCommand ?? "",
	};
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
	const [drafts, setDrafts] = useState<DraftInputs>(INITIAL_DRAFTS);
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
		setDrafts(draftsFromConfig(next.config));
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

	const parsedCustomDraft = useMemo(() => normalizeExtensionList([drafts.customExt]), [drafts.customExt]);
	const parsedWorktreeRootsDraft = useMemo(
		() => normalizeWorktreeRoots([drafts.worktreeRoots]),
		[drafts.worktreeRoots],
	);

	const draftConfig = useMemo<CleanupConfig | null>(() => {
		if (!status) return null;
		return {
			...status.config,
			maxAgeDays: clampDaysInput(drafts.days, status.config.maxAgeDays, 1),
			customExtensions: parsedCustomDraft,
			scratchMaxAgeDays: clampDaysInput(
				drafts.scratchDays,
				status.config.scratchMaxAgeDays ?? DEFAULT_SCRATCH_MAX_AGE_DAYS,
				0,
			),
			worktreeMaxAgeDays: clampDaysInput(
				drafts.worktreeDays,
				status.config.worktreeMaxAgeDays ?? DEFAULT_WORKTREE_MAX_AGE_DAYS,
				0,
			),
			worktreeRoots: parsedWorktreeRootsDraft,
			worktreePreRemoveCommand: drafts.worktreeHook.trim(),
		};
	}, [status, drafts, parsedCustomDraft, parsedWorktreeRootsDraft]);

	const hasUnsavedTextEdits = useMemo(() => {
		if (!status || !draftConfig) return false;
		return (
			draftConfig.maxAgeDays !== status.config.maxAgeDays ||
			!arraysEqual(draftConfig.customExtensions, status.config.customExtensions) ||
			draftConfig.scratchMaxAgeDays !== (status.config.scratchMaxAgeDays ?? DEFAULT_SCRATCH_MAX_AGE_DAYS) ||
			draftConfig.worktreeMaxAgeDays !== (status.config.worktreeMaxAgeDays ?? DEFAULT_WORKTREE_MAX_AGE_DAYS) ||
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

	const commitPatch = (patch: Partial<CleanupConfig>) => {
		if (!draftConfig) return;
		void commitConfig({ ...draftConfig, ...patch });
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
		if (!draftConfig || !hasUnsavedTextEdits) return;
		void commitConfig(draftConfig);
	};

	const handleTextKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
		if (e.key === "Enter" && hasUnsavedTextEdits) {
			handleSaveTextEdits();
		}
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

	return (
		<div className="anw-uc">
			{error && (
				<div className="anw-uc__banner anw-uc__banner--error" role="alert">
					{error}
				</div>
			)}

			<StorageOverviewCard
				onRefresh={() => void fetchStatus(true)}
				refreshing={refreshing}
				stats={stats}
				uploadsDir={status.uploadsDir}
			/>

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

				<ToggleRow
					checked={config.enabled}
					disabled={saving}
					hint={t("enableDescription")}
					label={t("enableLabel")}
					onToggle={() => commitPatch({ enabled: !config.enabled })}
				/>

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
									onClick={() => commitPatch({ intervalHours: opt.hours })}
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
							onBlur={handleSaveTextEdits}
							onChange={(e) => setDrafts((prev) => ({ ...prev, days: e.target.value }))}
							onKeyDown={handleTextKeyDown}
							type="number"
							value={drafts.days}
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
							onBlur={handleSaveTextEdits}
							onChange={(e) => setDrafts((prev) => ({ ...prev, customExt: e.target.value }))}
							onKeyDown={handleTextKeyDown}
							placeholder={t("customExtensionsPlaceholder")}
							type="text"
							value={drafts.customExt}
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

			<ScratchCleanupCard
				config={config}
				onCommitPatch={commitPatch}
				onScratchDaysChange={(value) => setDrafts((prev) => ({ ...prev, scratchDays: value }))}
				onTextCommit={handleSaveTextEdits}
				onTextKeyDown={handleTextKeyDown}
				saving={saving}
				scratchDaysDraft={drafts.scratchDays}
				scratchDaysInputId={scratchDaysInputId}
				status={status}
			/>

			<WorktreesCleanupCard
				config={config}
				onCommitPatch={commitPatch}
				onTextCommit={handleSaveTextEdits}
				onTextKeyDown={handleTextKeyDown}
				onWorktreeDaysChange={(value) => setDrafts((prev) => ({ ...prev, worktreeDays: value }))}
				onWorktreeHookChange={(value) => setDrafts((prev) => ({ ...prev, worktreeHook: value }))}
				onWorktreeRootsChange={(value) => setDrafts((prev) => ({ ...prev, worktreeRoots: value }))}
				saving={saving}
				status={status}
				worktreeDaysDraft={drafts.worktreeDays}
				worktreeDaysInputId={worktreeDaysInputId}
				worktreeHookDraft={drafts.worktreeHook}
				worktreeHookInputId={worktreeHookInputId}
				worktreeRootsDraft={drafts.worktreeRoots}
				worktreeRootsInputId={worktreeRootsInputId}
			/>

			<PreviewAndRunCard
				config={config}
				confirmingAll={confirmingAll}
				draftMaxAgeDays={draftConfig.maxAgeDays}
				lastRun={lastRun}
				nextRunAt={nextRunAt}
				onRunNow={(all) => void handleRunNow(all)}
				onSetConfirmingAll={setConfirmingAll}
				preview={preview}
				recentRun={recentRun}
				running={running}
				saving={saving}
				stats={stats}
			/>
		</div>
	);
}
