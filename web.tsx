import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { DeleteIcon } from "@earendil-works/pi-roam/v1/web";
import { preferenceSection } from "@earendil-works/pi-roam/v1/web/preferences";
import { messages } from "./messages.ts";
import { UploadCleanupSettings } from "./src/settings.tsx";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);

	preferenceSection(self, {
		name: "upload-cleanup",
		title: messages.message("sectionTitle"),
		icon: DeleteIcon,
		component: UploadCleanupSettings,
	});
});
