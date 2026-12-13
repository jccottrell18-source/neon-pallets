import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Barcode,
  Camera,
  Check,
  Download,
  FileSpreadsheet,
  FileText,
  Flashlight,
  Layers,
  Loader2,
  Minus,
  Plus,
  ScanLine,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Video,
  VideoOff,
} from 'lucide-react';
import {
  captureVideoFrameAsJpeg,
  changeCameraZoomLevel,
  setStreamTorch,
  startRearCamera,
  stopMediaStream,
  type CameraSession,
} from '../../services/cameraService';
import {
  analyzeManifestImages,
  analyzeManifestText,
  analyzeProductImage,
  type GeminiParsedItem,
} from '../../services/geminiService';
import { extractPdfTextAndPages } from '../../utils/pdfDocumentHelper';
import { lookupBarcodeProduct } from '../../services/upcLookupService';
import { useInventory } from '../../state/InventoryContext';
import type { IntakeArchiveMeta, Pallet, PalletItem } from '../../types';
import {
  cropItemFromGroupToPersistentDataUrl,
  decodeBarcodeFromVideoFrame,
  evaluateVideoFrameForInventory,
} from '../../utils/barcodeDecoder';
import { calculateWeightedCosts, getPalletLandedCost } from '../../utils/costCalculator';
import {
  compressFileForIntakeSinglePass,
  getRenderableImageSrc,
  parseImageUrls,
} from '../../utils/imageUtils';
import {
  archiveIntakeHardCopy,
  buildArchiveFromCreatedItems,
  downloadArchivedIntakeCsv,
  downloadArchivedIntakeExcel,
  exportStagedItemsToExcel,
  fetchIntakeArchiveList,
} from '../../utils/intakeArchiveHelper';
import {
  consolidateStagedItemsList,
  mergeIncomingStagedItems,
  mergeNewIntakeItemsIntoExistingStock,
  type StagedGroupingItem,
} from '../../utils/itemGroupingHelper';
import {
  DEFAULT_PHOTO_BATCH_SIZE,
  MAX_MASS_PHOTO_UPLOAD,
  runBatchedPhotoProcessor,
  type PhotoBatchProgress,
} from '../../utils/photoBatchHelper';
import { formatBoothOptionLabel, normalizeBoothNumber } from '../../utils/storeDirectory';

export interface IntakeViewProps {
  initialPalletId?: string;
  onCommittedToPallet?: (palletId: string) => void;
}

interface StagedItem extends StagedGroupingItem {
  id: string;
  name: string;
  sku: string;
  modelNumber?: string;
  description: string;
  msrp: number;
  resaleValue: number;
  quantity: number;
  status: 'Active' | 'Damaged';
  condition: string;
  imageUrl: string;
  fleaMarketNotes: string;
}

type IntakeModeTab = 'manifest' | 'camera_ai' | 'barcode_manual' | 'archives';

function parseOfflineManifestFallback(raw: string): StagedItem[] {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];

  const rows: StagedItem[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i === 0 && /\b(name|description|title|item|sku|qty|msrp)\b/i.test(line) && !/\$\d/.test(line)) {
      continue;
    }
    const cols = line.split(/\t|,|\|/).map((c) => c.trim().replace(/^"|"$/g, ''));
    let name = cols[0] || '';
    let sku = '';
    let qty = 1;
    let msrp = 0;

    if (cols.length >= 2) {
      const nums = cols
        .map((c, idx) => ({ idx, val: Number(c.replace(/[$,]/g, '')), raw: c }))
        .filter((x) => x.raw !== '' && Number.isFinite(x.val));
      const priceMatch = cols.find((c) => /^\$?\d[\d,]*\.\d{2}$/.test(c));
      if (priceMatch) {
        msrp = Math.max(0, Number(priceMatch.replace(/[$,]/g, '')) || 0);
      } else if (nums.length > 0) {
        msrp = Math.max(0, nums[nums.length - 1].val);
      }
      const intQty = cols.find((c) => /^\d{1,3}$/.test(c));
      if (intQty) qty = Math.max(1, Number(intQty));
      const skuCol = cols.find((c) => /^[A-Za-z0-9-]{4,20}$/.test(c) && /\d/.test(c) && c !== intQty);
      if (skuCol) sku = skuCol;
      name =
        cols.find((c) => c.length >= 3 && c !== skuCol && !/^\$?\d[\d,.]*$/.test(c)) ||
        cols[0];
    }

    if (!name || name.length < 2) continue;
    rows.push({
      id: `stg-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 5)}`,
      name,
      sku: sku || `IN-${String(i + 1).padStart(3, '0')}`,
      description: '',
      msrp,
      resaleValue: Number((msrp * 0.8).toFixed(2)),
      quantity: qty,
      status: 'Active',
      condition: 'New',
      imageUrl: '',
      fleaMarketNotes: '',
    });
  }
  return rows;
}

export default function IntakeView({
  initialPalletId,
  onCommittedToPallet,
}: IntakeViewProps) {
  const { pallets, items, stores, settings, addPallet, upsertItems, upsertStore } =
    useInventory();

  const [modeTab, setModeTab] = useState<IntakeModeTab>('manifest');
  const [targetPalletId, setTargetPalletId] = useState<string>(
    () => initialPalletId || pallets[0]?.id || '__NEW__'
  );
  const [newPalletName, setNewPalletName] = useState('');
  const [newPalletCost, setNewPalletCost] = useState('');
  const [targetBooth, setTargetBooth] = useState<string>(
    () => settings.preferredBoothNumber || '713-CRA'
  );
  const [msrpPct, setMsrpPct] = useState<number>(80);
  const [groupWithExistingPalletStock, setGroupWithExistingPalletStock] = useState(true);

  const [stagedItems, setStagedItems] = useState<StagedItem[]>([]);
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [photoBatchProgress, setPhotoBatchProgress] = useState<PhotoBatchProgress | null>(null);
  const cancelPhotoBatchRef = useRef(false);

  // Mode 1: Manifest Text/File
  const [manifestText, setManifestText] = useState('');
  const manifestFileRef = useRef<HTMLInputElement | null>(null);

  // Mode 2 & 3: Live Camera + Photo AI + Barcode
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraSession, setCameraSession] = useState<CameraSession | null>(null);
  const [torchOn, setTorchOn] = useState(false);
  const [barcodeInput, setBarcodeInput] = useState('');
  const [manualName, setManualName] = useState('');
  const [manualSku, setManualSku] = useState('');
  const [manualMsrp, setManualMsrp] = useState('');
  const [manualQty, setManualQty] = useState('1');
  const [scanHint, setScanHint] = useState('Point rear camera at tools or barcodes');

  // Archives
  const [archives, setArchives] = useState<IntakeArchiveMeta[]>([]);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const decodeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const sampleCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const photoUploadRef = useRef<HTMLInputElement | null>(null);
  const sessionRef = useRef<CameraSession | null>(null);
  sessionRef.current = cameraSession;

  useEffect(() => {
    if (initialPalletId) setTargetPalletId(initialPalletId);
  }, [initialPalletId]);

  useEffect(() => {
    void fetchIntakeArchiveList().then(setArchives);
  }, []);

  const stopCamera = useCallback(() => {
    stopMediaStream(sessionRef.current?.stream);
    sessionRef.current = null;
    setCameraSession(null);
    setCameraActive(false);
    setTorchOn(false);
  }, []);

  useEffect(() => {
    return () => {
      stopMediaStream(sessionRef.current?.stream);
    };
  }, []);

  const startCamera = async () => {
    setNotice(null);
    const res = await startRearCamera(1);
    if (!res.ok) {
      setNotice({ tone: 'error', text: res.message });
      return;
    }
    sessionRef.current = res.session;
    setCameraSession(res.session);
    setCameraActive(true);
    setTimeout(() => {
      if (videoRef.current) {
        videoRef.current.srcObject = res.session.stream;
        void videoRef.current.play().catch(() => {});
      }
    }, 50);
  };

  // Live barcode polling loop while camera is active in barcode mode
  useEffect(() => {
    if (!cameraActive || modeTab !== 'barcode_manual') return;
    let cancelled = false;
    const timer = setInterval(async () => {
      if (cancelled || !videoRef.current || !decodeCanvasRef.current) return;
      const decoded = await decodeBarcodeFromVideoFrame(
        videoRef.current,
        decodeCanvasRef.current
      );
      if (decoded?.rawValue && !cancelled) {
        setBarcodeInput(decoded.rawValue);
        setScanHint(`Decoded ${decoded.format}: ${decoded.rawValue}`);
      }
    }, 450);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [cameraActive, modeTab]);

  // Live stability check for Tool Photo AI
  useEffect(() => {
    if (!cameraActive || modeTab !== 'camera_ai') return;
    const timer = setInterval(() => {
      if (!videoRef.current || !sampleCanvasRef.current) return;
      const evalRes = evaluateVideoFrameForInventory(
        videoRef.current,
        sampleCanvasRef.current,
        sessionRef.current?.softwareScale || 1
      );
      setScanHint(evalRes.hint);
    }, 600);
    return () => clearInterval(timer);
  }, [cameraActive, modeTab]);

  const stageIncomingItems = useCallback(
    (incoming: StagedItem[], sourceLabel: string) => {
      if (incoming.length === 0) return;
      setStagedItems((prev) => {
        const merged = mergeIncomingStagedItems(prev, incoming);
        return merged.items;
      });
      setNotice({
        tone: 'info',
        text: `Staged ${incoming.length} item(s) from ${sourceLabel}.`,
      });
    },
    []
  );

  const handleParseManifestText = async () => {
    const raw = manifestText.trim();
    if (!raw) return;
    setIsBusy(true);
    setNotice(null);
    try {
      if (settings.geminiApiKey.trim() && (typeof navigator === 'undefined' || navigator.onLine)) {
        const aiRes = await analyzeManifestText(raw, {
          apiKey: settings.geminiApiKey,
          model: settings.geminiModel,
        });
        if (aiRes.ok && aiRes.items.length > 0) {
          const mapped: StagedItem[] = aiRes.items.map((it, idx) => ({
            id: `stg-${Date.now()}-${idx}`,
            name: it.name,
            sku: it.sku || it.modelNumber || `AI-${idx + 1}`,
            modelNumber: it.modelNumber,
            description: it.description,
            msrp: it.msrp,
            resaleValue: Number(((it.msrp || 0) * (msrpPct / 100)).toFixed(2)) || it.resaleValue,
            quantity: it.quantity,
            status: it.status,
            condition: it.condition || (it.status === 'Damaged' ? 'Damaged' : 'New'),
            imageUrl: '',
            fleaMarketNotes: it.fleaMarketNotes,
          }));
          if (targetPalletId === '__NEW__' && aiRes.pallets.length > 0) {
            const firstPallet = aiRes.pallets[0];
            if (!newPalletName.trim() && firstPallet.palletName) {
              setNewPalletName(firstPallet.palletName);
            }
            if (!newPalletCost.trim() && firstPallet.palletCost > 0) {
              setNewPalletCost(String(firstPallet.palletCost));
            }
          }
          stageIncomingItems(mapped, `Gemini AI (${aiRes.modelUsed})`);
          return;
        }
      }

      const fallback = parseOfflineManifestFallback(raw);
      if (fallback.length === 0) {
        setNotice({
          tone: 'error',
          text: 'Could not parse manifest lines. Check formatting or configure Gemini API key in Settings.',
        });
        return;
      }
      stageIncomingItems(fallback, 'Offline CSV/Text Parser');
    } finally {
      setIsBusy(false);
    }
  };

  const handleManifestFileUpload = async (file: File | undefined) => {
    if (!file) return;
    setIsBusy(true);
    setNotice(null);
    try {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
        const XLSX = await import('xlsx');
        const buf = await file.arrayBuffer();
        const wb = XLSX.read(buf, { type: 'array' });
        const firstSheet = wb.SheetNames[0];
        if (firstSheet) {
          const csv = XLSX.utils.sheet_to_csv(wb.Sheets[firstSheet]);
          setManifestText(csv);
          setNotice({ tone: 'info', text: `Loaded "${file.name}". Click Parse Manifest to stage items.` });
        }
      } else if (lower.endsWith('.pdf') || file.type === 'application/pdf') {
        const extracted = await extractPdfTextAndPages(file, {
          maxTextPages: 25,
          maxImagePages: 10,
        });
        if (!extracted.isScannedImagePdf && extracted.extractedText.trim()) {
          setManifestText(extracted.extractedText);
          setNotice({
            tone: 'info',
            text: `Extracted text from ${extracted.pageCount} page(s) of "${file.name}". Click Parse Manifest to stage items (grouped into 1 pallet for this invoice).`,
          });
        } else if (extracted.pageImages.length > 0) {
          setNotice({
            tone: 'info',
            text: `Detected scanned image PDF (${extracted.pageCount} page(s)). Analyzing ${extracted.pageImages.length} page(s) with Gemini Vision...`,
          });
          const aiRes = await analyzeManifestImages(
            extracted.pageImages.map((p) => ({
              base64Data: p.base64Data,
              mimeType: p.mimeType,
            })),
            {
              apiKey: settings.geminiApiKey,
              model: settings.geminiModel,
              fileName: file.name,
              groupAsSinglePallet: true,
            }
          );
          if (!aiRes.ok) {
            setNotice({
              tone: 'error',
              text: `Scanned PDF detected (${extracted.pageCount} page(s)), but Gemini Vision failed: ${aiRes.message}`,
            });
            return;
          }
          if (aiRes.items.length === 0) {
            setNotice({
              tone: 'error',
              text: `No manifest line items were found in scanned PDF "${file.name}". Tip: for auction settlement receipts with lot totals, use Dashboard -> Buy / Add Pallet -> Scan Receipt / PDF (AI).`,
            });
            return;
          }
          const mapped: StagedItem[] = aiRes.items.map((it, idx) => ({
            id: `stg-pdf-${Date.now()}-${idx}`,
            name: it.name,
            sku: it.sku || it.modelNumber || `PDF-${idx + 1}`,
            modelNumber: it.modelNumber,
            description: it.description,
            msrp: it.msrp,
            resaleValue: Number(((it.msrp || 0) * (msrpPct / 100)).toFixed(2)) || it.resaleValue,
            quantity: it.quantity,
            status: it.status,
            condition: it.condition || (it.status === 'Damaged' ? 'Damaged' : 'New'),
            imageUrl: '',
            fleaMarketNotes: it.fleaMarketNotes,
          }));
          if (targetPalletId === '__NEW__' && aiRes.pallets.length > 0) {
            const firstPallet = aiRes.pallets[0];
            if (!newPalletName.trim() && firstPallet.palletName) {
              setNewPalletName(firstPallet.palletName);
            }
            if (!newPalletCost.trim() && firstPallet.palletCost > 0) {
              setNewPalletCost(String(firstPallet.palletCost));
            }
          }
          stageIncomingItems(
            mapped,
            `Scanned PDF (${extracted.pageImages.length}/${extracted.pageCount} pages, ${aiRes.modelUsed})`
          );
        } else {
          setNotice({
            tone: 'error',
            text: `Could not extract text or page images from "${file.name}".`,
          });
        }
      } else if (file.type.startsWith('image/')) {
        await handleAnalyzeToolPhotos([file]);
      } else {
        const text = await file.text();
        setManifestText(text);
        setNotice({ tone: 'info', text: `Loaded "${file.name}". Click Parse Manifest to stage items.` });
      }
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to read manifest file.',
      });
    } finally {
      setIsBusy(false);
    }
  };

  const handleAnalyzeToolPhotos = async (files: File[]): Promise<void> => {
    if (files.length === 0) return;
    setIsBusy(true);
    setNotice(null);
    cancelPhotoBatchRef.current = false;

    try {
      const summary = await runBatchedPhotoProcessor({
        files,
        maxPhotos: MAX_MASS_PHOTO_UPLOAD,
        batchSize: DEFAULT_PHOTO_BATCH_SIZE,
        interBatchDelayMs: files.length > DEFAULT_PHOTO_BATCH_SIZE ? 350 : 0,
        shouldCancel: () => cancelPhotoBatchRef.current,
        onProgress: (progress) => setPhotoBatchProgress(progress),
        processBatch: async (batch, meta) => {
          const compressed = await Promise.all(
            batch.map((f) => compressFileForIntakeSinglePass(f))
          );
          const res = await analyzeProductImage(
            compressed.map((c) => ({ base64Data: c.aiBase64Data, mimeType: c.mimeType })),
            {
              apiKey: settings.geminiApiKey,
              model: settings.geminiModel,
              isToolPhotoScan: true,
            }
          );

          if (!res.ok) {
            return {
              itemsStaged: 0,
              errorMessage: res.message,
              fatal: res.code === 'MISSING_API_KEY' || res.code === 'OFFLINE',
            };
          }

          if (!res.hasValidInventory || res.items.length === 0) {
            return {
              itemsStaged: 0,
              modelUsed: res.modelUsed,
              errorMessage:
                res.rejectionReason ||
                `No sellable tools detected in photos ${meta.startPhoto}–${meta.endPhoto}.`,
            };
          }

          const mapped: StagedItem[] = [];
          for (let i = 0; i < res.items.length; i++) {
            const g: GeminiParsedItem = res.items[i];
            const srcIdx =
              g.sourceImageIndex !== undefined && compressed[g.sourceImageIndex]
                ? g.sourceImageIndex
                : 0;
            const srcPhoto = compressed[srcIdx]?.persistentDataUrl || '';
            let itemPhoto = srcPhoto;
            if (g.box2d && srcPhoto) {
              const cropped = await cropItemFromGroupToPersistentDataUrl(srcPhoto, g.box2d);
              if (cropped) itemPhoto = cropped;
            }

            mapped.push({
              id: `stg-ai-${Date.now()}-${meta.batchIndex}-${i}`,
              name: g.name,
              sku: g.sku || g.modelNumber || `TOOL-${meta.startPhoto + i}`,
              modelNumber: g.modelNumber,
              description: g.description,
              msrp: g.msrp,
              resaleValue:
                Number(((g.msrp || 0) * (msrpPct / 100)).toFixed(2)) || g.resaleValue,
              quantity: g.quantity,
              status: g.status,
              condition: g.condition || (g.status === 'Damaged' ? 'Damaged' : 'New'),
              imageUrl: itemPhoto,
              fleaMarketNotes: g.fleaMarketNotes,
            });
          }

          // Stream items into Staging Queue after every batch so progress is preserved live
          setStagedItems((prev) => mergeIncomingStagedItems(prev, mapped).items);

          return {
            itemsStaged: mapped.length,
            modelUsed: res.modelUsed,
          };
        },
      });

      if (summary.fatalError) {
        setNotice({ tone: 'error', text: summary.fatalError });
        return;
      }

      const notes: string[] = [];
      if (summary.droppedPhotos > 0) {
        notes.push(`capped at ${MAX_MASS_PHOTO_UPLOAD} (${summary.droppedPhotos} extra skipped)`);
      }
      if (summary.cancelled) {
        notes.push('stopped early — staged items kept');
      }
      if (summary.failedBatches > 0 && summary.totalItemsStaged > 0) {
        notes.push(`${summary.failedBatches} batch(es) skipped/empty`);
      }

      if (summary.totalItemsStaged === 0) {
        setNotice({
          tone: 'error',
          text:
            summary.lastError ||
            `No sellable tools or merchandise detected across ${summary.processedPhotos} photo(s).`,
        });
      } else {
        const suffix = notes.length > 0 ? ` (${notes.join('; ')})` : '';
        const modelTag = summary.lastModelUsed ? ` via ${summary.lastModelUsed}` : '';
        setNotice({
          tone: 'info',
          text: `Staged ${summary.totalItemsStaged} item(s) from ${summary.processedPhotos}/${summary.acceptedPhotos} photo(s)${modelTag}${suffix}.`,
        });
      }
    } finally {
      setPhotoBatchProgress(null);
      cancelPhotoBatchRef.current = false;
      setIsBusy(false);
    }
  };

  const handleSnapAndAnalyzeLiveFrame = async () => {
    if (!videoRef.current) return;
    const frame = captureVideoFrameAsJpeg(videoRef.current, {
      softwareScale: sessionRef.current?.softwareScale || 1,
    });
    if (!frame) {
      setNotice({ tone: 'error', text: 'Camera frame not ready yet.' });
      return;
    }

    setIsBusy(true);
    setNotice(null);
    try {
      const res = await analyzeProductImage(
        [{ base64Data: frame.base64, mimeType: frame.mimeType }],
        {
          apiKey: settings.geminiApiKey,
          model: settings.geminiModel,
          isToolPhotoScan: true,
        }
      );
      if (!res.ok) {
        setNotice({ tone: 'error', text: res.message });
        return;
      }
      if (!res.hasValidInventory || res.items.length === 0) {
        setNotice({
          tone: 'error',
          text: res.rejectionReason || 'No sellable item detected — try a clearer angle.',
        });
        return;
      }

      const mapped: StagedItem[] = [];
      for (let i = 0; i < res.items.length; i++) {
        const g: GeminiParsedItem = res.items[i];
        let itemPhoto = frame.dataUrl;
        if (g.box2d) {
          const cropped = await cropItemFromGroupToPersistentDataUrl(frame.dataUrl, g.box2d);
          if (cropped) itemPhoto = cropped;
        }
        mapped.push({
          id: `stg-cam-${Date.now()}-${i}`,
          name: g.name,
          sku: g.sku || g.modelNumber || `CAM-${i + 1}`,
          modelNumber: g.modelNumber,
          description: g.description,
          msrp: g.msrp,
          resaleValue:
            Number(((g.msrp || 0) * (msrpPct / 100)).toFixed(2)) || g.resaleValue,
          quantity: g.quantity,
          status: g.status,
          condition: g.condition || 'New',
          imageUrl: itemPhoto,
          fleaMarketNotes: g.fleaMarketNotes,
        });
      }
      stageIncomingItems(mapped, 'Live Camera AI Scan');
    } finally {
      setIsBusy(false);
    }
  };

  const handleBarcodeLookup = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const code = barcodeInput.trim();
    if (!code) return;
    setIsBusy(true);
    setNotice(null);
    try {
      const res = await lookupBarcodeProduct(code, items, {
        apiKey: settings.geminiApiKey,
        model: settings.geminiModel,
      });

      if (res.found) {
        const msrp = res.msrp || 0;
        stageIncomingItems(
          [
            {
              id: `stg-upc-${Date.now()}`,
              name: res.name || `Product ${code}`,
              sku: res.sku || code,
              modelNumber: res.modelNumber,
              description: res.description || '',
              msrp,
              resaleValue:
                res.resaleValue || Number((msrp * (msrpPct / 100)).toFixed(2)),
              quantity: 1,
              status: 'Active',
              condition: 'New',
              imageUrl: res.imageUrl || '',
              fleaMarketNotes: res.fleaMarketNotes || `UPC ${code}`,
            },
          ],
          `Barcode (${res.source})`
        );
        setBarcodeInput('');
      } else {
        setManualSku(code);
        setNotice({
          tone: 'error',
          text: res.reason || 'Barcode not found online — enter item details below.',
        });
      }
    } finally {
      setIsBusy(false);
    }
  };

  const handleManualStage = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualName.trim()) return;
    const msrpVal = Math.max(0, Number(manualMsrp) || 0);
    const qtyVal = Math.max(1, Math.round(Number(manualQty) || 1));
    stageIncomingItems(
      [
        {
          id: `stg-man-${Date.now()}`,
          name: manualName.trim(),
          sku: manualSku.trim() || `MAN-${Date.now().toString().slice(-4)}`,
          description: '',
          msrp: msrpVal,
          resaleValue: Number((msrpVal * (msrpPct / 100)).toFixed(2)),
          quantity: qtyVal,
          status: 'Active',
          condition: 'New',
          imageUrl: '',
          fleaMarketNotes: '',
        },
      ],
      'Manual Entry'
    );
    setManualName('');
    setManualSku('');
    setManualMsrp('');
    setManualQty('1');
  };

  const applyMsrpPercentToStaged = (nextPct: number) => {
    setMsrpPct(nextPct);
    setStagedItems((prev) =>
      prev.map((it) => ({
        ...it,
        resaleValue:
          it.msrp > 0 ? Number(((it.msrp * nextPct) / 100).toFixed(2)) : it.resaleValue,
      }))
    );
  };

  const handleCommitStaged = async () => {
    if (stagedItems.length === 0) return;
    setIsBusy(true);
    setNotice(null);
    try {
      const cleanBooth = normalizeBoothNumber(targetBooth);
      if (cleanBooth) {
        await upsertStore({ boothNumber: cleanBooth });
      }

      let resolvedPallet: Pallet | undefined = pallets.find((p) => p.id === targetPalletId);
      if (!resolvedPallet || targetPalletId === '__NEW__') {
        const cost = Math.max(0, Number(newPalletCost) || 0);
        const created: Pallet = {
          id: `pallet-${Date.now()}`,
          name: newPalletName.trim() || `Intake Lot ${new Date().toLocaleDateString('en-US')}`,
          merchandisePrice: cost,
          purchaseCost: cost,
          datePurchased: new Date().toISOString().slice(0, 10),
          boothNumber: cleanBooth || undefined,
          sheetId: null,
          status: 'Active',
        };
        await addPallet(created);
        resolvedPallet = created;
      }

      const nowIso = new Date().toISOString();
      const existingPalletItems = items.filter((i) => i.palletId === resolvedPallet!.id);
      const rawCreated: PalletItem[] = stagedItems.map((stg, idx) => {
        const id = `item-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 5)}`;
        return {
          id,
          rootId: id,
          palletId: resolvedPallet!.id,
          sku: stg.sku || `NP-${String(existingPalletItems.length + idx + 1).padStart(3, '0')}`,
          modelNumber: stg.modelNumber,
          name: stg.name,
          description: stg.description,
          msrp: Math.max(0, Number(stg.msrp) || 0),
          costBasis: 0,
          resaleValue: Math.max(0, Number(stg.resaleValue) || 0),
          soldPrice: null,
          status: stg.status,
          condition: stg.condition,
          unsalvageable: stg.status === 'Damaged',
          imageUrl: stg.imageUrl,
          driveFileId: null,
          dateAdded: nowIso,
          dateUpdated: nowIso,
          fleaMarketNotes: stg.fleaMarketNotes,
          boothNumber: cleanBooth || '',
          auditNotes: '',
          ebayListing: '',
          facebookListing: '',
          quantity: Math.max(1, Number(stg.quantity) || 1),
        };
      });

      const landedCost = getPalletLandedCost(resolvedPallet);
      let finalPalletItems: PalletItem[];
      let archivedRows: PalletItem[] = rawCreated;

      if (groupWithExistingPalletStock) {
        const merged = mergeNewIntakeItemsIntoExistingStock(existingPalletItems, rawCreated);
        finalPalletItems = calculateWeightedCosts(merged.updatedItems, landedCost, {
          zeroWeightDamaged: true,
        });
        archivedRows = merged.finalArchivedItems;
      } else {
        finalPalletItems = calculateWeightedCosts(
          [...existingPalletItems, ...rawCreated],
          landedCost,
          { zeroWeightDamaged: true }
        );
      }

      await upsertItems(finalPalletItems);

      // Save Hard-Copy Intake Archive
      const archiveRecord = buildArchiveFromCreatedItems({
        batchTitle: `${resolvedPallet.name} Intake (${rawCreated.length} lines)`,
        sourceMethod: modeTab === 'manifest' ? 'Manifest Parse' : modeTab === 'camera_ai' ? 'Gemini Tool Photo AI' : 'Barcode / Manual',
        items: archivedRows,
        pallets: [resolvedPallet],
        boothNumber: cleanBooth,
      });
      await archiveIntakeHardCopy(archiveRecord);
      const nextArchives = await fetchIntakeArchiveList();
      setArchives(nextArchives);

      setStagedItems([]);
      setManifestText('');
      stopCamera();
      setNotice({
        tone: 'info',
        text: `Committed ${rawCreated.length} staged line(s) to "${resolvedPallet.name}" and archived hard-copy record.`,
      });
      onCommittedToPallet?.(resolvedPallet.id);
    } finally {
      setIsBusy(false);
    }
  };

  const stagedTotals = useMemo(() => {
    return stagedItems.reduce(
      (acc, it) => {
        const q = Math.max(1, Number(it.quantity) || 1);
        acc.units += q;
        acc.msrp += (Number(it.msrp) || 0) * q;
        acc.resale += (Number(it.resaleValue) || 0) * q;
        return acc;
      },
      { units: 0, msrp: 0, resale: 0 }
    );
  }, [stagedItems]);

  return (
    <div className="space-y-5">
      {/* Header */}
      <section className="neon-panel rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-extrabold text-white">
            Pallet Breakdown &amp; AI Intake
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Parse manifests (CSV/XLSX/PDF), snap live tool/group photos with Gemini Flash, or scan UPC barcodes.
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { id: 'manifest', label: 'Manifest / File', icon: FileText },
              { id: 'camera_ai', label: 'Photo / Group AI', icon: Camera },
              { id: 'barcode_manual', label: 'UPC / Manual', icon: Barcode },
              { id: 'archives', label: `Archives (${archives.length})`, icon: FileSpreadsheet },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  if (t.id === 'manifest' || t.id === 'archives') stopCamera();
                  setModeTab(t.id);
                }}
                className={`px-3 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
                  modeTab === t.id
                    ? 'bg-cyan-400 text-slate-950 font-bold'
                    : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
                }`}
              >
                <Icon size={14} aria-hidden="true" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>
      </section>

      {notice && (
        <div
          role="status"
          className={`rounded-xl px-4 py-2.5 text-xs border ${
            notice.tone === 'error'
              ? 'bg-rose-500/15 border-rose-400/40 text-rose-200'
              : 'bg-cyan-500/15 border-cyan-400/40 text-cyan-200'
          }`}
        >
          {notice.text}
        </div>
      )}

      {/* Mode 1: Manifest Paste & File Upload */}
      {modeTab === 'manifest' && (
        <section className="rounded-2xl border border-slate-800 bg-[#11182c] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-white">Paste Manifest Text or Upload CSV / XLSX / PDF</h2>
            <div>
              <input
                ref={manifestFileRef}
                type="file"
                accept=".csv,.txt,.tsv,.xlsx,.xls,.pdf,image/*"
                className="hidden"
                onChange={(e) => {
                  void handleManifestFileUpload(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => manifestFileRef.current?.click()}
                className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-cyan-300 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Upload size={14} /> Upload Manifest File
              </button>
            </div>
          </div>

          <textarea
            aria-label="Manifest text input"
            rows={6}
            value={manifestText}
            onChange={(e) => setManifestText(e.target.value)}
            placeholder={'Paste manifest rows or CSV lines, e.g.:\nMilwaukee M18 Fuel Hammer Drill, 2904-20, 2, $199.00\nDeWalt 20V Max Impact Driver, DCF845B, 1, $149.00'}
            className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2.5 text-xs font-mono text-white placeholder:text-slate-500 outline-none focus:border-cyan-400"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-slate-400">
              {settings.geminiApiKey
                ? 'Uses Gemini Flash when online, or falls back to local CSV/line parser offline.'
                : 'No Gemini key configured — uses instant local CSV/line manifest parser.'}
            </span>
            <button
              type="button"
              disabled={isBusy || !manifestText.trim()}
              onClick={() => void handleParseManifestText()}
              className="px-4 py-2 rounded-xl bg-gradient-to-r from-cyan-400 to-lime-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {isBusy ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
              <span>Parse Manifest to Staging</span>
            </button>
          </div>
        </section>
      )}

      {/* Mode 2: Camera & Photo AI (Single or Group box2d) */}
      {modeTab === 'camera_ai' && (
        <section className="rounded-2xl border border-slate-800 bg-[#11182c] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-white">Live Camera &amp; Group-Photo AI Scanner</h2>
              <p className="text-xs text-slate-400">
                Mass-upload up to {MAX_MASS_PHOTO_UPLOAD} photos at once (auto-batched {DEFAULT_PHOTO_BATCH_SIZE} at a time for mobile safety) or snap spaced-out group photos with automatic box2d cropping.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={photoUploadRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) void handleAnalyzeToolPhotos(Array.from(e.target.files));
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                disabled={isBusy}
                onClick={() => photoUploadRef.current?.click()}
                className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {isBusy ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
                <span>Upload Tool Photo(s) (up to {MAX_MASS_PHOTO_UPLOAD})</span>
              </button>
              {!cameraActive ? (
                <button
                  type="button"
                  onClick={() => void startCamera()}
                  className="px-3 py-2 rounded-xl bg-cyan-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Video size={14} /> Start Rear Camera
                </button>
              ) : (
                <button
                  type="button"
                  onClick={stopCamera}
                  className="px-3 py-2 rounded-xl bg-rose-500/20 border border-rose-400/40 text-rose-200 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <VideoOff size={14} /> Stop Camera
                </button>
              )}
            </div>
          </div>

          {photoBatchProgress && (
            <div
              role="status"
              className="rounded-xl border border-cyan-400/35 bg-cyan-500/10 p-3 space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-cyan-200 flex items-center gap-1.5">
                  <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                  <span>{photoBatchProgress.statusText}</span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    cancelPhotoBatchRef.current = true;
                  }}
                  className="px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/40 text-rose-200 text-[11px] font-bold cursor-pointer"
                >
                  Stop After Batch
                </button>
              </div>
              <div className="h-2 rounded-full bg-slate-900 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-cyan-400 to-lime-400 transition-all duration-300"
                  style={{
                    width: `${Math.min(
                      100,
                      Math.round(
                        (photoBatchProgress.processedPhotos /
                          Math.max(1, photoBatchProgress.totalPhotos)) *
                          100
                      )
                    )}%`,
                  }}
                />
              </div>
              <div className="flex items-center justify-between text-[11px] font-mono text-slate-300">
                <span>
                  Batch {photoBatchProgress.currentBatch}/{photoBatchProgress.totalBatches} ·{' '}
                  {photoBatchProgress.processedPhotos}/{photoBatchProgress.totalPhotos} photos
                </span>
                <span className="text-lime-300">
                  {photoBatchProgress.stagedItemsSoFar} item(s) staged
                </span>
              </div>
            </div>
          )}

          {cameraActive && (
            <div className="space-y-2">
              <div className="relative rounded-2xl overflow-hidden bg-black border border-cyan-400/30 max-h-[360px] flex items-center justify-center">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  className="w-full max-h-[360px] object-cover"
                />
                <div className="absolute bottom-2 inset-x-2 flex flex-wrap items-center justify-between gap-2 bg-slate-950/80 backdrop-blur px-3 py-2 rounded-xl text-xs">
                  <span className="text-cyan-200 truncate">{scanHint}</span>
                  <div className="flex items-center gap-1.5">
                    {cameraSession?.supportsTorch && (
                      <button
                        type="button"
                        onClick={() => {
                          const next = !torchOn;
                          setTorchOn(next);
                          void setStreamTorch(cameraSession.stream, next);
                        }}
                        className="px-2 py-1 rounded-lg bg-slate-800 text-amber-300 cursor-pointer"
                      >
                        <Flashlight size={14} />
                      </button>
                    )}
                    {[0.5, 1, 2].map((z) => (
                      <button
                        key={z}
                        type="button"
                        onClick={() => {
                          if (cameraSession) {
                            void changeCameraZoomLevel(cameraSession, z).then(setCameraSession);
                          }
                        }}
                        className="px-2 py-1 rounded-lg bg-slate-800 text-slate-200 font-mono text-[11px] cursor-pointer"
                      >
                        {z}x
                      </button>
                    ))}
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleSnapAndAnalyzeLiveFrame()}
                      className="px-3 py-1.5 rounded-lg bg-lime-400 text-slate-950 font-bold inline-flex items-center gap-1 cursor-pointer"
                    >
                      {isBusy ? <Loader2 size={13} className="animate-spin" /> : <Camera size={13} />}
                      <span>Identify Frame</span>
                    </button>
                  </div>
                </div>
              </div>
              <canvas ref={sampleCanvasRef} className="hidden" />
            </div>
          )}
        </section>
      )}

      {/* Mode 3: Barcode Scanner & Manual Add */}
      {modeTab === 'barcode_manual' && (
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-2xl border border-slate-800 bg-[#11182c] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-white flex items-center gap-1.5">
                <ScanLine size={15} className="text-cyan-300" /> UPC / Barcode Lookup
              </h2>
              {!cameraActive ? (
                <button
                  type="button"
                  onClick={() => void startCamera()}
                  className="px-3 py-1.5 rounded-xl bg-cyan-400/15 border border-cyan-400/35 text-cyan-300 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  <Video size={13} /> Scan Camera
                </button>
              ) : (
                <button
                  type="button"
                  onClick={stopCamera}
                  className="px-3 py-1.5 rounded-xl bg-rose-500/20 text-rose-200 text-xs font-semibold cursor-pointer"
                >
                  Stop Camera
                </button>
              )}
            </div>

            {cameraActive && (
              <div className="relative rounded-xl overflow-hidden bg-black border border-cyan-400/30">
                <video ref={videoRef} playsInline muted className="w-full max-h-56 object-cover" />
                <canvas ref={decodeCanvasRef} className="hidden" />
              </div>
            )}

            <form onSubmit={(e) => void handleBarcodeLookup(e)} className="flex gap-2">
              <input
                aria-label="UPC or SKU barcode"
                type="text"
                value={barcodeInput}
                onChange={(e) => setBarcodeInput(e.target.value)}
                placeholder="Scan or type UPC / Model #..."
                className="flex-1 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono text-white outline-none focus:border-cyan-400"
              />
              <button
                type="submit"
                disabled={isBusy}
                className="px-4 py-2 rounded-xl bg-cyan-400 text-slate-950 text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                Lookup
              </button>
            </form>
          </div>

          <form
            onSubmit={handleManualStage}
            className="rounded-2xl border border-slate-800 bg-[#11182c] p-4 space-y-3"
          >
            <h2 className="text-sm font-bold text-white">Manual Quick Add to Staging</h2>
            <div className="grid grid-cols-2 gap-2.5">
              <input
                aria-label="Manual item name"
                type="text"
                required
                value={manualName}
                onChange={(e) => setManualName(e.target.value)}
                placeholder="Item Name *"
                className="col-span-2 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white outline-none"
              />
              <input
                aria-label="Manual SKU"
                type="text"
                value={manualSku}
                onChange={(e) => setManualSku(e.target.value)}
                placeholder="SKU / Model #"
                className="rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono text-white outline-none"
              />
              <input
                aria-label="Manual MSRP"
                type="number"
                step="0.01"
                value={manualMsrp}
                onChange={(e) => setManualMsrp(e.target.value)}
                placeholder="MSRP ($)"
                className="rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono text-white outline-none"
              />
              <input
                aria-label="Manual quantity"
                type="number"
                min={1}
                value={manualQty}
                onChange={(e) => setManualQty(e.target.value)}
                placeholder="Qty"
                className="rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-sm font-mono text-white outline-none"
              />
              <button
                type="submit"
                className="rounded-xl bg-lime-400 text-slate-950 text-xs font-bold cursor-pointer"
              >
                + Stage Item
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Mode 4: Intake Hard-Copy Archives */}
      {modeTab === 'archives' && (
        <section className="rounded-2xl border border-slate-800 bg-[#11182c] p-4 space-y-3">
          <h2 className="text-sm font-bold text-white">Saved Intake Hard-Copy Archives</h2>
          {archives.length === 0 ? (
            <p className="text-xs text-slate-400 py-6 text-center">
              No intake batches committed yet. Every committed batch saves a permanent CSV/XLSX hard-copy archive.
            </p>
          ) : (
            <div className="divide-y divide-slate-800">
              {archives.map((arch) => (
                <div key={arch.id} className="py-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-white">{arch.batchTitle}</div>
                    <div className="text-xs font-mono text-slate-400">
                      {arch.createdAt.slice(0, 10)} · {arch.lineCount} lines ({arch.totalUnits} units) ·{' '}
                      {arch.boothNumber ? `Booth #${arch.boothNumber}` : 'Backstock'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void downloadArchivedIntakeCsv(arch.id)}
                      className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-cyan-300 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Download size={13} /> CSV
                    </button>
                    <button
                      type="button"
                      onClick={() => void downloadArchivedIntakeExcel(arch.id)}
                      className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-lime-300 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <FileSpreadsheet size={13} /> XLSX
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Staging Table & Target Assignment */}
      <section className="rounded-2xl border border-cyan-400/25 bg-[#11182c] p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <Layers size={16} className="text-cyan-300" />
              <span>Staging Queue ({stagedItems.length} lines · {stagedTotals.units} units)</span>
            </h2>
            <p className="text-xs font-mono text-slate-400">
              Total MSRP ${stagedTotals.msrp.toFixed(2)} · Projected Asking ${stagedTotals.resale.toFixed(2)}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const res = consolidateStagedItemsList(stagedItems);
                setStagedItems(res.items);
                setNotice({
                  tone: 'info',
                  text: `Merged ${res.removedRowsCount} duplicate staged row(s).`,
                });
              }}
              disabled={stagedItems.length < 2}
              className="px-3 py-1.5 rounded-xl bg-slate-800 text-xs text-slate-200 disabled:opacity-40 cursor-pointer"
            >
              Merge Duplicates
            </button>
            <button
              type="button"
              disabled={stagedItems.length === 0}
              onClick={() =>
                void exportStagedItemsToExcel(stagedItems, pallets, targetPalletId, targetBooth)
              }
              className="px-3 py-1.5 rounded-xl bg-slate-800 text-xs text-lime-300 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
            >
              <FileSpreadsheet size={13} /> Export Staged XLSX
            </button>
          </div>
        </div>

        {/* Target Pallet, Booth, and MSRP % Slider */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 rounded-xl bg-slate-900/70 border border-slate-800 p-3 min-w-0">
          <div className="min-w-0">
            <label htmlFor="intake-target-pallet" className="block text-xs font-semibold text-slate-300 mb-1">
              Target Pallet
            </label>
            <select
              id="intake-target-pallet"
              value={targetPalletId}
              onChange={(e) => setTargetPalletId(e.target.value)}
              className="min-w-0 w-full max-w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
            >
              {pallets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} (${getPalletLandedCost(p).toFixed(0)})
                </option>
              ))}
              <option value="__NEW__">+ Create New Pallet...</option>
            </select>
            {targetPalletId === '__NEW__' && (
              <div className="grid grid-cols-2 gap-1.5 mt-2">
                <input
                  type="text"
                  placeholder="New Pallet Name"
                  value={newPalletName}
                  onChange={(e) => setNewPalletName(e.target.value)}
                  className="rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs text-white"
                />
                <input
                  type="number"
                  placeholder="Cost ($)"
                  value={newPalletCost}
                  onChange={(e) => setNewPalletCost(e.target.value)}
                  className="rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs font-mono text-white"
                />
              </div>
            )}
          </div>

          <div className="min-w-0">
            <label htmlFor="intake-target-booth" className="block text-xs font-semibold text-slate-300 mb-1">
              Target Booth / Backstock
            </label>
            <select
              id="intake-target-booth"
              value={targetBooth}
              onChange={(e) => setTargetBooth(e.target.value)}
              className="min-w-0 w-full max-w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
            >
              <option value="">Unassigned Backstock</option>
              {stores.map((s) => (
                <option key={s.boothNumber} value={s.boothNumber}>
                  {formatBoothOptionLabel(s)}
                </option>
              ))}
            </select>
            <label className="mt-2 inline-flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={groupWithExistingPalletStock}
                onChange={(e) => setGroupWithExistingPalletStock(e.target.checked)}
              />
              <span>Group with existing matching pallet stock</span>
            </label>
          </div>

          <div>
            <label htmlFor="intake-msrp-slider" className="block text-xs font-semibold text-slate-300 mb-1">
              Asking Price = <span className="text-lime-300 font-mono">{msrpPct}%</span> of MSRP
            </label>
            <input
              id="intake-msrp-slider"
              type="range"
              min={25}
              max={100}
              step={5}
              value={msrpPct}
              onChange={(e) => applyMsrpPercentToStaged(Number(e.target.value))}
              className="w-full mt-2"
            />
          </div>
        </div>

        {stagedItems.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-700 py-8 text-center text-xs text-slate-400">
            No items staged yet. Parse a manifest, scan tools with Camera AI, or add by UPC above.
          </div>
        ) : (
          <div className="divide-y divide-slate-800">
            {stagedItems.map((it) => {
              const thumb = getRenderableImageSrc(parseImageUrls(it.imageUrl)[0]);
              return (
                <div key={it.id} className="py-3 flex flex-col sm:flex-row sm:items-center gap-3">
                  <div className="flex items-center gap-3 flex-1 min-w-0">
                    <div className="h-11 w-11 rounded-xl bg-slate-900 border border-slate-700 overflow-hidden flex items-center justify-center shrink-0">
                      {thumb ? (
                        <img src={thumb} alt="" className="h-full w-full object-cover" />
                      ) : (
                        <Square size={15} className="text-slate-500" />
                      )}
                    </div>
                    <div className="flex-1 min-w-0 space-y-1">
                      <input
                        aria-label="Staged item name"
                        type="text"
                        value={it.name}
                        onChange={(e) =>
                          setStagedItems((prev) =>
                            prev.map((x) => (x.id === it.id ? { ...x, name: e.target.value } : x))
                          )
                        }
                        className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1 text-xs font-semibold text-white"
                      />
                      <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                        <input
                          aria-label="Staged item SKU"
                          type="text"
                          value={it.sku}
                          onChange={(e) =>
                            setStagedItems((prev) =>
                              prev.map((x) => (x.id === it.id ? { ...x, sku: e.target.value } : x))
                            )
                          }
                          className="w-28 rounded bg-slate-900 border border-slate-700 px-2 py-0.5 text-slate-200"
                        />
                        <select
                          aria-label="Staged item status"
                          value={it.status}
                          onChange={(e) =>
                            setStagedItems((prev) =>
                              prev.map((x) =>
                                x.id === it.id
                                  ? { ...x, status: e.target.value as 'Active' | 'Damaged' }
                                  : x
                              )
                            )
                          }
                          className="rounded bg-slate-900 border border-slate-700 px-2 py-0.5 text-slate-200"
                        >
                          <option value="Active">Active</option>
                          <option value="Damaged">Damaged</option>
                        </select>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        aria-label="Decrease staged quantity"
                        onClick={() =>
                          setStagedItems((prev) =>
                            prev.map((x) =>
                              x.id === it.id ? { ...x, quantity: Math.max(1, x.quantity - 1) } : x
                            )
                          )
                        }
                        className="h-7 w-7 rounded-lg bg-slate-800 border border-slate-700 inline-flex items-center justify-center cursor-pointer"
                      >
                        <Minus size={12} />
                      </button>
                      <span className="w-7 text-center font-mono text-xs font-bold tabular-nums">
                        {it.quantity}
                      </span>
                      <button
                        type="button"
                        aria-label="Increase staged quantity"
                        onClick={() =>
                          setStagedItems((prev) =>
                            prev.map((x) =>
                              x.id === it.id ? { ...x, quantity: x.quantity + 1 } : x
                            )
                          )
                        }
                        className="h-7 w-7 rounded-lg bg-slate-800 border border-slate-700 inline-flex items-center justify-center cursor-pointer"
                      >
                        <Plus size={12} />
                      </button>
                    </div>

                    <div className="flex items-center gap-1 text-xs font-mono">
                      <span className="text-slate-400">MSRP</span>
                      <input
                        aria-label="Staged MSRP"
                        type="number"
                        step="0.01"
                        value={it.msrp}
                        onChange={(e) => {
                          const m = Number(e.target.value) || 0;
                          setStagedItems((prev) =>
                            prev.map((x) =>
                              x.id === it.id
                                ? { ...x, msrp: m, resaleValue: Number(((m * msrpPct) / 100).toFixed(2)) }
                                : x
                            )
                          );
                        }}
                        className="w-20 rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 text-white"
                      />
                    </div>

                    <div className="flex items-center gap-1 text-xs font-mono">
                      <span className="text-lime-300">Ask</span>
                      <input
                        aria-label="Staged asking price"
                        type="number"
                        step="0.01"
                        value={it.resaleValue}
                        onChange={(e) =>
                          setStagedItems((prev) =>
                            prev.map((x) =>
                              x.id === it.id
                                ? { ...x, resaleValue: Number(e.target.value) || 0 }
                                : x
                            )
                          )
                        }
                        className="w-20 rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 text-lime-300"
                      />
                    </div>

                    <button
                      type="button"
                      aria-label={`Remove ${it.name}`}
                      onClick={() => setStagedItems((prev) => prev.filter((x) => x.id !== it.id))}
                      className="p-1.5 text-rose-300 hover:text-rose-200 cursor-pointer"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {stagedItems.length > 0 && (
          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-800">
            <button
              type="button"
              onClick={() => setStagedItems([])}
              className="px-4 py-2 rounded-xl border border-slate-700 bg-slate-800 text-xs font-semibold text-slate-200 cursor-pointer"
            >
              Clear Queue
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void handleCommitStaged()}
              className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-cyan-400 to-lime-400 text-slate-950 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {isBusy ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />}
              <span>Commit {stagedItems.length} Line(s) &amp; Allocate COGS</span>
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
