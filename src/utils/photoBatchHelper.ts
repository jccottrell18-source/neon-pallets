export const MAX_MASS_PHOTO_UPLOAD = 100;
export const DEFAULT_PHOTO_BATCH_SIZE = 4;

export interface PhotoChunkResult<T> {
  batches: T[][];
  acceptedCount: number;
  droppedCount: number;
}

export interface PhotoBatchProgress {
  currentBatch: number;
  totalBatches: number;
  processedPhotos: number;
  totalPhotos: number;
  stagedItemsSoFar: number;
  failedBatches: number;
  statusText: string;
}

export interface BatchStepOutcome {
  itemsStaged: number;
  modelUsed?: string;
  errorMessage?: string;
  /** Stop remaining batches immediately (e.g., MISSING_API_KEY or OFFLINE). */
  fatal?: boolean;
}

export interface BatchedPhotoRunSummary {
  totalSelected: number;
  acceptedPhotos: number;
  droppedPhotos: number;
  processedPhotos: number;
  completedBatches: number;
  totalBatches: number;
  totalItemsStaged: number;
  failedBatches: number;
  cancelled: boolean;
  fatalError?: string;
  lastError?: string;
  lastModelUsed?: string;
}

/**
 * Splits an array of uploaded photos into sequential mobile-safe batches,
 * capped at `maxPhotos` (default 100) with `batchSize` photos per AI call (default 4).
 */
export function chunkPhotoFiles<T>(
  files: T[],
  options?: { maxPhotos?: number; batchSize?: number }
): PhotoChunkResult<T> {
  const maxPhotos = Math.max(1, Math.floor(options?.maxPhotos ?? MAX_MASS_PHOTO_UPLOAD));
  const batchSize = Math.max(1, Math.floor(options?.batchSize ?? DEFAULT_PHOTO_BATCH_SIZE));

  const safeFiles = Array.isArray(files) ? files : [];
  const accepted = safeFiles.slice(0, maxPhotos);
  const droppedCount = Math.max(0, safeFiles.length - accepted.length);

  const batches: T[][] = [];
  for (let i = 0; i < accepted.length; i += batchSize) {
    batches.push(accepted.slice(i, i + batchSize));
  }

  return {
    batches,
    acceptedCount: accepted.length,
    droppedCount,
  };
}

/**
 * Processes up to `maxPhotos` (default 100) photos sequentially in small batches
 * so phone browsers never OOM and already-processed batches stay safely staged
 * even if the user cancels early or a later batch hits a transient error.
 */
export async function runBatchedPhotoProcessor<TFile>(params: {
  files: TFile[];
  maxPhotos?: number;
  batchSize?: number;
  interBatchDelayMs?: number;
  shouldCancel?: () => boolean;
  onProgress?: (progress: PhotoBatchProgress) => void;
  processBatch: (
    batch: TFile[],
    meta: { batchIndex: number; totalBatches: number; startPhoto: number; endPhoto: number }
  ) => Promise<BatchStepOutcome>;
}): Promise<BatchedPhotoRunSummary> {
  const { batches, acceptedCount, droppedCount } = chunkPhotoFiles(params.files, {
    maxPhotos: params.maxPhotos,
    batchSize: params.batchSize,
  });

  const summary: BatchedPhotoRunSummary = {
    totalSelected: params.files.length,
    acceptedPhotos: acceptedCount,
    droppedPhotos: droppedCount,
    processedPhotos: 0,
    completedBatches: 0,
    totalBatches: batches.length,
    totalItemsStaged: 0,
    failedBatches: 0,
    cancelled: false,
  };

  if (batches.length === 0) {
    return summary;
  }

  const delayMs = Math.max(0, params.interBatchDelayMs ?? 0);
  let photoOffset = 0;

  for (let i = 0; i < batches.length; i++) {
    if (params.shouldCancel?.()) {
      summary.cancelled = true;
      break;
    }

    const batch = batches[i];
    const startPhoto = photoOffset + 1;
    const endPhoto = photoOffset + batch.length;

    params.onProgress?.({
      currentBatch: i + 1,
      totalBatches: batches.length,
      processedPhotos: photoOffset,
      totalPhotos: acceptedCount,
      stagedItemsSoFar: summary.totalItemsStaged,
      failedBatches: summary.failedBatches,
      statusText: `Analyzing photos ${startPhoto}–${endPhoto} of ${acceptedCount} (batch ${i + 1}/${batches.length})...`,
    });

    const outcome = await params.processBatch(batch, {
      batchIndex: i,
      totalBatches: batches.length,
      startPhoto,
      endPhoto,
    });

    photoOffset = endPhoto;
    summary.processedPhotos = photoOffset;
    summary.completedBatches = i + 1;
    summary.totalItemsStaged += Math.max(0, outcome.itemsStaged || 0);
    if (outcome.modelUsed) {
      summary.lastModelUsed = outcome.modelUsed;
    }

    if (outcome.errorMessage) {
      summary.failedBatches += 1;
      summary.lastError = outcome.errorMessage;
      if (outcome.fatal) {
        summary.fatalError = outcome.errorMessage;
        break;
      }
    }

    params.onProgress?.({
      currentBatch: i + 1,
      totalBatches: batches.length,
      processedPhotos: photoOffset,
      totalPhotos: acceptedCount,
      stagedItemsSoFar: summary.totalItemsStaged,
      failedBatches: summary.failedBatches,
      statusText: `Completed ${photoOffset}/${acceptedCount} photo(s) · ${summary.totalItemsStaged} item(s) staged`,
    });

    if (delayMs > 0 && i < batches.length - 1 && !params.shouldCancel?.()) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  return summary;
}
