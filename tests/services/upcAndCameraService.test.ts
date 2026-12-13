import { describe, it, expect, vi } from 'vitest';
import { lookupBarcodeProduct } from '../../src/services/upcLookupService';
import {
  startRearCamera,
  changeCameraZoomLevel,
  supportsStreamTorch,
  setStreamTorch,
  stopMediaStream,
  classifyCameraError,
  readImageFileToBase64,
} from '../../src/services/cameraService';
import type { PalletItem } from '../../src/types';

const sampleInventory: PalletItem[] = [
  {
    id: 'itm-1',
    palletId: 'pal-1',
    sku: '2953-20',
    modelNumber: '2953-20',
    name: 'Milwaukee M18 Impact Driver',
    description: 'UPC 045242637812 brushless impact driver',
    msrp: 149,
    costBasis: 40,
    resaleValue: 119,
    soldPrice: null,
    status: 'Active',
    imageUrl: '',
    driveFileId: null,
    dateAdded: '2026-11-01',
    dateUpdated: '2026-11-01',
    fleaMarketNotes: 'UPC 045242637812',
    boothNumber: '713-CRA',
    auditNotes: '',
    ebayListing: '',
    facebookListing: '',
    quantity: 1,
  },
];

describe('upcLookupService', () => {
  it('matches local inventory offline without calling fetch or Gemini', async () => {
    const fetchSpy = vi.fn();
    const res = await lookupBarcodeProduct('045242637812', sampleInventory, {
      isOnline: () => false,
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });

    expect(res.found).toBe(true);
    expect(res.source).toBe('local');
    expect(res.item?.id).toBe('itm-1');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('returns external upcitemdb match when numeric UPC succeeds', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          items: [
            {
              title: '20V MAX Cordless Drill Driver',
              brand: 'DeWalt',
              model: 'DCD771C2',
              description: 'Compact drill kit',
              highest_recorded_price: 159,
              images: ['https://example.com/drill.jpg'],
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const res = await lookupBarcodeProduct('885911303156', [], {
      isOnline: () => true,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(res.found).toBe(true);
    expect(res.source).toBe('upcitemdb');
    expect(res.name).toContain('DeWalt');
    expect(res.msrp).toBe(159);
    expect(res.resaleValue).toBeCloseTo(127.2, 1);
  });

  it('silently catches CORS/network error on upcitemdb and falls back to Gemini when API key present, else manual', async () => {
    const corsErrorFetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch (CORS blocked)');
    });

    // Without API key -> manual fallback, zero unhandled throws
    const manualRes = await lookupBarcodeProduct('885911303156', [], {
      isOnline: () => true,
      fetchImpl: corsErrorFetch as unknown as typeof fetch,
    });
    expect(manualRes.found).toBe(false);
    expect(manualRes.source).toBe('manual');

    // With API key -> Gemini fallback
    const gemRes = await lookupBarcodeProduct('885911303156', [], {
      isOnline: () => true,
      apiKey: 'test-key',
      fetchImpl: corsErrorFetch as unknown as typeof fetch,
      clientFactory: () => ({
        models: {
          generateContent: async () => ({
            text: JSON.stringify({
              name: 'DeWalt DCD771C2 Drill Kit',
              sku: 'DCD771C2',
              description: '20V Max Drill Kit',
              msrp: 159,
              resaleValue: 127.2,
              fleaMarketNotes: 'Popular kit',
            }),
          }),
        },
      }),
    });
    expect(gemRes.found).toBe(true);
    expect(gemRes.source).toBe('gemini');
    expect(gemRes.name).toBe('DeWalt DCD771C2 Drill Kit');
  });

  it('aborts slow external UPC requests within <= 2000ms and falls back cleanly', async () => {
    const slowFetch = vi.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          });
        })
    );

    const start = Date.now();
    const res = await lookupBarcodeProduct('012345678905', [], {
      isOnline: () => true,
      upcTimeoutMs: 150,
      fetchImpl: slowFetch as unknown as typeof fetch,
    });
    const elapsed = Date.now() - start;

    expect(elapsed).toBeLessThan(1500);
    expect(res.found).toBe(false);
    expect(res.source).toBe('manual');
  });

  it('falls back to manual when Gemini barcode lookup returns empty JSON {}', async () => {
    const corsErrorFetch = vi.fn(async () => {
      throw new TypeError('CORS blocked');
    });
    const res = await lookupBarcodeProduct('012345678905', [], {
      isOnline: () => true,
      apiKey: 'test-key',
      allowFallback: false,
      fetchImpl: corsErrorFetch as unknown as typeof fetch,
      clientFactory: () => ({
        models: {
          generateContent: async () => ({ text: '{}' }),
        },
      }),
    });

    expect(res.found).toBe(false);
    expect(res.source).toBe('manual');
  });
});

describe('cameraService', () => {
  it('classifies permission, missing camera, in-use, and unsupported errors cleanly', () => {
    expect(classifyCameraError({ name: 'NotAllowedError' }).code).toBe('PERMISSION_DENIED');
    expect(classifyCameraError({ name: 'NotFoundError' }).code).toBe('NO_CAMERA');
    expect(classifyCameraError({ name: 'NotReadableError' }).code).toBe('IN_USE');
    expect(classifyCameraError({ name: 'SecurityError' }).code).toBe('UNSUPPORTED');
  });

  it('starts rear camera, checks torch/zoom capabilities, toggles torch, and stops stream', async () => {
    const applyConstraints = vi.fn(async () => {});
    const stop = vi.fn();
    const fakeTrack = {
      getCapabilities: () => ({
        torch: true,
        zoom: { min: 1, max: 4 },
        focusMode: ['continuous'],
      }),
      getSettings: () => ({ zoom: 1, deviceId: 'rear-1' }),
      applyConstraints,
      stop,
    };
    const fakeStream = {
      getVideoTracks: () => [fakeTrack],
      getTracks: () => [fakeTrack],
    } as unknown as MediaStream;

    const result = await startRearCamera(1, {
      getUserMedia: vi.fn(async () => fakeStream),
      enumerateDevices: vi.fn(async () => []),
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.session.supportsTorch).toBe(true);
      expect(result.session.supportsHardwareZoom).toBe(true);
      expect(supportsStreamTorch(result.session.stream)).toBe(true);

      const torchOk = await setStreamTorch(result.session.stream, true);
      expect(torchOk).toBe(true);

      const zoomed = await changeCameraZoomLevel(result.session, 2);
      expect(zoomed.activeZoom).toBe(2);
      expect(zoomed.hardwareZoom).toBe(2);
      expect(zoomed.softwareScale).toBe(1);

      stopMediaStream(result.session.stream);
      expect(stop).toHaveBeenCalledTimes(1);
    }
  });

  it('returns UNSUPPORTED when navigator.mediaDevices is unavailable and supports file input fallback', async () => {
    const res = await startRearCamera(1, {} as unknown as MediaDevices);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('UNSUPPORTED');
    }

    const blob = new Blob(['fake-image-bytes'], { type: 'image/jpeg' });
    const fallback = await readImageFileToBase64(blob, { decodeTimeoutMs: 50 });
    expect(fallback.base64).toBeTruthy();
    expect(fallback.mimeType).toBe('image/jpeg');
  });
});
