import type {
  AuditLog,
  BackupPayload,
  BackupSummary,
  MileageLogEntry,
  Pallet,
  PalletItem,
  SalesAliasRecord,
  SalesExpenseEntry,
  StoreLocation,
} from '../types';

export const DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID = '1vpNEIt4_sjdDCcC3RGMzhEqKEiR3udct';

export const DRIVE_SUBFOLDERS = [
  'Backups',
  'Trader Bucks Statements',
  'Invoices & Manifests',
  'Exports & Media',
] as const;

export type DriveSubfolderName = (typeof DRIVE_SUBFOLDERS)[number];

export const DRIVE_DEFAULT_SCOPES =
  'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.readonly';
export const DRIVE_FULL_SCOPE = 'https://www.googleapis.com/auth/drive';

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const SHEET_MIME = 'application/vnd.google-apps.spreadsheet';
const DOC_MIME = 'application/vnd.google-apps.document';
const DRIVE_ID_RE = /^[a-zA-Z0-9_-]+$/;

export type DriveErrorCode =
  | 'MISSING_CLIENT_ID'
  | 'GIS_UNAVAILABLE'
  | 'AUTH_CANCELLED'
  | 'AUTH_ERROR'
  | 'TOKEN_EXPIRED'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'INVALID_FOLDER_ID'
  | 'NETWORK_ERROR'
  | 'API_ERROR';

export class DriveApiError extends Error {
  readonly code: DriveErrorCode;
  readonly status?: number;
  readonly requiresReauth: boolean;
  readonly guidance?: string;

  constructor(params: {
    message: string;
    code: DriveErrorCode;
    status?: number;
    requiresReauth?: boolean;
    guidance?: string;
  }) {
    super(params.message);
    this.name = 'DriveApiError';
    this.code = params.code;
    this.status = params.status;
    this.requiresReauth = Boolean(params.requiresReauth);
    this.guidance = params.guidance;
  }
}

export interface DriveTokenResult {
  accessToken: string;
  expiresAt: number;
  scope: string;
}

export interface DriveFileEntry {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  size?: string;
  webViewLink?: string;
  folderPath?: string;
}

export interface GoogleTokenClientLike {
  requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
}

export interface GoogleAccountsOAuth2Like {
  initTokenClient: (config: {
    client_id: string;
    scope: string;
    prompt?: string;
    callback: (response: {
      access_token?: string;
      expires_in?: number | string;
      scope?: string;
      error?: string;
      error_description?: string;
    }) => void;
    error_callback?: (err: { type?: string; message?: string }) => void;
  }) => GoogleTokenClientLike;
}

export interface DriveRequestOptions {
  fetchImpl?: typeof fetch;
  disableFallback?: boolean;
  now?: () => number;
}

function getFetch(opts?: DriveRequestOptions): typeof fetch {
  const fn = opts?.fetchImpl || (typeof fetch !== 'undefined' ? fetch : undefined);
  if (!fn) {
    throw new DriveApiError({
      message: 'Fetch API is unavailable in this environment.',
      code: 'NETWORK_ERROR',
    });
  }
  return fn;
}

function assertValidDriveId(id: string, label = 'Drive ID'): string {
  const trimmed = String(id || '').trim();
  if (!trimmed || !DRIVE_ID_RE.test(trimmed)) {
    throw new DriveApiError({
      message: `Invalid Google ${label}.`,
      code: 'INVALID_FOLDER_ID',
    });
  }
  return trimmed;
}

function escapeDriveQueryLiteral(val: string): string {
  return String(val).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export function isDriveTokenExpired(
  expiresAt: number | undefined | null,
  now = () => Date.now(),
  bufferMs = 60_000
): boolean {
  if (!expiresAt || !Number.isFinite(expiresAt)) return true;
  return now() + bufferMs >= expiresAt;
}

export async function requestDriveAccessToken(
  clientId: string,
  opts?: {
    fullDriveScope?: boolean;
    prompt?: '' | 'consent' | 'select_account';
    googleAccountsOverride?: GoogleAccountsOAuth2Like;
    now?: () => number;
  }
): Promise<DriveTokenResult> {
  const cleanClientId = String(clientId || '').trim();
  if (!cleanClientId) {
    throw new DriveApiError({
      message: 'Add your Google OAuth Client ID in Settings before connecting Google Drive.',
      code: 'MISSING_CLIENT_ID',
      requiresReauth: true,
    });
  }

  const oauth2 =
    opts?.googleAccountsOverride ||
    (typeof window !== 'undefined'
      ? (window as unknown as { google?: { accounts?: { oauth2?: GoogleAccountsOAuth2Like } } })
          .google?.accounts?.oauth2
      : undefined);

  if (!oauth2 || typeof oauth2.initTokenClient !== 'function') {
    throw new DriveApiError({
      message:
        'Google Identity Services (GIS) script is not loaded yet. Check your internet connection or reload the app.',
      code: 'GIS_UNAVAILABLE',
    });
  }

  const scope = opts?.fullDriveScope ? DRIVE_FULL_SCOPE : DRIVE_DEFAULT_SCOPES;
  const nowFn = opts?.now || (() => Date.now());

  return new Promise<DriveTokenResult>((resolve, reject) => {
    try {
      const tokenClient = oauth2.initTokenClient({
        client_id: cleanClientId,
        scope,
        prompt: opts?.prompt ?? '',
        callback: (resp) => {
          if (resp?.error) {
            const isCancel = /access_denied|popup_closed|cancelled/i.test(resp.error);
            reject(
              new DriveApiError({
                message:
                  resp.error_description ||
                  (isCancel
                    ? 'Google Drive sign-in was cancelled.'
                    : `Google OAuth error: ${resp.error}`),
                code: isCancel ? 'AUTH_CANCELLED' : 'AUTH_ERROR',
                requiresReauth: true,
              })
            );
            return;
          }
          if (!resp?.access_token) {
            reject(
              new DriveApiError({
                message: 'Google OAuth did not return an access token.',
                code: 'AUTH_ERROR',
                requiresReauth: true,
              })
            );
            return;
          }
          const expiresInSec = Math.max(60, Number(resp.expires_in) || 3600);
          resolve({
            accessToken: resp.access_token,
            expiresAt: nowFn() + expiresInSec * 1000,
            scope: resp.scope || scope,
          });
        },
        error_callback: (err) => {
          const isCancel = err?.type === 'popup_closed';
          reject(
            new DriveApiError({
              message:
                err?.message ||
                (isCancel
                  ? 'Google sign-in popup was closed before completing authorization.'
                  : 'Google Identity Services authentication error.'),
              code: isCancel ? 'AUTH_CANCELLED' : 'AUTH_ERROR',
              requiresReauth: true,
            })
          );
        },
      });

      tokenClient.requestAccessToken({ prompt: opts?.prompt ?? '' });
    } catch (err) {
      reject(
        new DriveApiError({
          message: err instanceof Error ? err.message : 'Failed to launch Google OAuth flow.',
          code: 'AUTH_ERROR',
          requiresReauth: true,
        })
      );
    }
  });
}

async function parseDriveResponseJson<T = Record<string, unknown>>(res: Response): Promise<T> {
  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      if (!res.ok) {
        throw new DriveApiError({
          message: `Google Drive returned HTTP ${res.status}: ${text.slice(0, 140)}`,
          code:
            res.status === 401
              ? 'UNAUTHORIZED'
              : res.status === 403
                ? 'FORBIDDEN'
                : res.status === 404
                  ? 'NOT_FOUND'
                  : 'API_ERROR',
          status: res.status,
          requiresReauth: res.status === 401,
        });
      }
      throw new DriveApiError({
        message: 'Google Drive returned invalid JSON.',
        code: 'API_ERROR',
        status: res.status,
      });
    }
  }

  if (!res.ok) {
    const errObj = parsed?.error as { message?: string } | string | undefined;
    const detail =
      (typeof errObj === 'object' ? errObj?.message : errObj) ||
      `Google Drive request failed (HTTP ${res.status}).`;

    if (res.status === 401) {
      throw new DriveApiError({
        message: 'Google Drive session expired (HTTP 401). Please reconnect Google Drive.',
        code: 'UNAUTHORIZED',
        status: 401,
        requiresReauth: true,
        guidance: 'Click "Reconnect Google Drive" in Settings to refresh your OAuth token.',
      });
    }
    if (res.status === 403) {
      throw new DriveApiError({
        message: String(detail),
        code: 'FORBIDDEN',
        status: 403,
        requiresReauth: false,
        guidance:
          'Restricted drive.file scope cannot access this pre-existing folder. Enable "Full Drive Access" in Settings or use the app-owned "Neon Pallets" folder.',
      });
    }
    if (res.status === 404) {
      throw new DriveApiError({
        message: String(detail),
        code: 'NOT_FOUND',
        status: 404,
        requiresReauth: false,
        guidance:
          'Target Drive folder or file was not found (or is outside drive.file scope).',
      });
    }
    throw new DriveApiError({
      message: String(detail),
      code: 'API_ERROR',
      status: res.status,
    });
  }

  return parsed as T;
}

export async function ensureDriveSubfolder(
  accessToken: string,
  rootFolderId: string,
  name: string,
  opts?: DriveRequestOptions
): Promise<string> {
  const fetchFn = getFetch(opts);
  const safeRoot = assertValidDriveId(
    rootFolderId || DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID,
    'root folder ID'
  );
  const cleanName = String(name || '').trim();
  if (!cleanName) {
    throw new DriveApiError({
      message: 'Subfolder name is required.',
      code: 'API_ERROR',
    });
  }

  const query = `'${safeRoot}' in parents and name = '${escapeDriveQueryLiteral(
    cleanName
  )}' and mimeType = '${FOLDER_MIME}' and trashed = false`;
  const searchUrl = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
    query
  )}&fields=files(id,name)&pageSize=10&supportsAllDrives=true&includeItemsFromAllDrives=true`;

  const searchRes = await fetchFn(searchUrl, {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const searchData = await parseDriveResponseJson<{ files?: Array<{ id?: string; name?: string }> }>(
    searchRes
  );

  const existing = Array.isArray(searchData?.files)
    ? searchData.files.find((f) => Boolean(f?.id))
    : undefined;
  if (existing?.id) {
    return String(existing.id);
  }

  const createRes = await fetchFn('https://www.googleapis.com/drive/v3/files?supportsAllDrives=true', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: cleanName,
      mimeType: FOLDER_MIME,
      parents: [safeRoot],
    }),
  });

  const created = await parseDriveResponseJson<{ id?: string }>(createRes);
  if (!created?.id) {
    throw new DriveApiError({
      message: `Google Drive did not return an ID for subfolder "${cleanName}".`,
      code: 'API_ERROR',
    });
  }
  return String(created.id);
}

async function ensureAppOwnedNeonPalletsRoot(
  accessToken: string,
  opts?: DriveRequestOptions
): Promise<string> {
  const fetchFn = getFetch(opts);
  const query = `name = 'Neon Pallets' and mimeType = '${FOLDER_MIME}' and trashed = false and 'root' in parents`;
  const searchUrl = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
    query
  )}&fields=files(id,name)&pageSize=10`;

  const searchRes = await fetchFn(searchUrl, {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const searchData = await parseDriveResponseJson<{ files?: Array<{ id?: string }> }>(searchRes);
  const existing = searchData?.files?.find((f) => Boolean(f?.id));
  if (existing?.id) {
    return String(existing.id);
  }

  const createRes = await fetchFn('https://www.googleapis.com/drive/v3/files', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: 'Neon Pallets',
      mimeType: FOLDER_MIME,
    }),
  });
  const created = await parseDriveResponseJson<{ id?: string }>(createRes);
  if (!created?.id) {
    throw new DriveApiError({
      message: 'Failed to create app-owned "Neon Pallets" Drive folder.',
      code: 'API_ERROR',
    });
  }
  return String(created.id);
}

async function uploadMultipartFileToDriveFolder(
  accessToken: string,
  targetFolderId: string,
  file: Blob,
  fileName: string,
  mimeType: string,
  opts?: DriveRequestOptions
): Promise<{ id: string; name: string; webViewLink: string; modifiedTime: string }> {
  const fetchFn = getFetch(opts);
  const safeFolderId = assertValidDriveId(targetFolderId, 'folder ID');
  const resolvedMime = mimeType || file.type || 'application/octet-stream';
  const boundary = `neon_pallets_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  const metadata = {
    name: fileName,
    mimeType: resolvedMime,
    parents: [safeFolderId],
  };

  const encoder = new TextEncoder();
  const metadataPart = encoder.encode(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(
      metadata
    )}\r\n`
  );
  const mediaPartHeader = encoder.encode(
    `--${boundary}\r\nContent-Type: ${resolvedMime}\r\n\r\n`
  );
  const closePart = encoder.encode(`\r\n--${boundary}--`);

  const fileBytes = new Uint8Array(await file.arrayBuffer());
  const body = new Blob([metadataPart, mediaPartHeader, fileBytes, closePart], {
    type: `multipart/related; boundary=${boundary}`,
  });

  const res = await fetchFn(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink,modifiedTime&supportsAllDrives=true',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      body,
    }
  );

  const data = await parseDriveResponseJson<{
    id?: string;
    name?: string;
    webViewLink?: string;
    modifiedTime?: string;
  }>(res);
  if (!data?.id) {
    throw new DriveApiError({
      message: 'Google Drive did not return a file ID after upload.',
      code: 'API_ERROR',
    });
  }

  const id = String(data.id);
  return {
    id,
    name: String(data.name || fileName),
    modifiedTime: data.modifiedTime ? String(data.modifiedTime) : new Date().toISOString(),
    webViewLink: data.webViewLink
      ? String(data.webViewLink)
      : `https://drive.google.com/file/d/${id}/view`,
  };
}

export function buildDriveBackupPayload(state: {
  pallets: Pallet[];
  items: PalletItem[];
  auditLogs?: AuditLog[];
  salesLedger?: SalesExpenseEntry[];
  mileageLogs?: MileageLogEntry[];
  salesAliases?: Record<string, string> | SalesAliasRecord[];
  stores?: StoreLocation[];
}): BackupPayload {
  const pallets = Array.isArray(state.pallets) ? state.pallets : [];
  const items = Array.isArray(state.items) ? state.items : [];
  const auditLogs = Array.isArray(state.auditLogs) ? state.auditLogs : [];
  const salesLedger = Array.isArray(state.salesLedger) ? state.salesLedger : [];
  const mileageLogs = Array.isArray(state.mileageLogs) ? state.mileageLogs : [];
  const stores = Array.isArray(state.stores) ? state.stores : [];

  const summary: BackupSummary = {
    palletCount: pallets.length,
    listingCount: items.length,
    activeUnits: 0,
    soldUnits: 0,
    stolenUnits: 0,
    damagedUnits: 0,
    lostUnits: 0,
    ledgerCount: salesLedger.length,
  };

  for (const item of items) {
    const qty = Math.max(0, Number(item.quantity) || 1);
    if (item.status === 'Active') summary.activeUnits += qty;
    else if (item.status === 'Sold' || item.status === 'Installed') summary.soldUnits += qty;
    else if (item.status === 'Stolen') summary.stolenUnits += qty;
    else if (item.status === 'Damaged') summary.damagedUnits += qty;
    else if (item.status === 'Lost') summary.lostUnits += qty;
  }

  return {
    version: '2.0',
    exportDate: new Date().toISOString(),
    summary,
    pallets,
    items,
    auditLogs,
    salesLedger,
    mileageLogs,
    salesAliases: state.salesAliases || {},
    stores,
  };
}

export async function uploadFileToDriveSubfolder(
  accessToken: string,
  rootFolderId: string,
  subfolderName: DriveSubfolderName,
  file: Blob,
  fileName: string,
  mimeType: string,
  opts?: DriveRequestOptions
): Promise<{
  id: string;
  name: string;
  webViewLink: string;
  modifiedTime: string;
  fallbackUsed?: boolean;
  usedFolderId?: string;
  guidance?: string;
}> {
  const targetRoot = (rootFolderId || '').trim() || DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID;

  try {
    const subfolderId = await ensureDriveSubfolder(accessToken, targetRoot, subfolderName, opts);
    const uploaded = await uploadMultipartFileToDriveFolder(
      accessToken,
      subfolderId,
      file,
      fileName,
      mimeType,
      opts
    );
    return {
      ...uploaded,
      fallbackUsed: false,
      usedFolderId: subfolderId,
    };
  } catch (err) {
    if (
      err instanceof DriveApiError &&
      (err.status === 403 || err.status === 404) &&
      !opts?.disableFallback
    ) {
      const appRootId = await ensureAppOwnedNeonPalletsRoot(accessToken, opts);
      const fallbackSubId = await ensureDriveSubfolder(
        accessToken,
        appRootId,
        subfolderName,
        opts
      );
      const uploaded = await uploadMultipartFileToDriveFolder(
        accessToken,
        fallbackSubId,
        file,
        fileName,
        mimeType,
        opts
      );
      return {
        ...uploaded,
        fallbackUsed: true,
        usedFolderId: fallbackSubId,
        guidance: `Saved to app-owned "Neon Pallets/${subfolderName}" because restricted drive.file scope returned HTTP ${err.status} for folder ${targetRoot}. Enable "Full Drive Access" in Settings to write directly into your pre-existing Drive folder.`,
      };
    }
    throw err;
  }
}

export async function pushBackupToDrive(
  accessToken: string,
  folderId: string,
  payload: BackupPayload,
  opts?: DriveRequestOptions
): Promise<{
  fileId: string;
  fileName: string;
  modifiedTime: string;
  webViewLink?: string;
  fallbackUsed?: boolean;
  usedFolderId?: string;
  guidance?: string;
}> {
  const targetRoot = (folderId || '').trim() || DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID;
  const stamp = new Date().toISOString().slice(0, 16).replace(/:/g, '-');
  const activeUnits =
    payload.summary?.activeUnits ??
    payload.items
      .filter((i) => i.status === 'Active')
      .reduce((s, i) => s + (Number(i.quantity) || 1), 0);
  const soldUnits =
    payload.summary?.soldUnits ??
    payload.items
      .filter((i) => i.status === 'Sold')
      .reduce((s, i) => s + (Number(i.quantity) || 1), 0);

  const fileName = `neon_pallets_backup_${stamp}_${activeUnits}active_${soldUnits}sold.json`;
  const jsonBlob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json',
  });

  const uploaded = await uploadFileToDriveSubfolder(
    accessToken,
    targetRoot,
    'Backups',
    jsonBlob,
    fileName,
    'application/json',
    opts
  );

  return {
    fileId: uploaded.id,
    fileName: uploaded.name,
    modifiedTime: uploaded.modifiedTime,
    webViewLink: uploaded.webViewLink,
    fallbackUsed: uploaded.fallbackUsed,
    usedFolderId: uploaded.usedFolderId,
    guidance: uploaded.guidance,
  };
}

export async function listDriveFolderFiles(
  accessToken: string,
  folderId: string,
  opts?: DriveRequestOptions & { recursive?: boolean; maxDepth?: number; _prefix?: string }
): Promise<DriveFileEntry[]> {
  const fetchFn = getFetch(opts);
  const safeFolderId = assertValidDriveId(
    folderId || DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID,
    'folder ID'
  );
  const query = `'${safeFolderId}' in parents and trashed = false`;

  const rawEntries: Array<{
    id?: string;
    name?: string;
    mimeType?: string;
    modifiedTime?: string;
    size?: string;
    webViewLink?: string;
  }> = [];

  let pageToken: string | undefined;
  let pageCount = 0;
  const MAX_PAGES = 50;

  do {
    const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
    const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
      query
    )}&orderBy=modifiedTime%20desc&fields=nextPageToken,files(id,name,mimeType,modifiedTime,size,webViewLink)&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true${tokenParam}`;

    const res = await fetchFn(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const data = await parseDriveResponseJson<{
      nextPageToken?: string;
      files?: Array<{
        id?: string;
        name?: string;
        mimeType?: string;
        modifiedTime?: string;
        size?: string;
        webViewLink?: string;
      }>;
    }>(res);

    if (Array.isArray(data?.files)) {
      rawEntries.push(...data.files);
    }
    pageToken =
      typeof data?.nextPageToken === 'string' && data.nextPageToken
        ? data.nextPageToken
        : undefined;
    pageCount += 1;
  } while (pageToken && pageCount < MAX_PAGES);

  const results: DriveFileEntry[] = [];
  const depth = opts?.maxDepth ?? 2;

  for (const entry of rawEntries) {
    if (!entry?.id || !entry?.name) continue;
    if (entry.mimeType === FOLDER_MIME && opts?.recursive && depth > 0) {
      const nested = await listDriveFolderFiles(accessToken, String(entry.id), {
        ...opts,
        maxDepth: depth - 1,
        _prefix: opts._prefix ? `${opts._prefix}/${entry.name}` : String(entry.name),
      });
      results.push(...nested);
    } else {
      results.push({
        id: String(entry.id),
        name: String(entry.name),
        mimeType: String(entry.mimeType || ''),
        modifiedTime: entry.modifiedTime ? String(entry.modifiedTime) : undefined,
        size: entry.size ? String(entry.size) : undefined,
        webViewLink: entry.webViewLink ? String(entry.webViewLink) : undefined,
        folderPath: opts?._prefix || '',
      });
    }
  }

  return results;
}

export async function downloadDriveFileText(
  accessToken: string,
  fileId: string,
  mimeType: string,
  opts?: DriveRequestOptions
): Promise<string> {
  const fetchFn = getFetch(opts);
  const safeId = assertValidDriveId(fileId, 'file ID');

  let url: string;
  if (mimeType === SHEET_MIME) {
    url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      safeId
    )}/export?mimeType=text/csv`;
  } else if (mimeType === DOC_MIME) {
    url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      safeId
    )}/export?mimeType=text/plain`;
  } else {
    url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      safeId
    )}?alt=media&supportsAllDrives=true`;
  }

  const res = await fetchFn(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!res.ok) {
    await parseDriveResponseJson(res);
  }
  return await res.text();
}

const NON_BACKUP_JSON_NAME_RE =
  /^(package(-lock)?|tsconfig(\.[^.]+)?|jsconfig|manifest|vercel|firebase|components|eslint[^.]*|prettier[^.]*|renovate|biome)\.(json|webmanifest)$/i;

/**
 * Filters out repo/tooling config JSON files (like package-lock.json or tsconfig.json)
 * that may sit in a Drive-synced workspace root so Drive sync only considers actual backups.
 */
export function isLikelyNeonPalletsBackupFile(file: DriveFileEntry): boolean {
  if (!file || file.mimeType === FOLDER_MIME) return false;
  const name = String(file.name || '').trim();
  const isJson = file.mimeType === 'application/json' || name.toLowerCase().endsWith('.json');
  if (!isJson) return false;
  if (NON_BACKUP_JSON_NAME_RE.test(name)) return false;
  return true;
}

export async function findLatestDriveBackupEntry(
  accessToken: string,
  folderId: string,
  opts?: DriveRequestOptions
): Promise<DriveFileEntry | null> {
  const targetRoot = (folderId || '').trim() || DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID;
  const topFiles = await listDriveFolderFiles(accessToken, targetRoot, opts);

  const backupsFolder = topFiles.find(
    (f) => f.mimeType === FOLDER_MIME && f.name.toLowerCase() === 'backups'
  );

  let candidates: DriveFileEntry[] = [];
  if (backupsFolder) {
    const subFiles = await listDriveFolderFiles(accessToken, backupsFolder.id, opts);
    candidates = subFiles.filter(isLikelyNeonPalletsBackupFile);
  }

  if (candidates.length === 0) {
    candidates = topFiles.filter(isLikelyNeonPalletsBackupFile);
  }

  if (candidates.length === 0) {
    return null;
  }

  candidates.sort((a, b) => (b.modifiedTime || '').localeCompare(a.modifiedTime || ''));
  return candidates[0];
}

export async function downloadDriveBackupPayload(
  accessToken: string,
  entry: DriveFileEntry,
  opts?: DriveRequestOptions
): Promise<BackupPayload> {
  const rawText = await downloadDriveFileText(accessToken, entry.id, entry.mimeType, opts);
  const parsed = JSON.parse(rawText) as Partial<BackupPayload>;
  if (!parsed || !Array.isArray(parsed.pallets) || !Array.isArray(parsed.items)) {
    throw new DriveApiError({
      message: `Drive file "${entry.name}" is not a valid Neon Pallets backup JSON.`,
      code: 'API_ERROR',
    });
  }

  return {
    version: parsed.version || '1.2',
    exportDate: parsed.exportDate || entry.modifiedTime || new Date().toISOString(),
    summary: parsed.summary,
    pallets: parsed.pallets,
    items: parsed.items,
    auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
    salesLedger: Array.isArray(parsed.salesLedger) ? parsed.salesLedger : [],
    mileageLogs: Array.isArray(parsed.mileageLogs) ? parsed.mileageLogs : [],
    salesAliases: parsed.salesAliases,
    stores: Array.isArray(parsed.stores) ? parsed.stores : [],
  };
}

export async function pullLatestBackupFromDrive(
  accessToken: string,
  folderId: string,
  opts?: DriveRequestOptions
): Promise<BackupPayload | null> {
  const latest = await findLatestDriveBackupEntry(accessToken, folderId, opts);
  if (!latest) return null;
  return downloadDriveBackupPayload(accessToken, latest, opts);
}

export type SmartSyncAction = 'push' | 'pull' | 'up_to_date' | 'conflict';

export interface SmartSyncDecisionInput {
  hasLocalData: boolean;
  lastLocalModifiedAt?: string | null;
  lastDriveSyncAt?: string | null;
  lastSyncedRemoteModifiedAt?: string | null;
  lastSyncedRemoteFileId?: string | null;
  remoteLatest: DriveFileEntry | null;
  skewMs?: number;
}

export interface SmartSyncDecision {
  action: SmartSyncAction;
  reason: string;
  localHasUnsyncedChanges: boolean;
  remoteHasNewerBackup: boolean;
}

function parseIsoMs(iso?: string | null): number {
  if (!iso) return 0;
  const ts = Date.parse(iso);
  return Number.isFinite(ts) ? ts : 0;
}

/**
 * Pure conflict-safe Smart Sync decision engine.
 * - Never silently overwrites when BOTH local and Drive changed since last sync -> returns `'conflict'`.
 * - Empty device with a Drive backup -> `'pull'`.
 * - Unsynced local edits with unchanged Drive -> `'push'`.
 * - Newer Drive backup with no unsynced local edits -> `'pull'`.
 * - Neither changed -> `'up_to_date'`.
 */
export function decideSmartSyncAction(input: SmartSyncDecisionInput): SmartSyncDecision {
  const skewMs = Math.max(0, input.skewMs ?? 2_000);
  const localModMs = parseIsoMs(input.lastLocalModifiedAt);
  const lastSyncMs = parseIsoMs(input.lastDriveSyncAt);
  const lastSyncedRemoteMs = parseIsoMs(input.lastSyncedRemoteModifiedAt);

  if (!input.remoteLatest) {
    if (input.hasLocalData) {
      return {
        action: 'push',
        reason: 'No backup exists in Google Drive yet — uploading this device.',
        localHasUnsyncedChanges: true,
        remoteHasNewerBackup: false,
      };
    }
    return {
      action: 'up_to_date',
      reason: 'Local storage and Google Drive are both empty.',
      localHasUnsyncedChanges: false,
      remoteHasNewerBackup: false,
    };
  }

  // Empty local device (e.g. fresh phone setup) always pulls from Drive safely
  if (!input.hasLocalData) {
    return {
      action: 'pull',
      reason: `This device has no local data — pulling "${input.remoteLatest.name}" from Drive.`,
      localHasUnsyncedChanges: false,
      remoteHasNewerBackup: true,
    };
  }

  const localHasUnsyncedChanges =
    localModMs > 0
      ? lastSyncMs === 0 || localModMs > lastSyncMs + skewMs
      : lastSyncMs === 0;

  const remoteModMs = parseIsoMs(input.remoteLatest.modifiedTime);
  const sameFileAsLastSync = Boolean(
    input.lastSyncedRemoteFileId && input.remoteLatest.id === input.lastSyncedRemoteFileId
  );

  let remoteHasNewerBackup = false;
  if (sameFileAsLastSync) {
    remoteHasNewerBackup =
      lastSyncedRemoteMs > 0 && remoteModMs > lastSyncedRemoteMs + skewMs;
  } else if (lastSyncedRemoteMs === 0 && lastSyncMs === 0) {
    // Device has local data AND never synced with Drive yet, while Drive already has a backup
    remoteHasNewerBackup = true;
  } else {
    const baselineMs = Math.max(lastSyncedRemoteMs, lastSyncMs);
    remoteHasNewerBackup = remoteModMs > baselineMs + skewMs;
  }

  if (localHasUnsyncedChanges && remoteHasNewerBackup) {
    return {
      action: 'conflict',
      reason:
        'Both this device and Google Drive have changes since your last sync. Choose which copy to keep (a safety snapshot is always saved first).',
      localHasUnsyncedChanges: true,
      remoteHasNewerBackup: true,
    };
  }

  if (localHasUnsyncedChanges) {
    return {
      action: 'push',
      reason: 'This device has newer local changes — pushing backup to Google Drive.',
      localHasUnsyncedChanges: true,
      remoteHasNewerBackup: false,
    };
  }

  if (remoteHasNewerBackup) {
    return {
      action: 'pull',
      reason: `Google Drive has a newer backup ("${input.remoteLatest.name}") — pulling down.`,
      localHasUnsyncedChanges: false,
      remoteHasNewerBackup: true,
    };
  }

  return {
    action: 'up_to_date',
    reason: 'This device is already up to date with Google Drive.',
    localHasUnsyncedChanges: false,
    remoteHasNewerBackup: false,
  };
}
