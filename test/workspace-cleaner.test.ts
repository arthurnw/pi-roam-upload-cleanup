import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
	inspectWorktree,
	isSquashMerged,
	runScratchCleanupPass,
	runWorktreeCleanupPass,
} from "../src/workspace-cleaner.ts";

function initGitRepo(dir: string): void {
	fs.mkdirSync(dir, { recursive: true });
	execFileSync("git", ["init", "-b", "main"], { cwd: dir });
	execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
	execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir });
	fs.writeFileSync(path.join(dir, "README.md"), "initial\n");
	execFileSync("git", ["add", "README.md"], { cwd: dir });
	execFileSync("git", ["commit", "-m", "init"], { cwd: dir });
}

describe("scratch folder cleanup", () => {
	it("respects age and emptyOnly rules and skips symlinks", async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-clean-test-"));
		const scratchDir = path.join(tmp, "scratch");
		const outsideDir = path.join(tmp, "outside");
		fs.mkdirSync(scratchDir, { recursive: true });
		fs.mkdirSync(outsideDir, { recursive: true });

		try {
			const oldEmpty = path.join(scratchDir, "old-empty");
			const oldWithFile = path.join(scratchDir, "old-nonempty");
			const recentEmpty = path.join(scratchDir, "recent-empty");
			const symlinkDir = path.join(scratchDir, "symlink-dir");

			fs.mkdirSync(oldEmpty);
			fs.mkdirSync(oldWithFile);
			fs.writeFileSync(path.join(oldWithFile, "notes.txt"), "hello");
			fs.mkdirSync(recentEmpty);
			fs.symlinkSync(outsideDir, symlinkDir);

			const oldTime = new Date(Date.now() - 20 * 86_400_000);
			fs.utimesSync(oldEmpty, oldTime, oldTime);
			fs.utimesSync(path.join(oldWithFile, "notes.txt"), oldTime, oldTime);
			fs.utimesSync(oldWithFile, oldTime, oldTime);

			// Empty-only dry run
			const dryEmpty = await runScratchCleanupPass(
				scratchDir,
				{ enabled: true, maxAgeDays: 14, emptyOnly: true },
				{ dryRun: true },
			);
			assert.equal(dryEmpty.stats.totalCount, 3);
			assert.equal(dryEmpty.stats.emptyCount, 2);
			assert.equal(dryEmpty.matchCount, 1);

			// Execute empty-only cleanup
			const realEmpty = await runScratchCleanupPass(
				scratchDir,
				{ enabled: true, maxAgeDays: 14, emptyOnly: true },
				{ dryRun: false },
			);
			assert.equal(realEmpty.removedCount, 1);
			assert.equal(fs.existsSync(oldEmpty), false);
			assert.equal(fs.existsSync(oldWithFile), true);
			assert.equal(fs.existsSync(recentEmpty), true);
			assert.equal(fs.existsSync(outsideDir), true);

			// Non-empty cleanup removes oldWithFile
			const realAll = await runScratchCleanupPass(
				scratchDir,
				{ enabled: true, maxAgeDays: 14, emptyOnly: false },
				{ dryRun: false },
			);
			assert.equal(realAll.removedCount, 1);
			assert.equal(fs.existsSync(oldWithFile), false);
			assert.equal(fs.existsSync(recentEmpty), true);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});
});

describe("git worktree cleanup (squash-merge aware + hooks)", () => {
	it("detects detached, regular merged, squash-merged, dirty, and unmerged worktrees and runs pre-remove hook", async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wt-clean-test-"));
		const repoDir = path.join(tmp, "demo");
		const wtRoot = path.join(tmp, "worktrees");
		const hookLog = path.join(tmp, "hook.log");
		initGitRepo(repoDir);

		try {
			// 1. Detached worktree at main (eligible)
			const detachedDir = path.join(wtRoot, "demo", "detached-1");
			fs.mkdirSync(path.dirname(detachedDir), { recursive: true });
			execFileSync("git", ["-C", repoDir, "worktree", "add", "--detach", detachedDir]);

			// 2. Dirty worktree (must be skipped)
			const dirtyDir = path.join(wtRoot, "demo", "dirty-1");
			execFileSync("git", ["-C", repoDir, "worktree", "add", "--detach", dirtyDir]);
			fs.writeFileSync(path.join(dirtyDir, "untracked.txt"), "wip\n");

			// 3. Unmerged branch with unique commit (must be skipped)
			const unmergedDir = path.join(wtRoot, "demo", "unmerged-1");
			execFileSync("git", ["-C", repoDir, "worktree", "add", "-b", "feat/unmerged", unmergedDir]);
			fs.writeFileSync(path.join(unmergedDir, "wip.txt"), "not merged yet\n");
			execFileSync("git", ["-C", unmergedDir, "add", "wip.txt"]);
			execFileSync("git", ["-C", unmergedDir, "commit", "-m", "wip"]);

			// 4. Squash-merged branch with multiple commits squashed onto main (eligible!)
			const squashDir = path.join(wtRoot, "demo", "squash-1");
			execFileSync("git", ["-C", repoDir, "worktree", "add", "-b", "feat/squashed", squashDir]);
			fs.writeFileSync(path.join(squashDir, "a.txt"), "part 1\n");
			execFileSync("git", ["-C", squashDir, "add", "a.txt"]);
			execFileSync("git", ["-C", squashDir, "commit", "-m", "commit 1"]);
			fs.writeFileSync(path.join(squashDir, "b.txt"), "part 2\n");
			execFileSync("git", ["-C", squashDir, "add", "b.txt"]);
			execFileSync("git", ["-C", squashDir, "commit", "-m", "commit 2"]);

			// Squash-merge feat/squashed into main
			execFileSync("git", ["-C", repoDir, "merge", "--squash", "feat/squashed"]);
			execFileSync("git", ["-C", repoDir, "commit", "-m", "squash feat/squashed"]);

			// Verify isSquashMerged detects it even though git branch --merged does not
			const mergedBranches = execFileSync("git", ["-C", repoDir, "branch", "--merged", "main"], {
				encoding: "utf8",
			});
			assert.equal(mergedBranches.includes("feat/squashed"), false);
			assert.equal(await isSquashMerged(repoDir, "main", "feat/squashed"), true);
			assert.equal(await isSquashMerged(repoDir, "main", "feat/unmerged"), false);

			const inspDirty = await inspectWorktree(dirtyDir, { maxAgeDays: 0, checkGitHubPr: false });
			assert.equal(inspDirty.eligible, false);
			assert.equal(inspDirty.reason, "dirty");

			const inspUnmerged = await inspectWorktree(unmergedDir, { maxAgeDays: 0, checkGitHubPr: false });
			assert.equal(inspUnmerged.eligible, false);
			assert.equal(inspUnmerged.reason, "unmerged");

			const inspSquash = await inspectWorktree(squashDir, { maxAgeDays: 0, checkGitHubPr: false });
			assert.equal(inspSquash.eligible, true);
			assert.equal(inspSquash.reason, "squash-merged");

			// Execute cleanup pass with custom pre-remove hook
			const res = await runWorktreeCleanupPass(
				{
					enabled: true,
					roots: [wtRoot],
					maxAgeDays: 0,
					checkGitHubPr: false,
					preRemoveCommand: `printf "%s|%s\\n" "$BRANCH" "$REASON" >> ${JSON.stringify(hookLog)}`,
				},
				{ dryRun: false },
			);

			assert.equal(res.totalCount, 4);
			assert.equal(res.matchCount, 2);
			assert.equal(res.removedCount, 2);
			assert.equal(res.skippedDirty, 1);
			assert.equal(res.skippedUnmerged, 1);

			assert.equal(fs.existsSync(detachedDir), false);
			assert.equal(fs.existsSync(squashDir), false);
			assert.equal(fs.existsSync(dirtyDir), true);
			assert.equal(fs.existsSync(unmergedDir), true);

			// Squash-merged branch should have been deleted
			const remainingBranches = execFileSync("git", ["-C", repoDir, "branch", "--list", "feat/squashed"], {
				encoding: "utf8",
			}).trim();
			assert.equal(remainingBranches, "");

			// Hook ran for both removed worktrees
			const hookLines = fs.readFileSync(hookLog, "utf8").trim().split("\n").sort();
			assert.deepEqual(hookLines, ["feat/squashed|squash-merged", "|detached-merged"]);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});
});
