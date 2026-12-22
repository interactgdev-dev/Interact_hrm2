import "server-only";

import {
  getGuardKeywordWatchSettings,
  saveGuardKeywordWatchSettings,
} from "@/lib/guard-keyword-watch";

/** Persist CORE words (harami, kutta, …) into the saved Words list once at boot. */
export async function ensureGuardCoreKeywordsPersisted(): Promise<void> {
  try {
    const settings = await getGuardKeywordWatchSettings();
    // get() already merges CORE into the in-memory list; save writes them to DB
    // so Admin → Words shows the same tokens the matcher uses.
    // If still on the old 60m default, move to 10m (same/different word after window).
    const dedupMinutes =
      settings.dedupMinutes === 60 ? 10 : settings.dedupMinutes;
    await saveGuardKeywordWatchSettings({
      keywords: settings.keywords,
      websites: settings.websites,
      apps: settings.apps,
      uploads: settings.uploads,
      dedupMinutes,
      enabled: settings.enabled,
    });
    console.log(
      `[guard-policy] Words list synced (${settings.keywords.length} tokens, CORE included, dedup=${dedupMinutes}m).`,
    );
  } catch (e) {
    console.warn("[guard-policy] CORE keyword sync failed:", e);
  }
}
