export interface ImportableFacebookPage { id: string; name: string; hasToken: boolean; canPublish: boolean; }
interface GraphPage { id?: unknown; name?: unknown; access_token?: unknown; tasks?: unknown; }
interface GraphResponse { data?: GraphPage[]; error?: { code?: number }; paging?: { next?: string; cursors?: { after?: string } }; }
export const isGraphPageId = (value: unknown): value is string => typeof value === 'string' && /^[0-9]{1,30}$/.test(value);

export class FacebookImportError extends Error {}

export async function listManagedPages(token: string, signal: AbortSignal, request: typeof fetch = fetch) {
  const pages = new Map<string, ImportableFacebookPage>();
  const tokens = new Map<string, string>();
  const cursors = new Set<string>();
  let after: string | undefined;
  for (let i = 0; i < 25; i++) {
    const url = new URL('https://graph.facebook.com/v27.0/me/accounts');
    url.searchParams.set('fields', 'id,name,access_token,tasks');
    url.searchParams.set('limit', '100');
    if (after) url.searchParams.set('after', after);
    const response = await request(url, { headers: { Authorization: 'Bearer ' + token },
      signal, credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer' });
    const payload: GraphResponse = await response.json();
    if (!response.ok || payload.error) {
      if (payload.error?.code === 190) throw new FacebookImportError('This User Access Token is invalid or expired. Generate a new one in Meta.');
      if (payload.error?.code === 10 || payload.error?.code === 200) throw new FacebookImportError('Meta denied access. Confirm pages_show_list and which Pages are authorized for this token.');
      throw new FacebookImportError('Meta could not return your Pages. Check that you are using a User Access Token.');
    }
    if (!Array.isArray(payload.data)) throw new FacebookImportError('Meta returned an unexpected response. No Pages were connected.');
    for (const page of payload.data) {
      if (!isGraphPageId(page?.id) || typeof page.name !== 'string' || !page.name.trim()) continue;
      const accessToken = typeof page.access_token === 'string' ? page.access_token.trim() : '';
      if (accessToken) tokens.set(page.id, accessToken);
      pages.set(page.id, {id: page.id, name: page.name.trim(), hasToken: tokens.has(page.id),
        canPublish: Array.isArray(page.tasks) && page.tasks.includes('CREATE_CONTENT')});
    }
    if (!payload.paging?.next) return { pages: [...pages.values()], tokens };
    // Use only the opaque cursor, never Meta's next URL, which can contain credentials.
    after = payload.paging.cursors?.after;
    if (!after || typeof after !== 'string' || after.length > 2048 || cursors.has(after)) throw new FacebookImportError('Meta did not return a usable next-page cursor. Try loading the list again.');
    cursors.add(after);
  }
  throw new FacebookImportError('This Page list exceeded the import limit. Use a token authorized for fewer Pages.');
}

export async function getConnectedIds(signal: AbortSignal, request: typeof fetch = fetch) {
  const response = await request('/api/smapi/Pages/facebook?view=ids', { cache: 'no-store', signal });
  if (!response.ok) throw new FacebookImportError('Could not check connected Pages. Nothing was changed. Please retry.');
  const data: { pageIds?: unknown } = await response.json();
  if (!Array.isArray(data.pageIds) || !data.pageIds.every(isGraphPageId)) throw new FacebookImportError('Could not verify connected Pages. Nothing was changed.');
  return new Set<string>(data.pageIds);
}

export async function hasPublishPermissions(token: string, signal: AbortSignal, request: typeof fetch = fetch) {
  try {
    const response = await request('https://graph.facebook.com/v27.0/me/permissions', {
      headers: { Authorization: 'Bearer ' + token }, signal, credentials: 'omit',
      redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
    });
    const result: { data?: { permission?: string; status?: string }[] } = await response.json();
    if (!response.ok || !Array.isArray(result.data)) return false;
    const grants = new Set(result.data.filter(x => x?.status === 'granted').map(x => x.permission));
    return ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'].every(x => grants.has(x));
  } catch { return false; }
}

export async function reconnectFacebookPage(pageId: string, accessToken: string, signal: AbortSignal, request: typeof fetch = fetch) {
  if (!isGraphPageId(pageId) || !accessToken) throw new FacebookImportError('No new Page token is available. Load Pages again.');
  const params = new URLSearchParams({ view: 'reconnect', pageId });
  const lookup = await request('/api/smapi/Pages/facebook?' + params, { signal, cache: 'no-store' });
  if (lookup.status === 409) throw new FacebookImportError('This Page has multiple saved connections. Update the intended connection from Facebook Pages instead.');
  if (!lookup.ok) throw new FacebookImportError('Could not verify the saved Page. No token was replaced.');
  const page = await lookup.json();
  if (page?.pageId !== pageId || !Number.isSafeInteger(page.id) || page.id < 1
      || typeof page.userId !== 'string' || !page.userId.trim()
      || typeof page.pageName !== 'string' || !page.pageName.trim()) {
    throw new FacebookImportError('Could not verify the saved Page. No token was replaced.');
  }
  // Keep the same saved record, owner and metadata. Use the same edit route as Facebook Pages.
  const response = await request('/api/smapi/Pages/facebook/' + page.id, {
    method: 'PUT', signal, cache: 'no-store', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      userId: page.userId, pageId, pageName: page.pageName,
      category: page.category, avatarUrl: page.avatarUrl, facebookMetaAppId: page.facebookMetaAppId, accessToken,
    }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || result?.success !== true) {
    throw new FacebookImportError('Could not confirm the token update. Check the saved Page before retrying.');
  }
}
