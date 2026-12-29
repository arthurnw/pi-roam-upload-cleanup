import { homedir } from "node:os";
import {
	type Admission,
	allow,
	constant,
	defineFacet,
	deny,
	type PiRoamPrincipal,
	type Watchable,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { UploadCleanupService } from "./contract.ts";
import { messages } from "./messages.ts";
import { resolveConfigPath, resolveUploadsDir, UploadCleanupScheduler } from "./src/cleaner.ts";

const ALLOWED: Admission<Record<string, never>> = allow({});
const DENIED: Admission<never> = deny("upload-cleanup: sign in required", messages.message("notAllowed"));

const SCHEDULERS_KEY = Symbol.for("anw.upload-cleanup.schedulers");

type GlobalWithSchedulers = typeof globalThis & {
	[SCHEDULERS_KEY]?: Map<string, UploadCleanupScheduler>;
};

function getGlobalSchedulers(): Map<string, UploadCleanupScheduler> {
	const g = globalThis as GlobalWithSchedulers;
	if (!g[SCHEDULERS_KEY]) {
		g[SCHEDULERS_KEY] = new Map();
	}
	return g[SCHEDULERS_KEY];
}

function stopAllSchedulers(): void {
	const map = getGlobalSchedulers();
	for (const scheduler of map.values()) {
		scheduler.stop();
	}
	map.clear();
}

function getOrStartScheduler(home: string): UploadCleanupScheduler {
	const map = getGlobalSchedulers();
	const existing = map.get(home);
	if (existing) return existing;

	const processHome = homedir();
	const uploadsDir = resolveUploadsDir(process.platform, home === processHome ? process.env : {}, home);
	const configPath = resolveConfigPath(home);
	const scheduler = new UploadCleanupScheduler({ uploadsDir, configPath });
	map.set(home, scheduler);
	void scheduler.start();
	return scheduler;
}

function admitCleanup(
	_params: Record<string, never>,
	principal: PiRoamPrincipal,
): Watchable<Admission<Record<string, never>>> {
	return constant(principal.kind === "person" ? ALLOWED : DENIED);
}

export default defineFacet((host) => {
	// Cleanly replace any prior timers on plugin reload.
	stopAllSchedulers();

	// Arm background cleanup immediately on server startup.
	getOrStartScheduler(homedir());

	host.serve(
		UploadCleanupService,
		(_params, _principal, _admitted, objSelf) => {
			const runtime = objSelf.registry(ServerRuntime);
			const getScheduler = () => getOrStartScheduler(runtime.value.home);
			return {
				status: async () => getScheduler().getStatus(),
				updateConfig: async (config) => getScheduler().updateConfig(config),
				preview: async (config) => getScheduler().preview(config),
				runNow: async ({ all }) => getScheduler().runNow({ all: all === true }),
			};
		},
		{ admit: admitCleanup },
	);
});
