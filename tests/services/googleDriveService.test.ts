import { describe, it, expect, vi } from 'vitest';
import {
  DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID,
  DRIVE_DEFAULT_SCOPES,
  DRIVE_FULL_SCOPE,
  DriveApiError,
  buildDriveBackupPayload,
  decideSmartSyncAction,
  downloadDriveFileText,
  ensureDriveSubfolder,
  isDriveTokenExpired,
  isLikelyNeonPalletsBackupFile,
  listDriveFolderFiles,
  pullLatestBackupFromDrive,
  pushBackupToDrive,
  requestDriveAccessToken,
  uploadFileToDriveSubfolder,
} from '../../src/services/googleDriveService';
import type { Pallet, PalletItem } from '../../src/types';

const samplePallets: Pallet[] = [
  {
    id: 'pal-1',
    name: 'Milwaukee Tools',
    purchaseCost: 1600,
    merchandisePrice: 1400,
    buyersPremium: 150,
    inboundFreight: 50,
    otherLandedFees: 0,
    boothNumber: '713-CRA',
    sheetId: null,
  },
];

const sampleItems: PalletItem[] = [
  {
    id: 'itm-1',
    palletId: 'pal-1',
    sku: '2953-20',
    name: 'Milwaukee M18 Impact',
    description: 'Impact driver',
    msrp: 149,
    costBasis: 60,
    resaleValue: 119,
    soldPrice: null,
    status: 'Active',
    imageUrl: '',
    driveFileId: null,
    dateAdded: '2026-12-01',
    dateUpdated: '2026-12-01',
    fleaMarketNotes: '',
    boothNumber: '713-CRA',
    auditNotes: '',
    ebayListing: '',
    facebookListing: '',
    quantity: 2,
  },
];

describe('googleDriveService', () => {
  it('targets default Neon Pallets Drive folder ID 1vpNEIt4_sjdDCcC3RGMzhEqKEiR3udct', () => {
    expect(DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID).toBe('1vpNEIt4_sjdDCcC3RGMzhEqKEiR3udct');
  });

  it('requests GIS token with default scopes or fullDriveScope and tracks expiresAt', async () => {
    const capturedConfigs: Array<{ scope: string }> = [];
    const fakeNow = 1_700_000_000_000;

    const token1 = await requestDriveAccessToken('client-id-123', {
      now: () => fakeNow,
      googleAccountsOverride: {
        initTokenClient: (cfg) => {
          capturedConfigs.push({ scope: cfg.scope });
          return {
            requestAccessToken: () =>
              cfg.callback({ access_token: 'tok-abc', expires_in: 3600 }),
          };
        },
      },
    });

    expect(capturedConfigs[0].scope).toBe(DRIVE_DEFAULT_SCOPES);
    expect(token1.accessToken).toBe('tok-abc');
    expect(token1.expiresAt).toBe(fakeNow + 3600 * 1000);
    expect(isDriveTokenExpired(token1.expiresAt, () => fakeNow + 1000)).toBe(false);
    expect(isDriveTokenExpired(token1.expiresAt, () => fakeNow + 3600 * 1000)).toBe(true);

    const token2 = await requestDriveAccessToken('client-id-123', {
      fullDriveScope: true,
      now: () => fakeNow,
      googleAccountsOverride: {
        initTokenClient: (cfg) => {
          capturedConfigs.push({ scope: cfg.scope });
          return {
            requestAccessToken: () =>
              cfg.callback({ access_token: 'tok-full', expires_in: 3600 }),
          };
        },
      },
    });
    expect(capturedConfigs[1].scope).toBe(DRIVE_FULL_SCOPE);
    expect(token2.accessToken).toBe('tok-full');
  });

  it('reuses existing non-trashed subfolder in ensureDriveSubfolder without creating duplicates', async () => {
    const calls: Array<{ url: string; method: string }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method || 'GET' });
      return new Response(
        JSON.stringify({ files: [{ id: 'existing-backups-id', name: 'Backups' }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const folderId = await ensureDriveSubfolder(
      'tok-1',
      DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID,
      'Backups',
      { fetchImpl: fetchMock as unknown as typeof fetch }
    );

    expect(folderId).toBe('existing-backups-id');
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('GET');
    expect(decodeURIComponent(calls[0].url)).toContain(
      `'${DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID}' in parents and name = 'Backups'`
    );
    expect(decodeURIComponent(calls[0].url)).toContain('trashed = false');
  });

  it('creates subfolder only when none exists and uploads multipart backup to Backups/', async () => {
    const calls: Array<{ url: string; method: string; bodyText?: string }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      let bodyText: string | undefined;
      if (init?.body instanceof Blob) {
        bodyText = await init.body.text();
      } else if (typeof init?.body === 'string') {
        bodyText = init.body;
      }
      calls.push({ url, method, bodyText });

      if (method === 'POST' && url.includes('upload/drive/v3/files')) {
        return new Response(
          JSON.stringify({
            id: 'uploaded-backup-1',
            name: 'neon_pallets_backup.json',
            webViewLink: 'https://drive.google.com/file/d/uploaded-backup-1/view',
          }),
          { status: 200 }
        );
      }
      if (method === 'GET' && url.includes('drive/v3/files?q=')) {
        return new Response(JSON.stringify({ files: [] }), { status: 200 });
      }
      if (method === 'POST' && url.includes('drive/v3/files')) {
        return new Response(JSON.stringify({ id: 'new-backups-folder-id', name: 'Backups' }), {
          status: 200,
        });
      }
      return new Response('{}', { status: 404 });
    });

    const payload = buildDriveBackupPayload({
      pallets: samplePallets,
      items: sampleItems,
      auditLogs: [],
      salesLedger: [],
      mileageLogs: [],
    });

    expect(payload.summary?.activeUnits).toBe(2);
    expect(payload.summary?.palletCount).toBe(1);

    const res = await pushBackupToDrive(
      'tok-1',
      DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID,
      payload,
      { fetchImpl: fetchMock as unknown as typeof fetch }
    );

    expect(res.fileId).toBe('uploaded-backup-1');
    expect(res.fallbackUsed).toBe(false);
    expect(res.usedFolderId).toBe('new-backups-folder-id');
    expect(calls[1].bodyText).toContain(DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID);
    expect(calls[2].bodyText).toContain('new-backups-folder-id');
    expect(calls[2].bodyText).toContain('Milwaukee M18 Impact');
  });

  it('handles 403/404 restricted drive.file scope by falling back to app-owned Neon Pallets folder with guidance', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      const decodedUrl = decodeURIComponent(url);

      // Direct targeting of pre-existing folder 1vpNEIt4... returns 404 under drive.file scope
      if (decodedUrl.includes(DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID)) {
        return new Response(JSON.stringify({ error: { message: 'File not found' } }), {
          status: 404,
        });
      }
      // App-owned Neon Pallets root search
      if (method === 'GET' && decodedUrl.includes("name = 'Neon Pallets'")) {
        return new Response(JSON.stringify({ files: [{ id: 'app-root-id', name: 'Neon Pallets' }] }), {
          status: 200,
        });
      }
      // Subfolder search inside app-owned root
      if (method === 'GET' && decodedUrl.includes("'app-root-id' in parents")) {
        return new Response(
          JSON.stringify({ files: [{ id: 'app-statements-id', name: 'Trader Bucks Statements' }] }),
          { status: 200 }
        );
      }
      if (method === 'POST' && url.includes('upload/drive/v3/files')) {
        return new Response(
          JSON.stringify({ id: 'csv-1', name: 'october.csv', webViewLink: 'https://drive/csv-1' }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 500 });
    });

    const uploadRes = await uploadFileToDriveSubfolder(
      'tok-1',
      DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID,
      'Trader Bucks Statements',
      new Blob(['Date,Type,Description\n'], { type: 'text/csv' }),
      'october.csv',
      'text/csv',
      { fetchImpl: fetchMock as unknown as typeof fetch }
    );

    expect(uploadRes.fallbackUsed).toBe(true);
    expect(uploadRes.id).toBe('csv-1');
    expect(uploadRes.guidance).toContain('Full Drive Access');
  });

  it('signals requiresReauth on HTTP 401 across Drive operations', async () => {
    const fetch401 = vi.fn(async () =>
      new Response(JSON.stringify({ error: { message: 'Invalid Credentials' } }), {
        status: 401,
      })
    );

    await expect(
      listDriveFolderFiles('expired-tok', DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID, {
        fetchImpl: fetch401 as unknown as typeof fetch,
      })
    ).rejects.toMatchObject({
      name: 'DriveApiError',
      status: 401,
      code: 'UNAUTHORIZED',
      requiresReauth: true,
    } satisfies Partial<DriveApiError>);
  });

  it('pulls latest JSON backup from Backups/ subfolder and exports Google Sheets as CSV', async () => {
    const backupJson = JSON.stringify({
      version: '1.2',
      exportDate: '2026-12-09T01:52:00Z',
      pallets: samplePallets,
      items: sampleItems,
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = decodeURIComponent(String(input));
      if (url.includes(`'${DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID}' in parents`)) {
        return new Response(
          JSON.stringify({
            files: [
              {
                id: 'sub-backups',
                name: 'Backups',
                mimeType: 'application/vnd.google-apps.folder',
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes("'sub-backups' in parents")) {
        return new Response(
          JSON.stringify({
            files: [
              {
                id: 'old-bkp',
                name: 'older.json',
                mimeType: 'application/json',
                modifiedTime: '2026-12-01T00:00:00Z',
              },
              {
                id: 'new-bkp',
                name: 'newer.json',
                mimeType: 'application/json',
                modifiedTime: '2026-12-09T01:52:00Z',
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('files/new-bkp?alt=media')) {
        return new Response(backupJson, { status: 200 });
      }
      if (url.includes('files/sheet-99/export?mimeType=text/csv')) {
        return new Response('Date,Type,Description\n2026-11-01,Item Sale,Drill\n', {
          status: 200,
        });
      }
      return new Response('{}', { status: 404 });
    });

    const pulled = await pullLatestBackupFromDrive(
      'tok-1',
      DEFAULT_NEON_PALLETS_DRIVE_FOLDER_ID,
      { fetchImpl: fetchMock as unknown as typeof fetch }
    );

    expect(pulled).not.toBeNull();
    expect(pulled?.pallets).toHaveLength(1);
    expect(pulled?.items).toHaveLength(1);

    const sheetCsv = await downloadDriveFileText(
      'tok-1',
      'sheet-99',
      'application/vnd.google-apps.spreadsheet',
      { fetchImpl: fetchMock as unknown as typeof fetch }
    );
    expect(sheetCsv).toContain('Date,Type,Description');
  });

  it('ignores repo config JSON files like package-lock.json when locating Drive backups', () => {
    expect(
      isLikelyNeonPalletsBackupFile({
        id: '1',
        name: 'package-lock.json',
        mimeType: 'application/json',
      })
    ).toBe(false);
    expect(
      isLikelyNeonPalletsBackupFile({
        id: '2',
        name: 'package.json',
        mimeType: 'application/json',
      })
    ).toBe(false);
    expect(
      isLikelyNeonPalletsBackupFile({
        id: '3',
        name: 'tsconfig.json',
        mimeType: 'application/json',
      })
    ).toBe(false);
    expect(
      isLikelyNeonPalletsBackupFile({
        id: '4',
        name: 'neon_pallets_backup_2026-12-13T12-00_551active_80sold.json',
        mimeType: 'application/json',
      })
    ).toBe(true);
    expect(
      isLikelyNeonPalletsBackupFile({
        id: '5',
        name: 'wholesale_inventory_backup_2026-12-09T01-52_551active_80sold.json',
        mimeType: 'application/json',
      })
    ).toBe(true);
  });

  it('decideSmartSyncAction pushes, pulls, reports up_to_date, and flags conflicts without silent overwrites', () => {
    const remoteFile = {
      id: 'bkp-2',
      name: 'neon_pallets_backup_2026-12-13T12-00.json',
      mimeType: 'application/json',
      modifiedTime: '2026-12-13T12:00:00Z',
    };

    // 1. Empty fresh phone pulls cleanly from Drive
    expect(
      decideSmartSyncAction({
        hasLocalData: false,
        remoteLatest: remoteFile,
      }).action
    ).toBe('pull');

    // 2. Local data with no Drive backup yet pushes cleanly
    expect(
      decideSmartSyncAction({
        hasLocalData: true,
        lastLocalModifiedAt: '2026-12-13T11:00:00Z',
        remoteLatest: null,
      }).action
    ).toBe('push');

    // 3. Local edited after last sync while Drive stayed on last synced file -> push
    expect(
      decideSmartSyncAction({
        hasLocalData: true,
        lastLocalModifiedAt: '2026-12-13T12:15:00Z',
        lastDriveSyncAt: '2026-12-13T12:00:05Z',
        lastSyncedRemoteModifiedAt: '2026-12-13T12:00:00Z',
        lastSyncedRemoteFileId: 'bkp-2',
        remoteLatest: remoteFile,
      }).action
    ).toBe('push');

    // 4. Other device pushed newer backup while this device has no unsynced edits -> pull
    expect(
      decideSmartSyncAction({
        hasLocalData: true,
        lastLocalModifiedAt: '2026-12-13T11:00:00Z',
        lastDriveSyncAt: '2026-12-13T11:30:00Z',
        lastSyncedRemoteModifiedAt: '2026-12-13T11:29:00Z',
        lastSyncedRemoteFileId: 'bkp-1',
        remoteLatest: remoteFile,
      }).action
    ).toBe('pull');

    // 5. Neither side changed since last sync -> up_to_date
    expect(
      decideSmartSyncAction({
        hasLocalData: true,
        lastLocalModifiedAt: '2026-12-13T11:55:00Z',
        lastDriveSyncAt: '2026-12-13T12:00:05Z',
        lastSyncedRemoteModifiedAt: '2026-12-13T12:00:00Z',
        lastSyncedRemoteFileId: 'bkp-2',
        remoteLatest: remoteFile,
      }).action
    ).toBe('up_to_date');

    // 6. BOTH devices edited separately since last sync -> conflict (zero silent overwrites!)
    expect(
      decideSmartSyncAction({
        hasLocalData: true,
        lastLocalModifiedAt: '2026-12-13T12:10:00Z',
        lastDriveSyncAt: '2026-12-13T11:30:00Z',
        lastSyncedRemoteModifiedAt: '2026-12-13T11:29:00Z',
        lastSyncedRemoteFileId: 'bkp-1',
        remoteLatest: remoteFile,
      }).action
    ).toBe('conflict');
  });
});
