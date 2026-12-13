import { describe, it, expect } from 'vitest';
import {
  chunkPhotoFiles,
  DEFAULT_PHOTO_BATCH_SIZE,
  MAX_MASS_PHOTO_UPLOAD,
  runBatchedPhotoProcessor,
  type PhotoBatchProgress,
} from '../../src/utils/photoBatchHelper';

describe('photoBatchHelper', () => {
  it('supports up to 100 photos and chunks sequentially in batches of 4 by default', () => {
    expect(MAX_MASS_PHOTO_UPLOAD).toBe(100);
    expect(DEFAULT_PHOTO_BATCH_SIZE).toBe(4);

    const photos = Array.from({ length: 100 }, (_, i) => `photo-${i + 1}.jpg`);
    const chunked = chunkPhotoFiles(photos);
    expect(chunked.acceptedCount).toBe(100);
    expect(chunked.droppedCount).toBe(0);
    expect(chunked.batches).toHaveLength(25);
    expect(chunked.batches[0]).toEqual(['photo-1.jpg', 'photo-2.jpg', 'photo-3.jpg', 'photo-4.jpg']);
    expect(chunked.batches[24]).toEqual([
      'photo-97.jpg',
      'photo-98.jpg',
      'photo-99.jpg',
      'photo-100.jpg',
    ]);
  });

  it('caps selections over 100 photos and reports dropped count cleanly', () => {
    const photos = Array.from({ length: 112 }, (_, i) => `p-${i + 1}.jpg`);
    const chunked = chunkPhotoFiles(photos);
    expect(chunked.acceptedCount).toBe(100);
    expect(chunked.droppedCount).toBe(12);
    expect(chunked.batches).toHaveLength(25);
  });

  it('streams progress updates across 100 photos and preserves staged items on partial batch error', async () => {
    const photos = Array.from({ length: 10 }, (_, i) => `img-${i + 1}.jpg`);
    const progressEvents: PhotoBatchProgress[] = [];

    const summary = await runBatchedPhotoProcessor({
      files: photos,
      batchSize: 4,
      onProgress: (p) => progressEvents.push(p),
      processBatch: async (batch, meta) => {
        if (meta.batchIndex === 1) {
          return { itemsStaged: 0, errorMessage: 'Blurry batch skipped' };
        }
        return { itemsStaged: batch.length, modelUsed: 'gemini-3.6-flash' };
      },
    });

    expect(summary.acceptedPhotos).toBe(10);
    expect(summary.processedPhotos).toBe(10);
    expect(summary.totalBatches).toBe(3);
    expect(summary.completedBatches).toBe(3);
    expect(summary.failedBatches).toBe(1);
    expect(summary.totalItemsStaged).toBe(6); // batch 1 (4) + batch 3 (2)
    expect(summary.cancelled).toBe(false);
    expect(summary.lastModelUsed).toBe('gemini-3.6-flash');
    expect(progressEvents.length).toBeGreaterThanOrEqual(6);
    expect(progressEvents[progressEvents.length - 1].processedPhotos).toBe(10);
  });

  it('stops cleanly on user cancel or fatal error (MISSING_API_KEY / OFFLINE) while keeping earlier batches', async () => {
    const photos = Array.from({ length: 12 }, (_, i) => `img-${i + 1}.jpg`);
    let cancelAfterFirst = false;

    const cancelledSummary = await runBatchedPhotoProcessor({
      files: photos,
      batchSize: 4,
      shouldCancel: () => cancelAfterFirst,
      processBatch: async (batch) => {
        cancelAfterFirst = true;
        return { itemsStaged: batch.length, modelUsed: 'gemini-3.6-flash' };
      },
    });

    expect(cancelledSummary.cancelled).toBe(true);
    expect(cancelledSummary.completedBatches).toBe(1);
    expect(cancelledSummary.processedPhotos).toBe(4);
    expect(cancelledSummary.totalItemsStaged).toBe(4);

    let fatalCalls = 0;
    const fatalSummary = await runBatchedPhotoProcessor({
      files: photos,
      batchSize: 4,
      processBatch: async () => {
        fatalCalls += 1;
        return {
          itemsStaged: 0,
          errorMessage: 'Add a free Gemini API key in Settings to enable AI lookup.',
          fatal: true,
        };
      },
    });

    expect(fatalCalls).toBe(1);
    expect(fatalSummary.fatalError).toMatch(/API key/i);
    expect(fatalSummary.completedBatches).toBe(1);
  });
});
