import type { CleanupConfig, FileTypePreset } from "../contract.ts";

export const VIDEO_EXTENSIONS: ReadonlySet<string> = new Set([".mov", ".mp4", ".webm", ".m4v"]);
export const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".heic"]);

const VALID_PRESETS: ReadonlySet<string> = new Set<FileTypePreset>(["videos", "images", "all"]);

const IN_FLIGHT_SUFFIXES = [
	".tmp",
	".part",
	".partial",
	".uploading",
	".download",
	".crdownload",
	".incomplete",
	".swp",
	".swo",
] as const;

export const MIN_INTERVAL_HOURS = 1;
export const MAX_INTERVAL_HOURS = 720;
export const MIN_AGE_DAYS = 1;
export const MAX_AGE_DAYS = 3_650;
export const DEFAULT_SCRATCH_MAX_AGE_DAYS = 14;
export const DEFAULT_WORKTREE_MAX_AGE_DAYS = 7;
export const DEFAULT_WORKTREE_ROOTS: readonly string[] = ["~/worktrees"];

export const DEFAULT_CONFIG: CleanupConfig = {
	enabled: true,
	intervalHours: 24,
	maxAgeDays: 14,
	fileTypes: ["videos", "images"],
	customExtensions: [],
	scratchEnabled: false,
	scratchMaxAgeDays: DEFAULT_SCRATCH_MAX_AGE_DAYS,
	scratchEmptyOnly: true,
	worktreesEnabled: false,
	worktreeRoots: [...DEFAULT_WORKTREE_ROOTS],
	worktreeMaxAgeDays: DEFAULT_WORKTREE_MAX_AGE_DAYS,
	worktreeCheckGitHubPr: true,
	worktreePreRemoveCommand: "",
};

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
	const raw = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : fallback;
	return Math.min(max, Math.max(min, raw));
}

/** Parses an integer string and clamps it to `[min, MAX_AGE_DAYS]`, falling back on invalid input. */
export function clampDaysInput(raw: string, fallback: number, min = MIN_AGE_DAYS): number {
	const parsed = Number.parseInt(raw.trim(), 10);
	if (!Number.isFinite(parsed)) return fallback;
	return Math.min(MAX_AGE_DAYS, Math.max(min, parsed));
}

/** Normalizes a single file extension (e.g. `pdf`, `*.PDF`, `.tar.gz` -> `.pdf`, `.tar.gz`). */
export function normalizeExtension(raw: string): string | null {
	let cleaned = raw.trim().toLowerCase();
	if (cleaned.startsWith("*")) {
		cleaned = cleaned.slice(1);
	}
	if (cleaned.length === 0) return null;
	if (!cleaned.startsWith(".")) {
		cleaned = `.${cleaned}`;
	}
	if (cleaned.includes("/") || cleaned.includes("\\") || cleaned.includes("..")) {
		return null;
	}
	if (!/^\.[a-z0-9][a-z0-9._-]{0,30}$/.test(cleaned)) {
		return null;
	}
	return cleaned;
}

/** Parses a comma/whitespace-separated list of custom extensions into normalized unique entries. */
export function normalizeExtensionList(rawList: readonly string[]): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	for (const item of rawList) {
		for (const token of item.split(/[\s,;]+/)) {
			const norm = normalizeExtension(token);
			if (norm && !seen.has(norm)) {
				seen.add(norm);
				result.push(norm);
			}
		}
	}
	return result;
}

/** Normalizes a list of worktree root directories (deduplicated, trimmed, non-empty). */
export function normalizeWorktreeRoots(rawList: readonly string[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const item of rawList) {
		for (const token of item.split(/[\n,]+/)) {
			const trimmed = token.trim();
			if (trimmed.length === 0 || seen.has(trimmed)) continue;
			seen.add(trimmed);
			out.push(trimmed);
		}
	}
	return out;
}

/** Normalizes and clamps user-provided or on-disk config to safe bounds. */
export function normalizeConfig(input: Partial<CleanupConfig> | null | undefined): CleanupConfig {
	const raw = input ?? {};
	const enabled = typeof raw.enabled === "boolean" ? raw.enabled : DEFAULT_CONFIG.enabled;
	const intervalHours = clampInt(
		raw.intervalHours,
		DEFAULT_CONFIG.intervalHours,
		MIN_INTERVAL_HOURS,
		MAX_INTERVAL_HOURS,
	);
	const maxAgeDays = clampInt(raw.maxAgeDays, DEFAULT_CONFIG.maxAgeDays, MIN_AGE_DAYS, MAX_AGE_DAYS);

	let fileTypes: FileTypePreset[];
	if (Array.isArray(raw.fileTypes)) {
		const seen = new Set<FileTypePreset>();
		fileTypes = [];
		for (const item of raw.fileTypes) {
			if (typeof item === "string" && VALID_PRESETS.has(item)) {
				const preset = item as FileTypePreset;
				if (!seen.has(preset)) {
					seen.add(preset);
					fileTypes.push(preset);
				}
			}
		}
	} else {
		fileTypes = [...DEFAULT_CONFIG.fileTypes];
	}

	const customExtensions = Array.isArray(raw.customExtensions)
		? normalizeExtensionList(raw.customExtensions.filter((v): v is string => typeof v === "string"))
		: [...DEFAULT_CONFIG.customExtensions];

	const scratchEnabled = typeof raw.scratchEnabled === "boolean" ? raw.scratchEnabled : false;
	const scratchMaxAgeDays = clampInt(raw.scratchMaxAgeDays, DEFAULT_SCRATCH_MAX_AGE_DAYS, 0, MAX_AGE_DAYS);
	const scratchEmptyOnly = typeof raw.scratchEmptyOnly === "boolean" ? raw.scratchEmptyOnly : true;

	const worktreesEnabled = typeof raw.worktreesEnabled === "boolean" ? raw.worktreesEnabled : false;
	const worktreeRoots = Array.isArray(raw.worktreeRoots)
		? normalizeWorktreeRoots(raw.worktreeRoots.filter((v): v is string => typeof v === "string"))
		: [...DEFAULT_WORKTREE_ROOTS];
	const worktreeMaxAgeDays = clampInt(raw.worktreeMaxAgeDays, DEFAULT_WORKTREE_MAX_AGE_DAYS, 0, MAX_AGE_DAYS);
	const worktreeCheckGitHubPr = typeof raw.worktreeCheckGitHubPr === "boolean" ? raw.worktreeCheckGitHubPr : true;
	const worktreePreRemoveCommand =
		typeof raw.worktreePreRemoveCommand === "string" ? raw.worktreePreRemoveCommand.trim() : "";

	return {
		enabled,
		intervalHours,
		maxAgeDays,
		fileTypes,
		customExtensions,
		scratchEnabled,
		scratchMaxAgeDays,
		scratchEmptyOnly,
		worktreesEnabled,
		worktreeRoots,
		worktreeMaxAgeDays,
		worktreeCheckGitHubPr,
		worktreePreRemoveCommand,
	};
}

/** Browser-safe lowercase extension extractor matching `path.extname(name).toLowerCase()` for basenames. */
function extnameLower(fileName: string): string {
	const dot = fileName.lastIndexOf(".");
	if (dot <= 0) return "";
	return fileName.slice(dot).toLowerCase();
}

/** Returns true if a filename looks like an in-flight temporary upload or lock file. */
export function isInFlightTempFile(fileName: string): boolean {
	const lower = fileName.toLowerCase();
	if (lower.startsWith(".tmp") || lower.startsWith(".#") || lower.startsWith("~")) {
		return true;
	}
	return IN_FLIGHT_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

/** Categorizes a filename for disk usage breakdown. */
export function categorizeFile(fileName: string): "videos" | "images" | "other" {
	const ext = extnameLower(fileName);
	if (VIDEO_EXTENSIONS.has(ext)) return "videos";
	if (IMAGE_EXTENSIONS.has(ext)) return "images";
	return "other";
}

/** Returns true if `fileName` matches the configured file type presets or custom extensions. */
export function matchesFileTypes(fileName: string, config: CleanupConfig): boolean {
	if (config.fileTypes.includes("all")) return true;
	const lower = fileName.toLowerCase();
	const ext = extnameLower(lower);
	if (config.fileTypes.includes("videos") && VIDEO_EXTENSIONS.has(ext)) return true;
	if (config.fileTypes.includes("images") && IMAGE_EXTENSIONS.has(ext)) return true;
	for (const custom of config.customExtensions) {
		if (ext === custom) return true;
		// Support multi-part custom extensions like `.tar.gz`.
		if (custom.indexOf(".", 1) !== -1 && lower.endsWith(custom) && lower.length > custom.length) {
			return true;
		}
	}
	return false;
}
