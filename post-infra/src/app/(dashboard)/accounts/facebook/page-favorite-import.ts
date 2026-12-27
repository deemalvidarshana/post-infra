const LEGACY_KEY = 'post-infra:facebook-page-favorites:v1';

export function readLegacyFavorites(): string[] {
  try {
    const values: unknown = JSON.parse(window.localStorage.getItem(LEGACY_KEY) ?? '[]');
    return Array.isArray(values) ? values.filter((value): value is string => typeof value === 'string') : [];
  } catch {
    return [];
  }
}

export function legacyFavoriteCandidates(
  pages: readonly { databaseId: number; userId: string; pageId: string }[],
  savedKeys: readonly string[],
) {
  const saved = new Set(savedKeys);
  return pages.flatMap(page => {
    const key = JSON.stringify([page.userId, page.pageId]);
    return saved.has(key) ? [{ id: page.databaseId, key }] : [];
  });
}

export function retireLegacyFavorites(successfullySubmitted: readonly string[]) {
  if (!successfullySubmitted.length) return;
  const imported = new Set(successfullySubmitted);
  try {
    window.localStorage.setItem(LEGACY_KEY, JSON.stringify(
      readLegacyFavorites().filter(key => !imported.has(key))
    ));
  } catch {
    // An import retry never overwrites a server-side preference.
  }
}
