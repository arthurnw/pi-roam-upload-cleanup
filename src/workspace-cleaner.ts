import { execFile } from "node:child_process";
import type { Dirent } from "node:fs";
import { lstat, readdir, readFile, realpath, rm, rmdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const MS_PER_DAY = 86_400_000;

export type ScratchCleanupOptions = {
	readonly enabled: boolean;
	readonly maxAgeDays: number;
	readonly emptyOnly: boolean;
};

export type WorktreeCleanupOptions = {
	readonly enabled: boolean;
	readonly roots: readonly string[];
	readonly maxAgeDays: number;
	readonly checkGitHubPr: boolean;
	readonly preRemoveCommand: string;
};

export type ScratchScanStats = {
	readonly totalCount: number;
	readonly totalBytes: number;
	readonly emptyCount: number;
};

export type ScratchCleanupResult = {
	readonly stats: ScratchScanStats;
	readonly matchCount: number;
	readonly matchBytes: number;
	readonly removedCount: number;
	readonly bytesFreed: number;
	readonly skippedCount: number;
};

export type WorktreeStatusReason =
	| "detached-merged"
	| "merged"
	| "squash-merged"
	| "pr-merged"
	| "dirty"
	| "unmerged"
	| "too-recent"
	| "not-worktree";

export type WorktreeInspection = {
	readonly path: string;
	readonly repoRoot: string | null;
	readonly branch: string;
	readonly bytes: number;
	readonly mtimeMs: number;
	readonly eligible: boolean;
	readonly reason: WorktreeStatusReason;
};

export type WorktreeCleanupResult = {
	readonly totalCount: number;
	readonly totalBytes: number;
	readonly matchCount: number;
	readonly matchBytes: number;
	readonly removedCount: number;
	readonly bytesFreed: number;
	readonly skippedDirty: number;
	readonly skippedUnmerged: number;
	readonly skippedRecent: number;
	readonly items: readonly WorktreeInspection[];
};

/** Resolves Pi Roam's scratch directory beside the uploads directory. */
export function resolveScratchDir(uploadsDir: string): string {
	return path.join(path.dirname(uploadsDir), "scratch");
}

/** Expands a leading `~` or `~/` to the provided home directory. */
export function expandHome(raw: string, home = homedir()): string {
	if (raw === "~") return home;
	if (raw.startsWith("~/")) return path.join(home, raw.slice(2));
	return raw;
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

async function measureDir(dir: string): Promise<{ bytes: number; fileCount: number; newestMtimeMs: number }> {
	let bytes = 0;
	let fileCount = 0;
	let newestMtimeMs = 0;
	try {
		const rootStat = await lstat(dir);
		newestMtimeMs = rootStat.mtimeMs;
	} catch {
		return { bytes: 0, fileCount: 0, newestMtimeMs: 0 };
	}

	const stack = [dir];
	while (stack.length > 0) {
		const current = stack.pop();
		if (!current) continue;
		let entries: Dirent[];
		try {
			entries = await readdir(current, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const entry of entries) {
			const full = path.join(current, entry.name);
			let st: Awaited<ReturnType<typeof lstat>>;
			try {
				st = await lstat(full);
			} catch {
				continue;
			}
			if (st.mtimeMs > newestMtimeMs) newestMtimeMs = st.mtimeMs;
			if (st.isSymbolicLink()) {
				fileCount += 1;
				continue;
			}
			if (st.isDirectory()) {
				stack.push(full);
			} else if (st.isFile()) {
				fileCount += 1;
				bytes += st.size;
			}
		}
	}
	return { bytes, fileCount, newestMtimeMs };
}

/** Scans and optionally cleans Pi Roam scratch folders under `scratchDir`. */
export async function runScratchCleanupPass(
	scratchDir: string,
	options: ScratchCleanupOptions,
	params: { readonly dryRun: boolean; readonly nowMs?: number },
): Promise<ScratchCleanupResult> {
	const nowMs = params.nowMs ?? Date.now();
	let canonicalRoot: string;
	try {
		canonicalRoot = await realpath(scratchDir);
	} catch {
		return {
			stats: { totalCount: 0, totalBytes: 0, emptyCount: 0 },
			matchCount: 0,
			matchBytes: 0,
			removedCount: 0,
			bytesFreed: 0,
			skippedCount: 0,
		};
	}

	let entries: Dirent[];
	try {
		entries = await readdir(canonicalRoot, { withFileTypes: true });
	} catch {
		return {
			stats: { totalCount: 0, totalBytes: 0, emptyCount: 0 },
			matchCount: 0,
			matchBytes: 0,
			removedCount: 0,
			bytesFreed: 0,
			skippedCount: 0,
		};
	}

	let totalCount = 0;
	let totalBytes = 0;
	let emptyCount = 0;
	let matchCount = 0;
	let matchBytes = 0;
	let removedCount = 0;
	let bytesFreed = 0;
	let skippedCount = 0;
	const cutoffMs = nowMs - Math.max(0, options.maxAgeDays) * MS_PER_DAY;

	for (const entry of entries) {
		const full = path.join(canonicalRoot, entry.name);
		let st: Awaited<ReturnType<typeof lstat>>;
		try {
			st = await lstat(full);
		} catch {
			continue;
		}
		// Never follow symlinks or touch regular files directly in scratch root.
		if (st.isSymbolicLink() || !st.isDirectory()) {
			skippedCount += 1;
			continue;
		}

		let resolved: string;
		try {
			resolved = await realpath(full);
		} catch {
			skippedCount += 1;
			continue;
		}
		const rel = path.relative(canonicalRoot, resolved);
		if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
			skippedCount += 1;
			continue;
		}

		const measured = await measureDir(resolved);
		totalCount += 1;
		totalBytes += measured.bytes;
		const isEmpty = measured.fileCount === 0;
		if (isEmpty) emptyCount += 1;

		if (!options.enabled) continue;
		if (options.emptyOnly && !isEmpty) {
			skippedCount += 1;
			continue;
		}
		if (measured.newestMtimeMs > cutoffMs) {
			skippedCount += 1;
			continue;
		}

		matchCount += 1;
		matchBytes += measured.bytes;

		if (!params.dryRun) {
			try {
				await rm(resolved, { recursive: true, force: true });
				removedCount += 1;
				bytesFreed += measured.bytes;
			} catch {
				skippedCount += 1;
			}
		}
	}

	return {
		stats: { totalCount, totalBytes, emptyCount },
		matchCount,
		matchBytes,
		removedCount,
		bytesFreed,
		skippedCount,
	};
}

async function git(cwd: string, args: readonly string[], timeout = 10_000): Promise<string | null> {
	try {
		const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], { timeout });
		return stdout.trim();
	} catch {
		return null;
	}
}

async function gitOk(cwd: string, args: readonly string[], timeout = 10_000): Promise<boolean> {
	try {
		await execFileAsync("git", ["-C", cwd, ...args], { timeout });
		return true;
	} catch {
		return false;
	}
}

async function resolveBaseRef(repoRoot: string): Promise<string | null> {
	const originHead = await git(repoRoot, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
	if (originHead) return originHead;
	for (const candidate of ["origin/main", "origin/master", "main", "master"]) {
		if (await gitOk(repoRoot, ["rev-parse", "--verify", "--quiet", candidate])) {
			return candidate;
		}
	}
	return null;
}

/**
 * Checks whether `branch` is squash-merged into `baseRef` using a temporary dangling commit
 * (`git commit-tree` + `git cherry`). Does not modify refs or working trees.
 */
export async function isSquashMerged(repoRoot: string, baseRef: string, branch: string): Promise<boolean> {
	const mergeBase = await git(repoRoot, ["merge-base", baseRef, branch]);
	if (!mergeBase) return false;
	const tree = await git(repoRoot, ["rev-parse", `${branch}^{tree}`]);
	if (!tree) return false;
	const dangling = await git(repoRoot, ["commit-tree", tree, "-p", mergeBase, "-m", "squash-check"]);
	if (!dangling) return false;
	const cherry = await git(repoRoot, ["cherry", baseRef, dangling]);
	if (!cherry) return false;
	return cherry.startsWith("- ");
}

async function isMergedGitHubPr(repoRoot: string, branch: string): Promise<boolean> {
	try {
		const { stdout } = await execFileAsync(
			"gh",
			["pr", "list", "--head", branch, "--state", "merged", "--json", "number", "--limit", "1"],
			{ cwd: repoRoot, timeout: 10_000 },
		);
		const parsed = JSON.parse(stdout) as unknown;
		return Array.isArray(parsed) && parsed.length > 0;
	} catch {
		return false;
	}
}

/** Finds candidate linked git worktree directories up to 2 levels below `rootDir` (`<root>/<repo>/<wt>` or `<root>/<wt>`). */
async function discoverWorktreesUnder(rootDir: string): Promise<string[]> {
	let canonicalRoot: string;
	try {
		canonicalRoot = await realpath(rootDir);
	} catch {
		return [];
	}
	const found: string[] = [];

	async function visit(dir: string, depth: number): Promise<void> {
		let entries: Dirent[];
		try {
			entries = await readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			const full = path.join(dir, entry.name);
			let st: Awaited<ReturnType<typeof lstat>>;
			try {
				st = await lstat(full);
			} catch {
				continue;
			}
			if (st.isSymbolicLink() || !st.isDirectory()) continue;

			const dotGit = path.join(full, ".git");
			try {
				const gitStat = await lstat(dotGit);
				// Linked worktrees have a `.git` FILE (not directory) pointing at the primary repo.
				if (gitStat.isFile()) {
					const content = await readFile(dotGit, "utf8");
					if (content.trim().startsWith("gitdir:")) {
						found.push(full);
						continue;
					}
				}
			} catch {
				// Not a worktree at this level; descend if within depth limit.
			}

			if (depth < 2) {
				await visit(full, depth + 1);
			}
		}
	}

	await visit(canonicalRoot, 0);
	return found;
}

/** Inspects a single linked git worktree for cleanup eligibility (clean, age, merged/squash-merged). */
export async function inspectWorktree(
	worktreeDir: string,
	options: {
		readonly maxAgeDays: number;
		readonly checkGitHubPr: boolean;
		readonly nowMs?: number;
	},
): Promise<WorktreeInspection> {
	const nowMs = options.nowMs ?? Date.now();
	const measured = await measureDir(worktreeDir);
	const commonDir = await git(worktreeDir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
	if (!commonDir) {
		return {
			path: worktreeDir,
			repoRoot: null,
			branch: "",
			bytes: measured.bytes,
			mtimeMs: measured.newestMtimeMs,
			eligible: false,
			reason: "not-worktree",
		};
	}
	const repoRoot = path.dirname(commonDir);
	const branch = (await git(worktreeDir, ["symbolic-ref", "--quiet", "--short", "HEAD"])) ?? "";

	const status = await git(worktreeDir, ["status", "--porcelain", "--untracked-files=all"]);
	if (status === null || status.length > 0) {
		return {
			path: worktreeDir,
			repoRoot,
			branch,
			bytes: measured.bytes,
			mtimeMs: measured.newestMtimeMs,
			eligible: false,
			reason: "dirty",
		};
	}

	const cutoffMs = nowMs - Math.max(0, options.maxAgeDays) * MS_PER_DAY;
	if (options.maxAgeDays > 0 && measured.newestMtimeMs > cutoffMs) {
		return {
			path: worktreeDir,
			repoRoot,
			branch,
			bytes: measured.bytes,
			mtimeMs: measured.newestMtimeMs,
			eligible: false,
			reason: "too-recent",
		};
	}

	const baseRef = await resolveBaseRef(repoRoot);
	if (!baseRef) {
		return {
			path: worktreeDir,
			repoRoot,
			branch,
			bytes: measured.bytes,
			mtimeMs: measured.newestMtimeMs,
			eligible: false,
			reason: "unmerged",
		};
	}

	if (branch === "") {
		const isAncestor = await gitOk(worktreeDir, ["merge-base", "--is-ancestor", "HEAD", baseRef]);
		return {
			path: worktreeDir,
			repoRoot,
			branch,
			bytes: measured.bytes,
			mtimeMs: measured.newestMtimeMs,
			eligible: isAncestor,
			reason: isAncestor ? "detached-merged" : "unmerged",
		};
	}

	if (await gitOk(repoRoot, ["merge-base", "--is-ancestor", branch, baseRef])) {
		return {
			path: worktreeDir,
			repoRoot,
			branch,
			bytes: measured.bytes,
			mtimeMs: measured.newestMtimeMs,
			eligible: true,
			reason: "merged",
		};
	}

	if (await isSquashMerged(repoRoot, baseRef, branch)) {
		return {
			path: worktreeDir,
			repoRoot,
			branch,
			bytes: measured.bytes,
			mtimeMs: measured.newestMtimeMs,
			eligible: true,
			reason: "squash-merged",
		};
	}

	if (options.checkGitHubPr && (await isMergedGitHubPr(repoRoot, branch))) {
		return {
			path: worktreeDir,
			repoRoot,
			branch,
			bytes: measured.bytes,
			mtimeMs: measured.newestMtimeMs,
			eligible: true,
			reason: "pr-merged",
		};
	}

	return {
		path: worktreeDir,
		repoRoot,
		branch,
		bytes: measured.bytes,
		mtimeMs: measured.newestMtimeMs,
		eligible: false,
		reason: "unmerged",
	};
}

/** Scans and optionally cleans eligible git worktrees across configured root directories. */
export async function runWorktreeCleanupPass(
	options: WorktreeCleanupOptions,
	params: { readonly dryRun: boolean; readonly nowMs?: number; readonly home?: string },
): Promise<WorktreeCleanupResult> {
	const home = params.home ?? homedir();
	const nowMs = params.nowMs ?? Date.now();
	const roots = normalizeWorktreeRoots(options.roots).map((r) => expandHome(r, home));

	const seen = new Set<string>();
	const discovered: string[] = [];
	for (const root of roots) {
		const wts = await discoverWorktreesUnder(root);
		for (const wt of wts) {
			if (!seen.has(wt)) {
				seen.add(wt);
				discovered.push(wt);
			}
		}
	}

	const items: WorktreeInspection[] = [];
	let totalBytes = 0;
	let matchCount = 0;
	let matchBytes = 0;
	let removedCount = 0;
	let bytesFreed = 0;
	let skippedDirty = 0;
	let skippedUnmerged = 0;
	let skippedRecent = 0;

	const hook = options.preRemoveCommand.trim();
	const prunedRepos = new Set<string>();

	for (const wt of discovered) {
		const inspection = await inspectWorktree(wt, {
			maxAgeDays: options.maxAgeDays,
			checkGitHubPr: options.checkGitHubPr,
			nowMs,
		});
		items.push(inspection);
		totalBytes += inspection.bytes;

		if (!options.enabled) continue;

		if (!inspection.eligible) {
			if (inspection.reason === "dirty") skippedDirty += 1;
			else if (inspection.reason === "too-recent") skippedRecent += 1;
			else if (inspection.reason === "unmerged") skippedUnmerged += 1;
			continue;
		}

		matchCount += 1;
		matchBytes += inspection.bytes;

		if (params.dryRun || !inspection.repoRoot) continue;

		try {
			if (hook !== "") {
				await execFileAsync("/bin/sh", ["-c", hook], {
					cwd: inspection.path,
					timeout: 60_000,
					env: {
						...process.env,
						WORKTREE_PATH: inspection.path,
						REPO_ROOT: inspection.repoRoot,
						BRANCH: inspection.branch,
						REASON: inspection.reason,
					},
				});
			}

			// If the user's hook did not already remove the worktree directory, remove it via git.
			let stillExists = false;
			try {
				await lstat(inspection.path);
				stillExists = true;
			} catch {
				stillExists = false;
			}
			if (stillExists) {
				await execFileAsync("git", ["-C", inspection.repoRoot, "worktree", "remove", inspection.path], {
					timeout: 20_000,
				});
			}

			// Delete the local branch if it still exists (uses -D because squash/PR merges aren't ancestors).
			if (inspection.branch !== "") {
				await gitOk(inspection.repoRoot, ["branch", "-D", "--", inspection.branch]);
			}

			prunedRepos.add(inspection.repoRoot);
			removedCount += 1;
			bytesFreed += inspection.bytes;

			// Prune empty parent repo folder if it's strictly inside a configured root.
			const parentDir = path.dirname(inspection.path);
			const isRoot = roots.some((r) => path.resolve(r) === path.resolve(parentDir));
			if (!isRoot) {
				await rmdir(parentDir).catch(() => undefined);
			}
		} catch {
			// Skip worktrees that fail hook or removal without aborting the rest of the pass.
		}
	}

	for (const repoRoot of prunedRepos) {
		await gitOk(repoRoot, ["worktree", "prune"]);
	}

	return {
		totalCount: items.length,
		totalBytes,
		matchCount,
		matchBytes,
		removedCount,
		bytesFreed,
		skippedDirty,
		skippedUnmerged,
		skippedRecent,
		items,
	};
}
