import {
	arr,
	bool,
	int,
	method,
	nullable,
	num,
	obj,
	oneOf,
	opt,
	Server,
	type Static,
	str,
} from "@earendil-works/pi-roam/v1";
import { uploadCleanupPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";

export const FileTypePresetSchema = oneOf("videos", "images", "all");
export type FileTypePreset = Static<typeof FileTypePresetSchema>;

export const CleanupTriggerSchema = oneOf("scheduled", "manual");
export type CleanupTrigger = Static<typeof CleanupTriggerSchema>;

export const CleanupConfigSchema = obj({
	enabled: bool(),
	intervalHours: int(),
	maxAgeDays: int(),
	fileTypes: arr(FileTypePresetSchema),
	customExtensions: arr(str()),
	scratchEnabled: opt(bool()),
	scratchMaxAgeDays: opt(int()),
	scratchEmptyOnly: opt(bool()),
	worktreesEnabled: opt(bool()),
	worktreeRoots: opt(arr(str())),
	worktreeMaxAgeDays: opt(int()),
	worktreeCheckGitHubPr: opt(bool()),
	worktreePreRemoveCommand: opt(str()),
});
export type CleanupConfig = Static<typeof CleanupConfigSchema>;

export const ScratchStatsSchema = obj({
	totalCount: int(),
	totalBytes: num(),
	emptyCount: int(),
	matchCount: int(),
	matchBytes: num(),
	skippedCount: int(),
});
export type ScratchStats = Static<typeof ScratchStatsSchema>;

export const WorktreeStatsSchema = obj({
	totalCount: int(),
	totalBytes: num(),
	matchCount: int(),
	matchBytes: num(),
	skippedDirty: int(),
	skippedUnmerged: int(),
	skippedRecent: int(),
});
export type WorktreeStats = Static<typeof WorktreeStatsSchema>;

export const CategoryStatsSchema = obj({
	count: int(),
	bytes: num(),
});
export type CategoryStats = Static<typeof CategoryStatsSchema>;

export const UploadsDiskStatsSchema = obj({
	totalCount: int(),
	totalBytes: num(),
	videos: CategoryStatsSchema,
	images: CategoryStatsSchema,
	other: CategoryStatsSchema,
});
export type UploadsDiskStats = Static<typeof UploadsDiskStatsSchema>;

export const CleanupPreviewSchema = obj({
	matchCount: int(),
	matchBytes: num(),
	skippedCount: int(),
	scratchMatchCount: opt(int()),
	scratchMatchBytes: opt(num()),
	worktreeMatchCount: opt(int()),
	worktreeMatchBytes: opt(num()),
});
export type CleanupPreview = Static<typeof CleanupPreviewSchema>;

export const CleanupRunSummarySchema = obj({
	timestamp: num(),
	trigger: CleanupTriggerSchema,
	removedCount: int(),
	bytesFreed: num(),
	emptyDirsRemoved: int(),
	skippedCount: int(),
	scratchRemovedCount: opt(int()),
	scratchBytesFreed: opt(num()),
	worktreesRemovedCount: opt(int()),
	worktreesBytesFreed: opt(num()),
	error: nullable(str()),
});
export type CleanupRunSummary = Static<typeof CleanupRunSummarySchema>;

export const CleanupStatusSchema = obj({
	uploadsDir: str(),
	scratchDir: opt(str()),
	stats: UploadsDiskStatsSchema,
	scratchStats: opt(ScratchStatsSchema),
	worktreeStats: opt(WorktreeStatsSchema),
	config: CleanupConfigSchema,
	preview: CleanupPreviewSchema,
	lastRun: nullable(CleanupRunSummarySchema),
	nextRunAt: nullable(num()),
});
export type CleanupStatus = Static<typeof CleanupStatusSchema>;

export const CleanupRunResultSchema = obj({
	summary: CleanupRunSummarySchema,
	status: CleanupStatusSchema,
});
export type CleanupRunResult = Static<typeof CleanupRunResultSchema>;

/** Server-side Upload Cleanup remote service. */
export const UploadCleanupService = uploadCleanupPlugin.remote("service", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		status: method(obj({}), CleanupStatusSchema),
		updateConfig: method(CleanupConfigSchema, CleanupStatusSchema),
		preview: method(CleanupConfigSchema, CleanupPreviewSchema),
		runNow: method(
			obj({
				all: opt(bool()),
			}),
			CleanupRunResultSchema,
		),
	},
});
