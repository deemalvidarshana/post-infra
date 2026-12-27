export function getPageFormIdentity(enteredPageId: string, existing: { pageId: string; userId: string } | null) {
  // Edit by database ID, but keep the original routing pair used by publish jobs.
  if (existing) return { pageId: existing.pageId.trim(), ownerId: existing.userId.trim() };
  const pageId = enteredPageId.trim();
  return { pageId, ownerId: pageId };
}
