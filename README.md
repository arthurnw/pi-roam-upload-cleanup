# Upload Cleanup

Pi Roam plugin that automatically cleans up old files in Pi Roam's uploads folder (`~/Library/Application Support/Pi/uploads` on macOS, `~/.local/share/pi/uploads` on Linux) on a configurable schedule and by file type.

## Features

- **Settings section** under Your Settings (`?modal=pi.chrome.me/upload-cleanup`) showing live disk usage broken down by Videos, Images, and Other.
- **Configurable schedule**: enable/disable automatic cleanup, choose interval (Every 6h / Daily / Weekly), and set retention age in days (safe default: 14 days).
- **File type filtering**: presets for Videos (`.mov`, `.mp4`, `.webm`, `.m4v`), Images (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.heic`), All files, plus custom extensions (e.g. `.pdf, .zip`).
- **Dry-run preview & manual run**: see how many files and bytes match your current rules before cleaning, or trigger cleanup immediately.
- **Safety guards**: strictly confined to the canonical `uploads/` root via `realpath`, never follows or deletes symlinks, skips in-flight temp files (`.tmp`, `.part`, `.uploading`, etc.), and prunes empty workspace subfolders without ever removing the `uploads/` root.
- **Persisted config**: stored in `~/.config/pi/upload-cleanup/config.json`.
