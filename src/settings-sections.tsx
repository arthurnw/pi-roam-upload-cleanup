import { DeleteIcon, RefreshIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { KeyboardEvent } from "react";
import type { CleanupConfig, CleanupPreview, CleanupRunSummary, CleanupStatus, UploadsDiskStats } from "../contract.ts";
import { messages } from "../messages.ts";

export function formatBytes(bytes: number): string {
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

export function formatFileCount(count: number): string {
	return count === 1 ? "1 file" : `${count.toLocaleString()} files`;
}

export function formatTimestamp(ms: number): string {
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

export function ToggleRow({
	label,
	hint,
	checked,
	disabled,
	onToggle,
}: {
	readonly label: string;
	readonly hint: string;
	readonly checked: boolean;
	readonly disabled: boolean;
	readonly onToggle: () => void;
}) {
	return (
		<div className="anw-uc__row">
			<div className="anw-uc__row-text">
				<span className="anw-uc__label">{label}</span>
				<span className="anw-uc__hint">{hint}</span>
			</div>
			<button
				aria-checked={checked}
				aria-label={label}
				className="anw-uc__switch"
				data-checked={checked ? "true" : "false"}
				disabled={disabled}
				onClick={onToggle}
				role="switch"
				type="button"
			>
				<span className="anw-uc__switch-thumb" />
			</button>
		</div>
	);
}

export function StorageOverviewCard({
	uploadsDir,
	stats,
	refreshing,
	onRefresh,
}: {
	readonly uploadsDir: string;
	readonly stats: UploadsDiskStats;
	readonly refreshing: boolean;
	readonly onRefresh: () => void;
}) {
	const { t } = useMessages(messages);
	const totalBytes = stats.totalBytes;
	const videosPct = totalBytes > 0 ? (stats.videos.bytes / totalBytes) * 100 : 0;
	const imagesPct = totalBytes > 0 ? (stats.images.bytes / totalBytes) * 100 : 0;
	const otherPct = totalBytes > 0 ? Math.max(0, 100 - videosPct - imagesPct) : 0;

	return (
		<section className="anw-uc__card">
			<div className="anw-uc__card-head">
				<div className="anw-uc__card-title-wrap">
					<h3 className="anw-uc__card-title">{t("storageHeading")}</h3>
					<span className="anw-uc__path" title={uploadsDir}>
						{uploadsDir}
					</span>
				</div>
				<button
					aria-label={t("refresh")}
					className="anw-uc__icon-btn"
					disabled={refreshing}
					onClick={onRefresh}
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
	);
}

export function ScratchCleanupCard({
	status,
	config,
	saving,
	scratchDaysInputId,
	scratchDaysDraft,
	onScratchDaysChange,
	onCommitPatch,
	onTextCommit,
	onTextKeyDown,
}: {
	readonly status: CleanupStatus;
	readonly config: CleanupConfig;
	readonly saving: boolean;
	readonly scratchDaysInputId: string;
	readonly scratchDaysDraft: string;
	readonly onScratchDaysChange: (value: string) => void;
	readonly onCommitPatch: (patch: Partial<CleanupConfig>) => void;
	readonly onTextCommit: () => void;
	readonly onTextKeyDown: (e: KeyboardEvent<HTMLInputElement>) => void;
}) {
	const { t } = useMessages(messages);
	return (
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

			<ToggleRow
				checked={config.scratchEnabled === true}
				disabled={saving}
				hint={`Remove aged session scratch folders under ${status.scratchDir ?? "Pi's scratch folder"}.`}
				label="Clean up old scratch folders"
				onToggle={() => onCommitPatch({ scratchEnabled: !(config.scratchEnabled === true) })}
			/>

			<ToggleRow
				checked={config.scratchEmptyOnly !== false}
				disabled={saving}
				hint="Skip any scratch folder that still contains files."
				label="Only remove empty scratch folders"
				onToggle={() => onCommitPatch({ scratchEmptyOnly: !(config.scratchEmptyOnly !== false) })}
			/>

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
						onBlur={onTextCommit}
						onChange={(e) => onScratchDaysChange(e.target.value)}
						onKeyDown={onTextKeyDown}
						type="number"
						value={scratchDaysDraft}
					/>
					<span className="anw-uc__unit">{t("daysUnit")}</span>
				</div>
			</div>
		</section>
	);
}

export function WorktreesCleanupCard({
	status,
	config,
	saving,
	worktreeDaysInputId,
	worktreeRootsInputId,
	worktreeHookInputId,
	worktreeDaysDraft,
	worktreeRootsDraft,
	worktreeHookDraft,
	onWorktreeDaysChange,
	onWorktreeRootsChange,
	onWorktreeHookChange,
	onCommitPatch,
	onTextCommit,
	onTextKeyDown,
}: {
	readonly status: CleanupStatus;
	readonly config: CleanupConfig;
	readonly saving: boolean;
	readonly worktreeDaysInputId: string;
	readonly worktreeRootsInputId: string;
	readonly worktreeHookInputId: string;
	readonly worktreeDaysDraft: string;
	readonly worktreeRootsDraft: string;
	readonly worktreeHookDraft: string;
	readonly onWorktreeDaysChange: (value: string) => void;
	readonly onWorktreeRootsChange: (value: string) => void;
	readonly onWorktreeHookChange: (value: string) => void;
	readonly onCommitPatch: (patch: Partial<CleanupConfig>) => void;
	readonly onTextCommit: () => void;
	readonly onTextKeyDown: (e: KeyboardEvent<HTMLInputElement>) => void;
}) {
	const { t } = useMessages(messages);
	return (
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

			<ToggleRow
				checked={config.worktreesEnabled === true}
				disabled={saving}
				hint="Removes clean linked worktrees whose changes are merged or squash-merged into the default branch. Dirty and unmerged worktrees are never removed."
				label="Clean up merged git worktrees"
				onToggle={() => onCommitPatch({ worktreesEnabled: !(config.worktreesEnabled === true) })}
			/>

			<ToggleRow
				checked={config.worktreeCheckGitHubPr !== false}
				disabled={saving}
				hint="Uses gh CLI as a fallback when conflict resolutions change the squash patch hash."
				label="Check GitHub PRs for squash merges"
				onToggle={() => onCommitPatch({ worktreeCheckGitHubPr: !(config.worktreeCheckGitHubPr !== false) })}
			/>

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
						onBlur={onTextCommit}
						onChange={(e) => onWorktreeDaysChange(e.target.value)}
						onKeyDown={onTextKeyDown}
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
					onBlur={onTextCommit}
					onChange={(e) => onWorktreeRootsChange(e.target.value)}
					onKeyDown={onTextKeyDown}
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
					onBlur={onTextCommit}
					onChange={(e) => onWorktreeHookChange(e.target.value)}
					onKeyDown={onTextKeyDown}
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
	);
}

export function PreviewAndRunCard({
	stats,
	config,
	draftMaxAgeDays,
	preview,
	lastRun,
	nextRunAt,
	recentRun,
	running,
	saving,
	confirmingAll,
	onSetConfirmingAll,
	onRunNow,
}: {
	readonly stats: UploadsDiskStats;
	readonly config: CleanupConfig;
	readonly draftMaxAgeDays: number;
	readonly preview: CleanupPreview;
	readonly lastRun: CleanupRunSummary | null;
	readonly nextRunAt: number | null;
	readonly recentRun: CleanupRunSummary | null;
	readonly running: boolean;
	readonly saving: boolean;
	readonly confirmingAll: boolean;
	readonly onSetConfirmingAll: (value: boolean) => void;
	readonly onRunNow: (all: boolean) => void;
}) {
	const { t } = useMessages(messages);
	const hasAnyPreviewMatches =
		preview.matchCount > 0 || (preview.scratchMatchCount ?? 0) > 0 || (preview.worktreeMatchCount ?? 0) > 0;

	return (
		<section className="anw-uc__card">
			<h3 className="anw-uc__card-title">{t("previewHeading")}</h3>

			<div className="anw-uc__preview-box">
				<div className="anw-uc__preview-copy">
					{hasAnyPreviewMatches ? (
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
							{draftMaxAgeDays} {draftMaxAgeDays === 1 ? "day" : "days"}).
						</span>
					) : (
						<span className="anw-uc__hint">{t("noMatches")}</span>
					)}
				</div>

				<div className="anw-uc__action-row">
					<button
						className="anw-uc__btn anw-uc__btn--primary"
						disabled={running || saving}
						onClick={() => onRunNow(false)}
						type="button"
					>
						<DeleteIcon />
						<span>{running ? t("cleaning") : t("cleanNow")}</span>
					</button>
					{stats.totalCount > 0 && !confirmingAll && (
						<button
							className="anw-uc__btn anw-uc__btn--danger-subtle"
							disabled={running || saving}
							onClick={() => onSetConfirmingAll(true)}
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
						Delete all {formatFileCount(stats.totalCount)} ({formatBytes(stats.totalBytes)}) right now, ignoring
						age and file type rules?
					</span>
					<div className="anw-uc__action-row">
						<button
							className="anw-uc__btn anw-uc__btn--danger"
							disabled={running}
							onClick={() => onRunNow(true)}
							type="button"
						>
							{running ? t("cleaning") : t("confirmDeleteAll")}
						</button>
						<button
							className="anw-uc__btn anw-uc__btn--subtle"
							disabled={running}
							onClick={() => onSetConfirmingAll(false)}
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
	);
}
