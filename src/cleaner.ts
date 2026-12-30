import type { Dirent } from "node:fs";
import { lstat, mkdir, readdir, readFile, realpath, rename, rmdir, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { envPathsOn } from "@earendil-works/pi-roam/v1/server";
import type {
	CleanupConfig,
	CleanupPreview,
	CleanupRunResult,
	CleanupRunSummary,
	CleanupStatus,
	CleanupTrigger,
	UploadsDiskStats,
} from "../contract.ts";
import {
	categorizeFile,
	DEFAULT_CONFIG,
	DEFAULT_SCRATCH_MAX_AGE_DAYS,
	DEFAULT_WORKTREE_MAX_AGE_DAYS,
	DEFAULT_WORKTREE_ROOTS,
	isInFlightTempFile,
	matchesFileTypes,
	normalizeConfig,
} from "./config.ts";
import { resolveScratchDir, runScratchCleanupPass, runWorktreeCleanupPass } from "./workspace-cleaner.ts";

export {
	categorizeFile,
	DEFAULT_CONFIG,
	IMAGE_EXTENSIONS,
	isInFlightTempFile,
	matchesFileTypes,
	normalizeConfig,
	normalizeExtension,
	normalizeExtensionList,
	VIDEO_EXTENSIONS,
} from "./config.ts";

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;
/** Node.js `setTimeout` clamps delays above 2^31 - 1 ms (~24.85 days) to 1 ms. */
const MAX_TIMEOUT_MS = 2_147_483_647;

type PersistedState = {
	readonly version: 1;
	readonly config: CleanupConfig;
	readonly lastRun: CleanupRunSummary | null;
};

/** Resolves Pi Roam's uploads directory for the current machine. */
export function resolveUploadsDir(
	platform: NodeJS.Platform = process.platform,
	env: NodeJS.ProcessEnv = process.env,
	home: string = homedir(),
): string {
	return envPathsOn(platform, env, home).uploads;
}

/** Resolves the persisted config file path (`~/.config/pi/upload-cleanup/config.json`). */
export function resolveConfigPath(home: string = homedir()): string {
	return path.join(home, ".config", "pi", "upload-cleanup", "config.json");
}

/** Checks that `candidateRealPath` is strictly contained within `realRoot`. */
function isStrictlyInsideRoot(realRoot: string, candidateRealPath: string): boolean {
	const prefix = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
	return candidateRealPath.startsWith(prefix);
}

function isEnoent(error: unknown): boolean {
	return (
		typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "ENOENT"
	);
}

async function resolveExistingRealRoot(uploadsDir: string): Promise<string | null> {
	try {
		const rootReal = await realpath(uploadsDir);
		const st = await lstat(rootReal);
		if (!st.isDirectory()) return null;
		return rootReal;
	} catch (error) {
		if (isEnoent(error)) return null;
		throw error;
	}
}

/** Scans the uploads folder and returns disk usage stats broken down by Videos / Images / Other. */
export async function scanUploadsStats(uploadsDir: string): Promise<UploadsDiskStats> {
	const stats = {
		totalCount: 0,
		totalBytes: 0,
		videos: { count: 0, bytes: 0 },
		images: { count: 0, bytes: 0 },
		other: { count: 0, bytes: 0 },
	};

	const realRoot = await resolveExistingRealRoot(uploadsDir);
	if (!realRoot) return stats;
	const visitedDirs = new Set<string>([realRoot]);

	async function walk(dir: string): Promise<void> {
		let entries: Dirent[];
		try {
			entries = await readdir(dir, { withFileTypes: true });
		} catch (error) {
			if (isEnoent(error)) return;
			throw error;
		}

		for (const entry of entries) {
			if (entry.isSymbolicLink()) continue;
			const fullPath = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				try {
					const realSub = await realpath(fullPath);
					if (!isStrictlyInsideRoot(realRoot as string, realSub)) continue;
					if (visitedDirs.has(realSub)) continue;
					visitedDirs.add(realSub);
					await walk(realSub);
				} catch (error) {
					if (isEnoent(error)) continue;
				}
			} else if (entry.isFile()) {
				try {
					const st = await lstat(fullPath);
					if (!st.isFile() || st.isSymbolicLink()) continue;
					const category = categorizeFile(entry.name);
					stats.totalCount += 1;
					stats.totalBytes += st.size;
					stats[category].count += 1;
					stats[category].bytes += st.size;
				} catch (error) {
					if (isEnoent(error)) continue;
				}
			}
		}
	}

	await walk(realRoot);
	return stats;
}

export type CleanupExecutionOptions = {
	readonly dryRun: boolean;
	readonly nowMs?: number;
	/** When true, deletes all eligible regular files regardless of age or file type rules. */
	readonly all?: boolean;
};

export type CleanupExecutionResult = {
	readonly matchCount: number;
	readonly matchBytes: number;
	readonly removedCount: number;
	readonly bytesFreed: number;
	readonly emptyDirsRemoved: number;
	readonly skippedCount: number;
};

/**
 * Evaluates (when `dryRun: true`) or executes (when `dryRun: false`) cleanup rules strictly inside `uploadsDir`.
 */
export async function runCleanupPass(
	uploadsDir: string,
	rawConfig: CleanupConfig,
	options: CleanupExecutionOptions,
): Promise<CleanupExecutionResult> {
	const config = normalizeConfig(rawConfig);
	const nowMs = options.nowMs ?? Date.now();
	const cutoffMs = nowMs - config.maxAgeDays * MS_PER_DAY;

	const result = {
		matchCount: 0,
		matchBytes: 0,
		removedCount: 0,
		bytesFreed: 0,
		emptyDirsRemoved: 0,
		skippedCount: 0,
	};

	const realRoot = await resolveExistingRealRoot(uploadsDir);
	if (!realRoot) return result;
	const visitedDirs = new Set<string>([realRoot]);

	async function walk(dir: string, isRoot: boolean): Promise<void> {
		let entries: Dirent[];
		try {
			entries = await readdir(dir, { withFileTypes: true });
		} catch (error) {
			if (isEnoent(error)) return;
			throw error;
		}

		for (const entry of entries) {
			if (entry.isSymbolicLink()) {
				result.skippedCount += 1;
				continue;
			}
			const fullPath = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				let realSub: string;
				try {
					realSub = await realpath(fullPath);
				} catch (error) {
					if (isEnoent(error)) continue;
					result.skippedCount += 1;
					continue;
				}
				if (!isStrictlyInsideRoot(realRoot as string, realSub) || visitedDirs.has(realSub)) {
					result.skippedCount += 1;
					continue;
				}
				visitedDirs.add(realSub);
				await walk(realSub, false);
			} else if (entry.isFile()) {
				if (isInFlightTempFile(entry.name)) {
					result.skippedCount += 1;
					continue;
				}
				if (!options.all && !matchesFileTypes(entry.name, config)) {
					continue;
				}
				let st: Awaited<ReturnType<typeof lstat>>;
				try {
					st = await lstat(fullPath);
				} catch (error) {
					if (isEnoent(error)) continue;
					result.skippedCount += 1;
					continue;
				}
				if (!st.isFile() || st.isSymbolicLink()) {
					result.skippedCount += 1;
					continue;
				}
				if (!options.all && st.mtimeMs > cutoffMs) {
					continue;
				}

				// Verify canonical path is strictly inside realRoot before matching/deleting.
				let realFile: string;
				try {
					realFile = await realpath(fullPath);
				} catch (error) {
					if (isEnoent(error)) continue;
					result.skippedCount += 1;
					continue;
				}
				if (!isStrictlyInsideRoot(realRoot as string, realFile)) {
					result.skippedCount += 1;
					continue;
				}

				result.matchCount += 1;
				result.matchBytes += st.size;

				if (!options.dryRun) {
					try {
						await unlink(realFile);
						result.removedCount += 1;
						result.bytesFreed += st.size;
					} catch (error) {
						if (!isEnoent(error)) {
							result.skippedCount += 1;
						}
					}
				}
			}
		}

		// After pruning files, remove empty workspace subfolders (never the uploads root itself).
		if (!options.dryRun && !isRoot) {
			try {
				const remaining = await readdir(dir);
				if (remaining.length === 0) {
					const realDir = await realpath(dir);
					if (isStrictlyInsideRoot(realRoot as string, realDir)) {
						await rmdir(realDir);
						result.emptyDirsRemoved += 1;
					}
				}
			} catch {
				// Ignore race conditions if a new file appeared or dir was already removed.
			}
		}
	}

	await walk(realRoot, true);
	return result;
}

function nonNegInt(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
}

function nonNegNum(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;
}

function normalizeLastRun(raw: unknown): CleanupRunSummary | null {
	if (typeof raw !== "object" || raw === null) return null;
	const obj = raw as Record<string, unknown>;
	if (typeof obj.timestamp !== "number" || !Number.isFinite(obj.timestamp)) return null;
	const trigger: CleanupTrigger = obj.trigger === "manual" ? "manual" : "scheduled";
	return {
		timestamp: obj.timestamp,
		trigger,
		removedCount: nonNegInt(obj.removedCount),
		bytesFreed: nonNegNum(obj.bytesFreed),
		emptyDirsRemoved: nonNegInt(obj.emptyDirsRemoved),
		skippedCount: nonNegInt(obj.skippedCount),
		...(typeof obj.scratchRemovedCount === "number"
			? { scratchRemovedCount: nonNegInt(obj.scratchRemovedCount) }
			: {}),
		...(typeof obj.scratchBytesFreed === "number" ? { scratchBytesFreed: nonNegNum(obj.scratchBytesFreed) } : {}),
		...(typeof obj.worktreesRemovedCount === "number"
			? { worktreesRemovedCount: nonNegInt(obj.worktreesRemovedCount) }
			: {}),
		...(typeof obj.worktreesBytesFreed === "number"
			? { worktreesBytesFreed: nonNegNum(obj.worktreesBytesFreed) }
			: {}),
		error: typeof obj.error === "string" ? obj.error : null,
	};
}

export async function loadPersistedState(configPath: string): Promise<PersistedState> {
	try {
		const raw = await readFile(configPath, "utf8");
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		const configSource =
			typeof parsed.config === "object" && parsed.config !== null
				? (parsed.config as Partial<CleanupConfig>)
				: (parsed as Partial<CleanupConfig>);
		return {
			version: 1,
			config: normalizeConfig(configSource),
			lastRun: normalizeLastRun(parsed.lastRun),
		};
	} catch (error) {
		if (!isEnoent(error)) {
			// Fall back to safe defaults if config file is malformed.
		}
		return {
			version: 1,
			config: { ...DEFAULT_CONFIG },
			lastRun: null,
		};
	}
}

export async function savePersistedState(configPath: string, state: PersistedState): Promise<void> {
	const dir = path.dirname(configPath);
	await mkdir(dir, { recursive: true });
	const tmpPath = `${configPath}.${process.pid}.${Date.now()}.tmp`;
	const payload = `${JSON.stringify(state, null, "\t")}\n`;
	await writeFile(tmpPath, payload, "utf8");
	await rename(tmpPath, configPath);
}

export type SchedulerOptions = {
	readonly uploadsDir: string;
	readonly configPath: string;
	readonly now?: () => number;
};

/**
 * Manages persisted config, periodic timer scheduling, dry-run previews, and serialized cleanup runs.
 */
export class UploadCleanupScheduler {
	readonly #uploadsDir: string;
	readonly #configPath: string;
	readonly #now: () => number;

	#loaded = false;
	#loadPromise: Promise<void> | null = null;
	#stopped = false;
	#config: CleanupConfig = { ...DEFAULT_CONFIG };
	#lastRun: CleanupRunSummary | null = null;
	#nextRunAt: number | null = null;
	#timer: ReturnType<typeof setTimeout> | null = null;
	#inFlight: Promise<CleanupRunSummary> | null = null;

	constructor(options: SchedulerOptions) {
		this.#uploadsDir = options.uploadsDir;
		this.#configPath = options.configPath;
		this.#now = options.now ?? (() => Date.now());
	}

	/** Loads persisted state and arms the periodic timer if enabled. */
	async start(): Promise<void> {
		this.#stopped = false;
		await this.#ensureLoaded();
		this.#armTimer();
	}

	/** Stops any pending timer cleanly. */
	stop(): void {
		this.#stopped = true;
		this.#clearTimer();
	}

	async #ensureLoaded(): Promise<void> {
		if (this.#loaded) return;
		if (!this.#loadPromise) {
			this.#loadPromise = loadPersistedState(this.#configPath)
				.then((state) => {
					this.#config = state.config;
					this.#lastRun = state.lastRun;
					this.#loaded = true;
				})
				.finally(() => {
					this.#loadPromise = null;
				});
		}
		await this.#loadPromise;
	}

	#clearTimer(): void {
		if (this.#timer !== null) {
			clearTimeout(this.#timer);
			this.#timer = null;
		}
		this.#nextRunAt = null;
	}

	#armTimer(targetRunAt?: number): void {
		this.#clearTimer();
		if (this.#stopped || !this.#config.enabled) {
			return;
		}
		const intervalMs = this.#config.intervalHours * MS_PER_HOUR;
		const now = this.#now();
		let delayMs: number;
		if (targetRunAt !== undefined) {
			delayMs = Math.max(0, targetRunAt - now);
		} else {
			delayMs = intervalMs;
			if (this.#lastRun !== null) {
				const dueAt = this.#lastRun.timestamp + intervalMs;
				// Never run synchronously on boot; give at least a 60s grace window if overdue.
				delayMs = Math.max(60_000, Math.min(intervalMs, dueAt - now));
			}
		}
		const nextRunAt = now + delayMs;
		this.#nextRunAt = nextRunAt;
		// Cap each setTimeout hop to Node's 32-bit signed max (~24.85d) so 30-day intervals never overflow to 1ms.
		const hopMs = Math.min(delayMs, MAX_TIMEOUT_MS);
		const timer = setTimeout(() => {
			this.#timer = null;
			if (this.#stopped || !this.#config.enabled) {
				this.#nextRunAt = null;
				return;
			}
			const remaining = nextRunAt - this.#now();
			if (remaining > 1_000) {
				this.#armTimer(nextRunAt);
				return;
			}
			this.#nextRunAt = null;
			void this.#runScheduled();
		}, hopMs);
		timer.unref?.();
		this.#timer = timer;
	}

	async #runScheduled(): Promise<void> {
		if (this.#stopped || !this.#config.enabled) return;
		try {
			await this.runCleanup("scheduled");
		} finally {
			if (!this.#stopped && this.#config.enabled) {
				this.#armTimer();
			}
		}
	}

	async #persist(): Promise<void> {
		await savePersistedState(this.#configPath, {
			version: 1,
			config: this.#config,
			lastRun: this.#lastRun,
		});
	}

	#scratchOptions(config: CleanupConfig) {
		return {
			enabled: config.scratchEnabled === true,
			maxAgeDays: config.scratchMaxAgeDays ?? DEFAULT_SCRATCH_MAX_AGE_DAYS,
			emptyOnly: config.scratchEmptyOnly !== false,
		};
	}

	#worktreeOptions(config: CleanupConfig) {
		return {
			enabled: config.worktreesEnabled === true,
			roots: config.worktreeRoots ?? DEFAULT_WORKTREE_ROOTS,
			maxAgeDays: config.worktreeMaxAgeDays ?? DEFAULT_WORKTREE_MAX_AGE_DAYS,
			checkGitHubPr: config.worktreeCheckGitHubPr !== false,
			preRemoveCommand: config.worktreePreRemoveCommand ?? "",
		};
	}

	async getStatus(): Promise<CleanupStatus> {
		await this.#ensureLoaded();
		const nowMs = this.#now();
		const scratchDir = resolveScratchDir(this.#uploadsDir);
		const [stats, previewResult, scratchRes, worktreeRes] = await Promise.all([
			scanUploadsStats(this.#uploadsDir),
			runCleanupPass(this.#uploadsDir, this.#config, { dryRun: true, nowMs }),
			runScratchCleanupPass(scratchDir, this.#scratchOptions(this.#config), { dryRun: true, nowMs }),
			runWorktreeCleanupPass(this.#worktreeOptions(this.#config), { dryRun: true, nowMs }),
		]);
		return {
			uploadsDir: this.#uploadsDir,
			scratchDir,
			stats,
			scratchStats: {
				totalCount: scratchRes.stats.totalCount,
				totalBytes: scratchRes.stats.totalBytes,
				emptyCount: scratchRes.stats.emptyCount,
				matchCount: scratchRes.matchCount,
				matchBytes: scratchRes.matchBytes,
				skippedCount: scratchRes.skippedCount,
			},
			worktreeStats: {
				totalCount: worktreeRes.totalCount,
				totalBytes: worktreeRes.totalBytes,
				matchCount: worktreeRes.matchCount,
				matchBytes: worktreeRes.matchBytes,
				skippedDirty: worktreeRes.skippedDirty,
				skippedUnmerged: worktreeRes.skippedUnmerged,
				skippedRecent: worktreeRes.skippedRecent,
			},
			config: this.#config,
			preview: {
				matchCount: previewResult.matchCount,
				matchBytes: previewResult.matchBytes,
				skippedCount: previewResult.skippedCount,
				scratchMatchCount: scratchRes.matchCount,
				scratchMatchBytes: scratchRes.matchBytes,
				worktreeMatchCount: worktreeRes.matchCount,
				worktreeMatchBytes: worktreeRes.matchBytes,
			},
			lastRun: this.#lastRun,
			nextRunAt: this.#nextRunAt,
		};
	}

	async preview(candidateConfig: CleanupConfig): Promise<CleanupPreview> {
		await this.#ensureLoaded();
		const nowMs = this.#now();
		const normalized = normalizeConfig(candidateConfig);
		const scratchDir = resolveScratchDir(this.#uploadsDir);
		const [pass, scratchRes, worktreeRes] = await Promise.all([
			runCleanupPass(this.#uploadsDir, normalized, { dryRun: true, nowMs }),
			runScratchCleanupPass(scratchDir, this.#scratchOptions(normalized), { dryRun: true, nowMs }),
			runWorktreeCleanupPass(this.#worktreeOptions(normalized), { dryRun: true, nowMs }),
		]);
		return {
			matchCount: pass.matchCount,
			matchBytes: pass.matchBytes,
			skippedCount: pass.skippedCount,
			scratchMatchCount: scratchRes.matchCount,
			scratchMatchBytes: scratchRes.matchBytes,
			worktreeMatchCount: worktreeRes.matchCount,
			worktreeMatchBytes: worktreeRes.matchBytes,
		};
	}

	async updateConfig(nextConfig: CleanupConfig): Promise<CleanupStatus> {
		await this.#ensureLoaded();
		this.#config = normalizeConfig(nextConfig);
		await this.#persist();
		this.#armTimer();
		return this.getStatus();
	}

	async runCleanup(trigger: CleanupTrigger, options?: { readonly all?: boolean }): Promise<CleanupRunSummary> {
		await this.#ensureLoaded();
		if (this.#inFlight) {
			return this.#inFlight;
		}
		const task = (async (): Promise<CleanupRunSummary> => {
			const timestamp = this.#now();
			try {
				const scratchDir = resolveScratchDir(this.#uploadsDir);
				const [pass, scratchRes, worktreeRes] = await Promise.all([
					runCleanupPass(this.#uploadsDir, this.#config, {
						dryRun: false,
						nowMs: timestamp,
						all: options?.all === true,
					}),
					runScratchCleanupPass(scratchDir, this.#scratchOptions(this.#config), {
						dryRun: false,
						nowMs: timestamp,
					}),
					runWorktreeCleanupPass(this.#worktreeOptions(this.#config), {
						dryRun: false,
						nowMs: timestamp,
					}),
				]);
				const summary: CleanupRunSummary = {
					timestamp,
					trigger,
					removedCount: pass.removedCount,
					bytesFreed: pass.bytesFreed,
					emptyDirsRemoved: pass.emptyDirsRemoved,
					skippedCount: pass.skippedCount,
					scratchRemovedCount: scratchRes.removedCount,
					scratchBytesFreed: scratchRes.bytesFreed,
					worktreesRemovedCount: worktreeRes.removedCount,
					worktreesBytesFreed: worktreeRes.bytesFreed,
					error: null,
				};
				this.#lastRun = summary;
				await this.#persist();
				return summary;
			} catch (error) {
				const summary: CleanupRunSummary = {
					timestamp,
					trigger,
					removedCount: 0,
					bytesFreed: 0,
					emptyDirsRemoved: 0,
					skippedCount: 0,
					scratchRemovedCount: 0,
					scratchBytesFreed: 0,
					worktreesRemovedCount: 0,
					worktreesBytesFreed: 0,
					error: error instanceof Error ? error.message : String(error),
				};
				this.#lastRun = summary;
				await this.#persist().catch(() => undefined);
				return summary;
			}
		})();

		this.#inFlight = task;
		try {
			return await task;
		} finally {
			if (this.#inFlight === task) {
				this.#inFlight = null;
			}
		}
	}

	async runNow(options?: { readonly all?: boolean }): Promise<CleanupRunResult> {
		const summary = await this.runCleanup("manual", options);
		if (this.#config.enabled) {
			this.#armTimer();
		}
		const status = await this.getStatus();
		return { summary, status };
	}
}
