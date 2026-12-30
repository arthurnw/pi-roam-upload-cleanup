import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { CleanupConfig } from "../contract.ts";
import {
	DEFAULT_CONFIG,
	isInFlightTempFile,
	loadPersistedState,
	matchesFileTypes,
	normalizeConfig,
	normalizeExtensionList,
	runCleanupPass,
	savePersistedState,
	scanUploadsStats,
	UploadCleanupScheduler,
} from "../src/cleaner.ts";

const DAY_MS = 86_400_000;

async function makeTempDir(prefix: string): Promise<string> {
	return mkdtemp(path.join(tmpdir(), prefix));
}

async function writeAgedFile(filePath: string, content: string, mtimeMs: number): Promise<void> {
	await mkdir(path.dirname(filePath), { recursive: true });
	await writeFile(filePath, content, "utf8");
	const time = new Date(mtimeMs);
	await utimes(filePath, time, time);
}

async function exists(filePath: string): Promise<boolean> {
	try {
		await stat(filePath);
		return true;
	} catch {
		return false;
	}
}

describe("extension & preset matching", () => {
	it("normalizes custom extensions and rejects unsafe inputs", () => {
		const normalized = normalizeExtensionList(["pdf", "*.ZIP", " .Tar.Gz ", "../etc", "a/b", "", ".pdf"]);
		assert.deepEqual(normalized, [".pdf", ".zip", ".tar.gz"]);
	});

	it("matches video and image presets accurately", () => {
		const videosOnly: CleanupConfig = { ...DEFAULT_CONFIG, fileTypes: ["videos"], customExtensions: [] };
		assert.equal(matchesFileTypes("clip.mp4", videosOnly), true);
		assert.equal(matchesFileTypes("DEMO.MOV", videosOnly), true);
		assert.equal(matchesFileTypes("recording.webm", videosOnly), true);
		assert.equal(matchesFileTypes("movie.m4v", videosOnly), true);
		assert.equal(matchesFileTypes("photo.png", videosOnly), false);

		const imagesOnly: CleanupConfig = { ...DEFAULT_CONFIG, fileTypes: ["images"], customExtensions: [] };
		assert.equal(matchesFileTypes("shot.PNG", imagesOnly), true);
		assert.equal(matchesFileTypes("pic.jpeg", imagesOnly), true);
		assert.equal(matchesFileTypes("live.heic", imagesOnly), true);
		assert.equal(matchesFileTypes("clip.mp4", imagesOnly), false);
	});

	it("matches all preset and custom extensions including multi-part extensions", () => {
		const allConfig: CleanupConfig = { ...DEFAULT_CONFIG, fileTypes: ["all"], customExtensions: [] };
		assert.equal(matchesFileTypes("anything.bin", allConfig), true);
		assert.equal(matchesFileTypes("README", allConfig), true);

		const customOnly: CleanupConfig = {
			...DEFAULT_CONFIG,
			fileTypes: [],
			customExtensions: [".pdf", ".tar.gz"],
		};
		assert.equal(matchesFileTypes("report.pdf", customOnly), true);
		assert.equal(matchesFileTypes("archive.tar.gz", customOnly), true);
		assert.equal(matchesFileTypes("clip.mp4", customOnly), false);
	});

	it("identifies in-flight temp files", () => {
		assert.equal(isInFlightTempFile("upload.mp4.part"), true);
		assert.equal(isInFlightTempFile("video.tmp"), true);
		assert.equal(isInFlightTempFile(".tmp-1234"), true);
		assert.equal(isInFlightTempFile("clip.uploading"), true);
		assert.equal(isInFlightTempFile("clip.mp4"), false);
	});

	it("clamps config values to safe bounds", () => {
		const clamped = normalizeConfig({
			enabled: false,
			intervalHours: 0,
			maxAgeDays: -5,
			fileTypes: ["videos", "videos"],
			customExtensions: ["PDF", "pdf"],
		});
		assert.equal(clamped.enabled, false);
		assert.equal(clamped.intervalHours, 1);
		assert.equal(clamped.maxAgeDays, 1);
		assert.deepEqual(clamped.fileTypes, ["videos"]);
		assert.deepEqual(clamped.customExtensions, [".pdf"]);
	});
});

describe("age thresholds, dry-run vs real delete, and empty-dir pruning", () => {
	it("dry-run previews without deleting; real run deletes old matching files and prunes empty subfolders", async () => {
		const root = await makeTempDir("anw-uc-test-");
		try {
			const uploadsDir = path.join(root, "uploads");
			const now = Date.UTC(2026, 0, 30, 12, 0, 0);

			// Workspace A: only old video -> whole subfolder should be pruned after real run.
			const oldVideo = path.join(uploadsDir, "ws-a", "old-clip.mp4");
			await writeAgedFile(oldVideo, "0123456789", now - 20 * DAY_MS);

			// Workspace B: one old image (delete), one recent image (keep), one old pdf (keep), one old .part (skip).
			const oldImage = path.join(uploadsDir, "ws-b", "old-shot.png");
			const freshImage = path.join(uploadsDir, "ws-b", "fresh-shot.png");
			const oldPdf = path.join(uploadsDir, "ws-b", "doc.pdf");
			const inFlight = path.join(uploadsDir, "ws-b", "in-flight.mp4.part");
			await writeAgedFile(oldImage, "12345", now - 15 * DAY_MS);
			await writeAgedFile(freshImage, "abcdef", now - 2 * DAY_MS);
			await writeAgedFile(oldPdf, "pdf-bytes", now - 40 * DAY_MS);
			await writeAgedFile(inFlight, "partial", now - 40 * DAY_MS);

			const config: CleanupConfig = {
				enabled: true,
				intervalHours: 24,
				maxAgeDays: 14,
				fileTypes: ["videos", "images"],
				customExtensions: [],
			};

			// Stats check
			const statsBefore = await scanUploadsStats(uploadsDir);
			assert.equal(statsBefore.totalCount, 5);
			assert.equal(statsBefore.videos.count, 1);
			assert.equal(statsBefore.images.count, 2);
			assert.equal(statsBefore.other.count, 2);

			// Dry run
			const dry = await runCleanupPass(uploadsDir, config, { dryRun: true, nowMs: now });
			assert.equal(dry.matchCount, 2);
			assert.equal(dry.matchBytes, 15);
			assert.equal(dry.removedCount, 0);
			assert.equal(dry.skippedCount, 1); // in-flight .part file
			assert.equal(await exists(oldVideo), true);
			assert.equal(await exists(oldImage), true);

			// Real run
			const real = await runCleanupPass(uploadsDir, config, { dryRun: false, nowMs: now });
			assert.equal(real.removedCount, 2);
			assert.equal(real.bytesFreed, 15);
			assert.equal(real.emptyDirsRemoved, 1);
			assert.equal(real.skippedCount, 1);

			assert.equal(await exists(oldVideo), false);
			assert.equal(await exists(path.join(uploadsDir, "ws-a")), false);
			assert.equal(await exists(oldImage), false);
			assert.equal(await exists(freshImage), true);
			assert.equal(await exists(oldPdf), true);
			assert.equal(await exists(inFlight), true);
			assert.equal(await exists(uploadsDir), true);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	it("never removes the uploads root itself when all files are deleted", async () => {
		const root = await makeTempDir("anw-uc-root-");
		try {
			const uploadsDir = path.join(root, "uploads");
			const now = Date.UTC(2026, 0, 30, 12, 0, 0);
			await writeAgedFile(path.join(uploadsDir, "ws-1", "a.mp4"), "hello", now - 30 * DAY_MS);

			const res = await runCleanupPass(
				uploadsDir,
				{ ...DEFAULT_CONFIG, maxAgeDays: 7, fileTypes: ["all"] },
				{ dryRun: false, nowMs: now },
			);
			assert.equal(res.removedCount, 1);
			assert.equal(res.emptyDirsRemoved, 1);
			assert.equal(await exists(uploadsDir), true);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});

describe("symlink safety", () => {
	it("never follows or deletes symlinks pointing outside uploads", async () => {
		const root = await makeTempDir("anw-uc-sym-");
		try {
			const uploadsDir = path.join(root, "uploads");
			const outsideDir = path.join(root, "outside");
			const now = Date.UTC(2026, 0, 30, 12, 0, 0);

			const outsideFile = path.join(outsideDir, "secret.mp4");
			const outsideNested = path.join(outsideDir, "nested", "keep.mp4");
			await writeAgedFile(outsideFile, "do-not-delete", now - 60 * DAY_MS);
			await writeAgedFile(outsideNested, "do-not-delete-nested", now - 60 * DAY_MS);

			await mkdir(path.join(uploadsDir, "ws-sym"), { recursive: true });
			await symlink(outsideFile, path.join(uploadsDir, "ws-sym", "link-file.mp4"));
			await symlink(path.join(outsideDir, "nested"), path.join(uploadsDir, "ws-sym", "link-dir"));

			const res = await runCleanupPass(
				uploadsDir,
				{ ...DEFAULT_CONFIG, maxAgeDays: 1, fileTypes: ["all"] },
				{ dryRun: false, nowMs: now },
			);

			assert.equal(res.removedCount, 0);
			assert.equal(res.skippedCount, 2);
			assert.equal(await exists(outsideFile), true);
			assert.equal(await exists(outsideNested), true);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});

describe("scheduler & persistence", () => {
	it("persists config updates and lastRun summary cleanly", async () => {
		const root = await makeTempDir("anw-uc-sched-");
		const now = Date.UTC(2026, 0, 30, 12, 0, 0);
		const uploadsDir = path.join(root, "uploads");
		const configPath = path.join(root, "config", "config.json");

		const scheduler = new UploadCleanupScheduler({
			uploadsDir,
			configPath,
			now: () => now,
		});

		try {
			await writeAgedFile(path.join(uploadsDir, "ws-1", "old.pdf"), "123456", now - 30 * DAY_MS);

			await scheduler.start();
			const initial = await scheduler.getStatus();
			assert.equal(initial.config.enabled, true);
			assert.equal(initial.config.maxAgeDays, 14);
			assert.equal(initial.preview.matchCount, 0);
			assert.ok(initial.nextRunAt !== null);

			const updated = await scheduler.updateConfig({
				enabled: false,
				intervalHours: 6,
				maxAgeDays: 10,
				fileTypes: ["videos"],
				customExtensions: ["pdf"],
			});
			assert.equal(updated.config.enabled, false);
			assert.equal(updated.nextRunAt, null);
			assert.deepEqual(updated.config.customExtensions, [".pdf"]);
			assert.equal(updated.preview.matchCount, 1);

			const runResult = await scheduler.runNow();
			assert.equal(runResult.summary.removedCount, 1);
			assert.equal(runResult.summary.bytesFreed, 6);
			assert.equal(runResult.summary.trigger, "manual");
			assert.equal(runResult.status.stats.totalCount, 0);

			// Reload from disk to verify persistence.
			const persisted = await loadPersistedState(configPath);
			assert.equal(persisted.config.intervalHours, 6);
			assert.equal(persisted.config.maxAgeDays, 10);
			assert.deepEqual(persisted.config.customExtensions, [".pdf"]);
			assert.equal(persisted.lastRun?.removedCount, 1);
			assert.equal(persisted.lastRun?.bytesFreed, 6);
		} finally {
			scheduler.stop();
			await rm(root, { recursive: true, force: true });
		}
	});

	it("supports manual clean-up-all ignoring age and file type rules while keeping safety guards", async () => {
		const root = await makeTempDir("anw-uc-all-");
		const now = Date.UTC(2026, 0, 30, 12, 0, 0);
		const uploadsDir = path.join(root, "uploads");
		const configPath = path.join(root, "config", "config.json");

		const scheduler = new UploadCleanupScheduler({
			uploadsDir,
			configPath,
			now: () => now,
		});

		try {
			const freshImg = path.join(uploadsDir, "ws-1", "today.png");
			const freshTxt = path.join(uploadsDir, "ws-1", "notes.txt");
			const inFlight = path.join(uploadsDir, "ws-1", "active.mov.part");
			await writeAgedFile(freshImg, "1234", now - 1000);
			await writeAgedFile(freshTxt, "12345", now - 1000);
			await writeAgedFile(inFlight, "123", now - 1000);

			await scheduler.start();
			const res = await scheduler.runNow({ all: true });
			assert.equal(res.summary.removedCount, 2);
			assert.equal(res.summary.bytesFreed, 9);
			assert.equal(res.summary.skippedCount, 1);
			assert.equal(await exists(freshImg), false);
			assert.equal(await exists(freshTxt), false);
			assert.equal(await exists(inFlight), true);
			assert.equal(await exists(uploadsDir), true);
		} finally {
			scheduler.stop();
			await rm(root, { recursive: true, force: true });
		}
	});

	it("does not overflow setTimeout into a 1ms loop when intervalHours is 720 (30 days)", async () => {
		const root = await makeTempDir("anw-uc-overflow-");
		const now = Date.UTC(2026, 0, 30, 12, 0, 0);
		const uploadsDir = path.join(root, "uploads");
		const configPath = path.join(root, "config", "config.json");

		const scheduler = new UploadCleanupScheduler({
			uploadsDir,
			configPath,
			now: () => now,
		});

		try {
			const oldVideo = path.join(uploadsDir, "ws-1", "old.mov");
			await writeAgedFile(oldVideo, "123456", now - 30 * 86_400_000);

			await scheduler.start();
			const status = await scheduler.updateConfig({
				enabled: true,
				intervalHours: 720,
				maxAgeDays: 14,
				fileTypes: ["videos"],
				customExtensions: [],
			});

			assert.equal(status.nextRunAt, now + 720 * 3_600_000);

			// Wait 50ms: if setTimeout had overflowed to 1ms, the scheduled cleanup would have fired immediately.
			await new Promise((r) => setTimeout(r, 50));
			const after = await scheduler.getStatus();
			assert.equal(after.lastRun, null);
			assert.equal(await exists(oldVideo), true);
		} finally {
			scheduler.stop();
			await rm(root, { recursive: true, force: true });
		}
	});

	it("handles internal symlink cycles safely without infinite recursion", async () => {
		const root = await makeTempDir("anw-uc-cycle-");
		const now = Date.UTC(2026, 0, 30, 12, 0, 0);
		const uploadsDir = path.join(root, "uploads");
		const subDir = path.join(uploadsDir, "ws-cycle");

		try {
			await writeAgedFile(path.join(subDir, "old.mp4"), "12345", now - 20 * 86_400_000);
			await symlink(uploadsDir, path.join(subDir, "loop-to-root"));
			await symlink(subDir, path.join(subDir, "loop-to-self"));

			const stats = await scanUploadsStats(uploadsDir);
			assert.equal(stats.totalCount, 1);
			assert.equal(stats.videos.count, 1);

			const res = await runCleanupPass(uploadsDir, DEFAULT_CONFIG, { dryRun: true, nowMs: now });
			assert.equal(res.matchCount, 1);
			assert.equal(res.skippedCount, 2);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	it("preserves scratch and worktree counts in persisted lastRun across reloads", async () => {
		const root = await makeTempDir("anw-uc-lastrun-");
		const configPath = path.join(root, "config", "config.json");
		const ts = Date.UTC(2026, 2, 1, 10, 0, 0);

		try {
			await savePersistedState(configPath, {
				version: 1,
				config: DEFAULT_CONFIG,
				lastRun: {
					timestamp: ts,
					trigger: "manual",
					removedCount: 2,
					bytesFreed: 4096,
					emptyDirsRemoved: 1,
					skippedCount: 0,
					scratchRemovedCount: 3,
					scratchBytesFreed: 1024,
					worktreesRemovedCount: 1,
					worktreesBytesFreed: 8192,
					error: null,
				},
			});

			const reloaded = await loadPersistedState(configPath);
			assert.equal(reloaded.lastRun?.scratchRemovedCount, 3);
			assert.equal(reloaded.lastRun?.scratchBytesFreed, 1024);
			assert.equal(reloaded.lastRun?.worktreesRemovedCount, 1);
			assert.equal(reloaded.lastRun?.worktreesBytesFreed, 8192);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});
