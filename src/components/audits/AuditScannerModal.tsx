import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  FileSpreadsheet,
  FileText,
  Flashlight,
  Loader2,
  Paperclip,
  QrCode,
  RefreshCw,
  ScanLine,
  Search,
  ShieldAlert,
  Upload,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  ensureSoldDate,
  getBaseSku,
  getItemRootId,
  getStatusSkuSuffix,
  type AuditLog,
  type Pallet,
  type PalletItem,
} from '../../types';
import { useInventory } from '../../state/InventoryContext';
import {
  formatBoothOptionLabel,
  formatBoothShortLabel,
  isItemInBoothScope,
  normalizeBoothNumber,
} from '../../utils/storeDirectory';
import {
  findMatchingInventoryItem,
  parseAuditQrCode,
  decodeQrFromVideoFrame,
} from '../../utils/qrParser';
import {
  decodeBarcodeFromImageUrl,
  decodeBarcodeFromVideoFrame,
} from '../../utils/barcodeDecoder';
import {
  applyApprovedSmartTagSwaps,
  computeSmartTagSwapProposals,
  type SmartTagSwapProposal,
} from '../../utils/auditTagReconciler';
import {
  reconcileAuditCsvList,
  type UnlistedAuditAction,
} from '../../utils/csvAuditReconciler';
import {
  appendImageUrlToField,
  compressFileForIntakeSinglePass,
  getRenderableImageSrc,
  isLegacyAttachmentUrl,
  parseImageUrls,
  readFileAsDataUrl,
  removeImageUrlFromField,
} from '../../utils/imageUtils';
import {
  changeCameraZoomLevel,
  getVideoZoomScaleClass,
  setStreamTorch,
  startRearCamera,
  stopMediaStream,
  type CameraSession,
} from '../../services/cameraService';

interface AuditScannerModalProps {
  isOpen: boolean;
  pallet?: Pallet;
  autoStartCamera?: boolean;
  onClose: () => void;
  onAuditSaved?: (log: AuditLog) => void;
}

type UnscannedActionMode = 'keep_active' | 'mark_sold' | 'mark_stolen' | 'mark_damaged';
type ScanFilterTab = 'all' | 'unscanned' | 'verified';
type WorkspaceTab = 'scan' | 'list' | 'csv' | 'finish';

export default function AuditScannerModal({
  isOpen,
  pallet,
  autoStartCamera = false,
  onClose,
  onAuditSaved,
}: AuditScannerModalProps) {
  const {
    pallets,
    items,
    stores,
    addAuditLog,
    updateItem,
    upsertStore,
    createSnapshot,
  } = useInventory();

  const dialogRef = useRef<HTMLDialogElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const scanCanvasRef = useRef<HTMLCanvasElement>(null);
  const csvInputRef = useRef<HTMLInputElement>(null);
  const policeInputRef = useRef<HTMLInputElement>(null);
  const labelPhotoInputRef = useRef<HTMLInputElement>(null);
  const cameraSessionRef = useRef<CameraSession | null>(null);
  const lastScannedValRef = useRef<string>('');
  const lastScannedTimeRef = useRef<number>(0);
  const audioCtxRef = useRef<AudioContext | null>(null);

  const [activeTab, setActiveTab] = useState<WorkspaceTab>(autoStartCamera ? 'scan' : 'list');
  const [auditBoothScope, setAuditBoothScope] = useState<string>(
    pallet?.boothNumber ? normalizeBoothNumber(pallet.boothNumber) || 'All' : 'All'
  );
  const [allowLegacy713Alias, setAllowLegacy713Alias] = useState<boolean>(true);
  const [showAllStatuses, setShowAllStatuses] = useState<boolean>(false);
  const [scanFilterTab, setScanFilterTab] = useState<ScanFilterTab>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [manualScanInput, setManualScanInput] = useState<string>('');

  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const soundEnabledRef = useRef<boolean>(true);
  soundEnabledRef.current = soundEnabled;

  // Camera state
  const [cameraActive, setCameraActive] = useState<boolean>(false);
  const [cameraError, setCameraError] = useState<string>('');
  const [cameraZoom, setCameraZoom] = useState<number>(1);
  const [softwareScale, setSoftwareScale] = useState<number>(1);
  const [supportsTorch, setSupportsTorch] = useState<boolean>(false);
  const [torchOn, setTorchOn] = useState<boolean>(false);
  const [scanBanner, setScanBanner] = useState<{
    tone: 'ok' | 'dup' | 'warn' | 'swap';
    title: string;
    detail: string;
  } | null>(null);

  // Scanned & breakdown tracking
  const [scannedItems, setScannedItems] = useState<Record<string, PalletItem['status']>>({});
  const [scannedQuantities, setScannedQuantities] = useState<Record<string, number>>({});
  const [itemBreakdowns, setItemBreakdowns] = useState<
    Record<string, { active: number; sold: number; stolen: number; damaged: number }>
  >({});
  const [scannedUnitTags, setScannedUnitTags] = useState<Record<string, number[]>>({});
  const [nonActiveFlaggedIds, setNonActiveFlaggedIds] = useState<string[]>([]);
  const [skippedSwapSoldIds, setSkippedSwapSoldIds] = useState<string[]>([]);
  const [expandedItemIds, setExpandedItemIds] = useState<string[]>([]);
  const [recentQueue, setRecentQueue] = useState<
    Array<{ id: string; sku: string; name: string; status: string; time: string }>
  >([]);

  // Missing / Unscanned & Documentation
  const [unscannedAction, setUnscannedAction] = useState<UnscannedActionMode>('keep_active');
  const [notes, setNotes] = useState<string>('');
  const [policeReportNumber, setPoliceReportNumber] = useState<string>('');
  const [policeReportUrl, setPoliceReportUrl] = useState<string>('');
  const [policeReportFileName, setPoliceReportFileName] = useState<string>('');
  const [damagePhotos, setDamagePhotos] = useState<Record<string, string>>({});

  // CSV Booth Audit Reconciler
  const [csvRawText, setCsvRawText] = useState<string>('');
  const [csvFileName, setCsvFileName] = useState<string>('');
  const [csvBooth, setCsvBooth] = useState<string>(
    pallet?.boothNumber ? normalizeBoothNumber(pallet.boothNumber) || '713-CRA' : '713-CRA'
  );
  const [csvScopeToBoothOnly, setCsvScopeToBoothOnly] = useState<boolean>(true);
  const [csvUnlistedAction, setCsvUnlistedAction] = useState<UnlistedAuditAction>('mark_sold');
  const [csvCreateMissing, setCsvCreateMissing] = useState<boolean>(false);

  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string>('');

  // Sync native <dialog>
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (isOpen && !dialog.open) {
      dialog.showModal();
    } else if (!isOpen && dialog.open) {
      dialog.close();
    }
  }, [isOpen]);

  // Reset session when opened
  useEffect(() => {
    if (!isOpen) {
      stopMediaStream(cameraSessionRef.current?.stream);
      cameraSessionRef.current = null;
      setCameraActive(false);
      return;
    }
    setActiveTab(autoStartCamera ? 'scan' : 'list');
    setAuditBoothScope(
      pallet?.boothNumber ? normalizeBoothNumber(pallet.boothNumber) || 'All' : 'All'
    );
    setScannedItems({});
    setScannedQuantities({});
    setItemBreakdowns({});
    setScannedUnitTags({});
    setNonActiveFlaggedIds([]);
    setSkippedSwapSoldIds([]);
    setRecentQueue([]);
    setScanBanner(null);
    setError('');
    setNotes('');
    setPoliceReportNumber('');
    setPoliceReportUrl('');
    setPoliceReportFileName('');
    setCsvRawText('');
    setCsvFileName('');
  }, [isOpen, pallet?.id, pallet?.boothNumber, autoStartCamera]);

  // Clean up audio & camera on unmount
  useEffect(() => {
    return () => {
      stopMediaStream(cameraSessionRef.current?.stream);
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
  }, []);

  const playScanTone = (kind: 'verified' | 'duplicate' | 'warning') => {
    if (!soundEnabledRef.current || typeof window === 'undefined') return;
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      if (!audioCtxRef.current) {
        audioCtxRef.current = new AudioCtx();
      }
      const ctx = audioCtxRef.current;
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);

      if (kind === 'verified') {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(920, now);
        osc.frequency.setValueAtTime(1380, now + 0.06);
        gain.gain.setValueAtTime(0.14, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
        osc.start(now);
        osc.stop(now + 0.17);
      } else if (kind === 'duplicate') {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(520, now);
        gain.gain.setValueAtTime(0.1, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
        osc.start(now);
        osc.stop(now + 0.11);
      } else {
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(240, now);
        gain.gain.setValueAtTime(0.12, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
        osc.start(now);
        osc.stop(now + 0.23);
      }
    } catch {
      // Ignore Web Audio failures
    }
  };

  const baseItems = useMemo(() => {
    if (pallet && pallet.id && pallet.id !== 'ALL' && pallet.id !== 'master-dashboard') {
      return items.filter((i) => i.palletId === pallet.id);
    }
    return items;
  }, [items, pallet]);

  const scopedItems = useMemo(() => {
    return baseItems.filter((item) => {
      if (auditBoothScope === 'All') return true;
      if (auditBoothScope === 'Unassigned') return !normalizeBoothNumber(item.boothNumber);
      return isItemInBoothScope(item.boothNumber, auditBoothScope, { allowLegacy713Alias });
    });
  }, [baseItems, auditBoothScope, allowLegacy713Alias]);

  const checklistPool = useMemo(
    () => (showAllStatuses ? scopedItems : scopedItems.filter((i) => i.status === 'Active')),
    [scopedItems, showAllStatuses]
  );

  const isItemAudited = (itemId: string) =>
    Boolean(
      itemBreakdowns[itemId] ||
        scannedItems[itemId] ||
        scannedQuantities[itemId] !== undefined
    );

  const getItemBreakdown = (
    itemId: string,
    fallbackQty: number,
    fallbackStatus: PalletItem['status']
  ) => {
    const safeQty = Math.max(0, Number(fallbackQty) || 1);
    if (itemBreakdowns[itemId]) return itemBreakdowns[itemId];
    const q =
      scannedQuantities[itemId] !== undefined
        ? Math.max(0, Number(scannedQuantities[itemId]) || 0)
        : safeQty;
    const st = scannedItems[itemId] || fallbackStatus || 'Active';
    return {
      active: st === 'Active' ? q : 0,
      sold: st === 'Sold' || st === 'Installed' ? q : 0,
      stolen: st === 'Stolen' || st === 'Lost' ? q : 0,
      damaged: st === 'Damaged' ? q : 0,
    };
  };

  const setItemStatusQuick = (item: PalletItem, status: 'Active' | 'Sold' | 'Stolen' | 'Damaged') => {
    const qty =
      scannedQuantities[item.id] !== undefined
        ? Math.max(1, Number(scannedQuantities[item.id]) || 1)
        : Math.max(1, Number(item.quantity) || 1);
    setScannedItems((prev) => ({ ...prev, [item.id]: status }));
    setItemBreakdowns((prev) => ({
      ...prev,
      [item.id]: {
        active: status === 'Active' ? qty : 0,
        sold: status === 'Sold' ? qty : 0,
        stolen: status === 'Stolen' ? qty : 0,
        damaged: status === 'Damaged' ? qty : 0,
      },
    }));
    setRecentQueue((prev) => [
      {
        id: item.id,
        sku: item.sku,
        name: item.name,
        status,
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      },
      ...prev.filter((e) => e.id !== item.id).slice(0, 14),
    ]);
  };

  const updateBreakdownField = (
    item: PalletItem,
    field: 'active' | 'sold' | 'stolen' | 'damaged',
    val: number
  ) => {
    const safeVal = Math.max(0, Math.floor(Number(val) || 0));
    const current = getItemBreakdown(item.id, item.quantity || 1, item.status);
    const totalCapacity =
      scannedQuantities[item.id] !== undefined
        ? Math.max(0, Number(scannedQuantities[item.id]) || 0)
        : Math.max(1, Number(item.quantity) || 1);

    const next = { ...current, [field]: safeVal };
    if (field !== 'active') {
      next.active = Math.max(0, totalCapacity - (next.sold + next.stolen + next.damaged));
    }
    setItemBreakdowns((prev) => ({ ...prev, [item.id]: next }));
    const total = next.active + next.sold + next.stolen + next.damaged;
    setScannedQuantities((prev) => ({ ...prev, [item.id]: total }));

    if (next.active > 0 && next.sold === 0 && next.stolen === 0 && next.damaged === 0) {
      setScannedItems((prev) => ({ ...prev, [item.id]: 'Active' }));
    } else if (next.sold > 0 && next.active === 0 && next.stolen === 0 && next.damaged === 0) {
      setScannedItems((prev) => ({ ...prev, [item.id]: 'Sold' }));
    } else if (next.stolen > 0 && next.active === 0 && next.sold === 0 && next.damaged === 0) {
      setScannedItems((prev) => ({ ...prev, [item.id]: 'Stolen' }));
    } else if (next.damaged > 0 && next.active === 0 && next.sold === 0 && next.stolen === 0) {
      setScannedItems((prev) => ({ ...prev, [item.id]: 'Damaged' }));
    }
  };

  // Smart Tag-Swap detection
  const scannedSoldItemIds = useMemo(() => {
    const ids = new Set<string>(nonActiveFlaggedIds);
    Object.entries(scannedItems).forEach(([id, st]) => {
      if (st === 'Active') {
        const it = items.find((x) => x.id === id);
        if (it && it.status === 'Sold') ids.add(id);
      }
    });
    return Array.from(ids);
  }, [nonActiveFlaggedIds, scannedItems, items]);

  const smartSwapProposals: SmartTagSwapProposal[] = useMemo(() => {
    return computeSmartTagSwapProposals({
      allItems: items,
      scannedSoldItemIds,
      isItemAudited,
      boothScope: auditBoothScope,
    });
  }, [items, scannedSoldItemIds, itemBreakdowns, scannedItems, scannedQuantities, auditBoothScope]);

  const approvedSmartSwaps = useMemo(
    () => smartSwapProposals.filter((p) => !skippedSwapSoldIds.includes(p.soldTagItem.id)),
    [smartSwapProposals, skippedSwapSoldIds]
  );

  // Scanned code processor
  const processScannedPayload = (rawPayload: string): boolean => {
    const parsed = parseAuditQrCode(rawPayload);
    if (!parsed.sku && !parsed.itemId) return false;

    const searchPool = auditBoothScope === 'All' ? items : scopedItems;
    const { item: matched } = findMatchingInventoryItem(rawPayload, searchPool);
    const fallbackMatch =
      matched || (auditBoothScope === 'All' ? findMatchingInventoryItem(rawPayload, items).item : null);

    if (!fallbackMatch) {
      playScanTone('warning');
      setScanBanner({
        tone: 'warn',
        title: `No match for "${parsed.sku || rawPayload}"`,
        detail: 'Check booth filter or add item via Intake.',
      });
      return false;
    }

    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      navigator.vibrate(45);
    }

    const qty = Math.max(1, Number(fallbackMatch.quantity) || 1);
    const unitNum = parsed.unitNumber;

    if (unitNum && qty > 1) {
      const existingUnits = scannedUnitTags[fallbackMatch.id] || [];
      if (existingUnits.includes(unitNum)) {
        playScanTone('duplicate');
        setScanBanner({
          tone: 'dup',
          title: `Tag #${unitNum} already scanned`,
          detail: `${fallbackMatch.sku} · ${existingUnits.length}/${qty} unit tags verified`,
        });
        return true;
      }
      const nextUnits = [...existingUnits, unitNum].sort((a, b) => a - b);
      setScannedUnitTags((prev) => ({ ...prev, [fallbackMatch.id]: nextUnits }));
    }

    const alreadyVerified = scannedItems[fallbackMatch.id] === 'Active' && !unitNum;
    setItemStatusQuick(fallbackMatch, 'Active');

    if (fallbackMatch.status === 'Sold') {
      setNonActiveFlaggedIds((prev) => Array.from(new Set([...prev, fallbackMatch.id])));
      const preview = computeSmartTagSwapProposals({
        allItems: items,
        scannedSoldItemIds: Array.from(new Set([...scannedSoldItemIds, fallbackMatch.id])),
        isItemAudited: (id) => id === fallbackMatch.id || isItemAudited(id),
        boothScope: auditBoothScope,
      }).find((p) => p.soldTagItem.id === fallbackMatch.id);

      if (preview) {
        playScanTone('verified');
        setScanBanner({
          tone: 'swap',
          title: `Smart Tag-Swap Ready: ${fallbackMatch.sku}`,
          detail: `Tag was Sold; will swap cleanly with unscanned sibling ${preview.activeSiblingItem.sku}.`,
        });
      } else {
        playScanTone('warning');
        setScanBanner({
          tone: 'warn',
          title: `Flagged: ${fallbackMatch.sku} was marked Sold`,
          detail: `${fallbackMatch.name} scanned on shelf (no unscanned sibling found).`,
        });
      }
      return true;
    }

    if (fallbackMatch.status !== 'Active') {
      setNonActiveFlaggedIds((prev) => Array.from(new Set([...prev, fallbackMatch.id])));
      playScanTone('warning');
      setScanBanner({
        tone: 'warn',
        title: `Restored from ${fallbackMatch.status}: ${fallbackMatch.sku}`,
        detail: fallbackMatch.name,
      });
      return true;
    }

    if (alreadyVerified) {
      playScanTone('duplicate');
      setScanBanner({
        tone: 'dup',
        title: `Already verified: ${fallbackMatch.sku}`,
        detail: fallbackMatch.name,
      });
      return true;
    }

    playScanTone('verified');
    setScanBanner({
      tone: 'ok',
      title: `Verified: ${fallbackMatch.sku}`,
      detail: `${fallbackMatch.name}${fallbackMatch.resaleValue ? ` · $${fallbackMatch.resaleValue.toFixed(2)}` : ''}`,
    });
    return true;
  };

  // Start / Stop camera
  const startScannerCamera = async () => {
    setCameraError('');
    const res = await startRearCamera(1);
    if (!res.ok) {
      setCameraError(res.message);
      setCameraActive(false);
      return;
    }
    cameraSessionRef.current = res.session;
    setCameraZoom(res.session.activeZoom);
    setSoftwareScale(res.session.softwareScale);
    setSupportsTorch(res.session.supportsTorch);
    setTorchOn(false);
    setCameraActive(true);
    if (videoRef.current) {
      videoRef.current.srcObject = res.session.stream;
      await videoRef.current.play().catch(() => {});
    }
  };

  const stopScannerCamera = () => {
    stopMediaStream(cameraSessionRef.current?.stream);
    cameraSessionRef.current = null;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
    setTorchOn(false);
  };

  useEffect(() => {
    if (isOpen && autoStartCamera && activeTab === 'scan' && !cameraActive) {
      void startScannerCamera();
    }
    if (activeTab !== 'scan' && cameraActive) {
      stopScannerCamera();
    }
  }, [isOpen, autoStartCamera, activeTab]);

  // Live decode loop
  useEffect(() => {
    if (!cameraActive) return;
    let cancelled = false;
    let rafTimer: ReturnType<typeof setTimeout> | undefined;

    const tick = async () => {
      if (cancelled) return;
      const video = videoRef.current;
      const canvas = scanCanvasRef.current;
      if (video && canvas && video.readyState >= 2) {
        try {
          const qrText = await decodeQrFromVideoFrame(video, canvas);
          const barRes = qrText ? null : await decodeBarcodeFromVideoFrame(video, canvas);
          const foundCode = qrText || barRes?.rawValue || '';
          if (foundCode) {
            const now = Date.now();
            if (
              foundCode !== lastScannedValRef.current ||
              now - lastScannedTimeRef.current > 2400
            ) {
              lastScannedValRef.current = foundCode;
              lastScannedTimeRef.current = now;
              processScannedPayload(foundCode);
            }
          }
        } catch {
          // Ignore single frame errors
        }
      }
      if (!cancelled) {
        rafTimer = setTimeout(tick, 220);
      }
    };

    rafTimer = setTimeout(tick, 250);
    return () => {
      cancelled = true;
      if (rafTimer) clearTimeout(rafTimer);
    };
  }, [cameraActive, items, auditBoothScope, scannedItems, scannedUnitTags]);

  const handleToggleTorch = async () => {
    if (!cameraSessionRef.current?.stream) return;
    const next = !torchOn;
    const ok = await setStreamTorch(cameraSessionRef.current.stream, next);
    if (ok) setTorchOn(next);
  };

  const handleZoomStep = async (target: number) => {
    if (!cameraSessionRef.current) return;
    const updated = await changeCameraZoomLevel(cameraSessionRef.current, target);
    cameraSessionRef.current = updated;
    setCameraZoom(updated.activeZoom);
    setSoftwareScale(updated.softwareScale);
  };

  const handleLabelPhotoUpload = async (file: File | undefined) => {
    if (!file) return;
    setError('');
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const decoded = await decodeBarcodeFromImageUrl(dataUrl);
      if (decoded?.rawValue) {
        processScannedPayload(decoded.rawValue);
      } else {
        setError('No QR or barcode found in that photo. Try closer framing or manual SKU entry.');
      }
    } catch {
      setError('Could not read the uploaded photo.');
    }
  };

  const handleManualScanSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualScanInput.trim()) return;
    processScannedPayload(manualScanInput.trim());
    setManualScanInput('');
  };

  // Filtered checklist
  const filteredChecklist = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return checklistPool.filter((item) => {
      if (scanFilterTab === 'unscanned' && isItemAudited(item.id)) return false;
      if (scanFilterTab === 'verified' && !isItemAudited(item.id)) return false;
      if (!q) return true;
      return (
        item.sku.toLowerCase().includes(q) ||
        item.name.toLowerCase().includes(q) ||
        (item.modelNumber || '').toLowerCase().includes(q) ||
        (item.boothNumber || '').toLowerCase().includes(q)
      );
    });
  }, [checklistPool, scanFilterTab, searchQuery, itemBreakdowns, scannedItems, scannedQuantities]);

  const verifiedCount = useMemo(
    () => checklistPool.filter((i) => isItemAudited(i.id)).length,
    [checklistPool, itemBreakdowns, scannedItems, scannedQuantities]
  );
  const unscannedCount = Math.max(0, checklistPool.length - verifiedCount);

  // CSV Booth Audit live preview
  const csvPreview = useMemo(() => {
    if (!csvRawText.trim()) return null;
    return reconcileAuditCsvList(csvRawText, items, pallets, {
      targetPalletId:
        pallet && pallet.id !== 'ALL' && pallet.id !== 'master-dashboard' ? pallet.id : undefined,
      boothNumber: csvBooth,
      scopeToBoothOnly: csvScopeToBoothOnly,
      allowLegacy713Alias,
      unlistedAction: csvUnlistedAction,
      createMissingItems: csvCreateMissing,
    });
  }, [
    csvRawText,
    items,
    pallets,
    pallet,
    csvBooth,
    csvScopeToBoothOnly,
    allowLegacy713Alias,
    csvUnlistedAction,
    csvCreateMissing,
  ]);

  const handleUploadCsvFile = async (file: File | undefined) => {
    if (!file) return;
    setCsvFileName(file.name);
    const text = await file.text();
    setCsvRawText(text);
    const parsedPreview = reconcileAuditCsvList(text, items, pallets, {
      boothNumber: csvBooth,
      scopeToBoothOnly: csvScopeToBoothOnly,
      allowLegacy713Alias,
    });
    if (parsedPreview.detectedBoothNumber) {
      setCsvBooth(parsedPreview.detectedBoothNumber);
    }
  };

  const handleApplyCsvReconcile = async () => {
    if (!csvPreview) return;
    setIsSubmitting(true);
    setError('');
    try {
      await createSnapshot(`Before CSV Audit (${csvPreview.detectedBoothNumber})`, false);
      if (csvPreview.detectedBoothNumber) {
        await upsertStore({ boothNumber: csvPreview.detectedBoothNumber });
      }
      await addAuditLog(csvPreview.auditLog, csvPreview.updatedItems);
      onAuditSaved?.(csvPreview.auditLog);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to commit CSV audit.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleUploadPoliceReport = async (file: File | undefined) => {
    if (!file) return;
    const dataUrl = await readFileAsDataUrl(file);
    setPoliceReportUrl(dataUrl);
    setPoliceReportFileName(file.name);
  };

  const handleUploadItemDamagePhoto = async (item: PalletItem, file: File | undefined) => {
    if (!file) return;
    const { persistentDataUrl } = await compressFileForIntakeSinglePass(file);
    const nextField = appendImageUrlToField(
      damagePhotos[item.id] ?? item.imageUrl ?? '',
      persistentDataUrl
    );
    setDamagePhotos((prev) => ({ ...prev, [item.id]: nextField }));
    await updateItem({
      ...item,
      imageUrl: nextField,
      dateUpdated: new Date().toISOString(),
    });
  };

  const handleRemoveItemDamagePhoto = async (item: PalletItem, idx: number) => {
    const current = damagePhotos[item.id] ?? item.imageUrl ?? '';
    const nextField = removeImageUrlFromField(current, idx);
    setDamagePhotos((prev) => ({ ...prev, [item.id]: nextField }));
    await updateItem({
      ...item,
      imageUrl: nextField,
      dateUpdated: new Date().toISOString(),
    });
  };

  const handleCommitManualAudit = async () => {
    setIsSubmitting(true);
    setError('');
    try {
      await createSnapshot(
        `Before Booth Audit (${auditBoothScope === 'All' ? 'All Booths' : auditBoothScope})`,
        false
      );

      const nowIso = new Date().toISOString();
      const todayStr = nowIso.split('T')[0];
      const workingItems: PalletItem[] = [];
      const extraSplits: PalletItem[] = [];
      let scannedTotalUnits = 0;
      let stolenUnits = 0;
      let damagedUnits = 0;

      for (const item of items) {
        const inPallet =
          !pallet ||
          pallet.id === 'ALL' ||
          pallet.id === 'master-dashboard' ||
          item.palletId === pallet.id;
        const inBooth =
          auditBoothScope === 'All' ||
          (auditBoothScope === 'Unassigned'
            ? !normalizeBoothNumber(item.boothNumber)
            : isItemInBoothScope(item.boothNumber, auditBoothScope, { allowLegacy713Alias }));

        if (!inPallet || !inBooth) {
          workingItems.push(item);
          continue;
        }

        const audited = isItemAudited(item.id);
        const origQty = Math.max(1, Number(item.quantity) || 1);
        const baseSku = getBaseSku(item.sku);
        const rootId = item.rootId || getItemRootId(item) || item.id;
        const cleanReportNum = policeReportNumber.trim() || item.policeReportNumber;
        const cleanReportUrl = policeReportUrl || item.policeReportUrl;
        const cleanReportFile = policeReportFileName || item.policeReportFileName;

        if (!audited && item.status === 'Active' && unscannedAction !== 'keep_active') {
          const targetStatus: PalletItem['status'] =
            unscannedAction === 'mark_sold'
              ? 'Sold'
              : unscannedAction === 'mark_stolen'
                ? 'Stolen'
                : 'Damaged';
          if (targetStatus === 'Stolen') stolenUnits += origQty;
          if (targetStatus === 'Damaged') damagedUnits += origQty;

          const updated: PalletItem =
            targetStatus === 'Sold'
              ? ensureSoldDate(
                  {
                    ...item,
                    rootId,
                    status: 'Sold',
                    sku: `${baseSku}-SOLD`,
                    soldPrice: item.soldPrice ?? item.resaleValue ?? 0,
                    dateUpdated: nowIso,
                    auditNotes: `[Audit ${todayStr}] Missing during audit — marked Sold`,
                  },
                  nowIso
                )
              : {
                  ...item,
                  rootId,
                  status: targetStatus,
                  condition: targetStatus === 'Damaged' ? 'Damaged' : item.condition,
                  sku: `${baseSku}${getStatusSkuSuffix(targetStatus)}`,
                  soldPrice: null,
                  dateSold: undefined,
                  dateUpdated: nowIso,
                  ...(targetStatus === 'Stolen' && cleanReportNum
                    ? {
                        policeReportNumber: cleanReportNum,
                        policeReportUrl: cleanReportUrl,
                        policeReportFileName: cleanReportFile,
                      }
                    : {}),
                  auditNotes: `[Audit ${todayStr}] Missing during audit — marked ${targetStatus}`,
                };
          workingItems.push(updated);
          continue;
        }

        if (!audited) {
          workingItems.push(item);
          continue;
        }

        const bd = getItemBreakdown(item.id, origQty, item.status);
        scannedTotalUnits += bd.active + bd.sold + bd.stolen + bd.damaged;
        stolenUnits += bd.stolen;
        damagedUnits += bd.damaged;

        const rawSegments: Array<{ status: PalletItem['status']; qty: number }> = [
          { status: 'Active', qty: bd.active },
          { status: 'Sold', qty: bd.sold },
          { status: 'Stolen', qty: bd.stolen },
          { status: 'Damaged', qty: bd.damaged },
        ];
        const segments = rawSegments.filter((s) => s.qty > 0);

        if (segments.length === 0) {
          workingItems.push(item);
          continue;
        }

        segments.forEach((seg, segIdx) => {
          const isPrimary = segIdx === 0;
          const segSku =
            seg.status === 'Active' ? baseSku : `${baseSku}${getStatusSkuSuffix(seg.status)}`;
          const record: PalletItem =
            seg.status === 'Sold'
              ? ensureSoldDate(
                  {
                    ...item,
                    id: isPrimary ? item.id : `${rootId}-sold-${Date.now()}-${segIdx}`,
                    rootId,
                    sku: segSku,
                    status: 'Sold',
                    quantity: seg.qty,
                    soldPrice: item.soldPrice ?? item.resaleValue ?? 0,
                    dateUpdated: nowIso,
                    auditNotes: `[Audit ${todayStr}] ${seg.qty} unit(s) marked Sold`,
                  },
                  nowIso
                )
              : {
                  ...item,
                  id: isPrimary
                    ? item.id
                    : `${rootId}-${seg.status.toLowerCase()}-${Date.now()}-${segIdx}`,
                  rootId,
                  sku: segSku,
                  status: seg.status,
                  condition: seg.status === 'Damaged' ? 'Damaged' : item.condition,
                  quantity: seg.qty,
                  soldPrice: null,
                  dateSold: undefined,
                  dateUpdated: nowIso,
                  ...(seg.status === 'Stolen' && cleanReportNum
                    ? {
                        policeReportNumber: cleanReportNum,
                        policeReportUrl: cleanReportUrl,
                        policeReportFileName: cleanReportFile,
                      }
                    : {}),
                  auditNotes: `[Audit ${todayStr}] ${seg.qty} unit(s) ${seg.status}`,
                };

          if (isPrimary) workingItems.push(record);
          else extraSplits.push(record);
        });
      }

      let finalItems = [...workingItems, ...extraSplits];
      let swapNotes: string[] = [];
      if (approvedSmartSwaps.length > 0) {
        const swapRes = applyApprovedSmartTagSwaps({
          finalItems,
          approvedProposals: approvedSmartSwaps,
          todayStr,
          nowIso,
        });
        finalItems = swapRes.updatedItems;
        swapNotes = swapRes.swapSummaryNotes;
      }

      const resolvedBooth =
        auditBoothScope !== 'All' && auditBoothScope !== 'Unassigned'
          ? auditBoothScope
          : undefined;

      const summaryNote = [
        notes.trim() ||
          `Audit completed (${verifiedCount} verified, ${unscannedCount} unscanned -> ${unscannedAction})`,
        swapNotes.length > 0 ? `Smart Tag-Swaps: ${swapNotes.join('; ')}` : '',
      ]
        .filter(Boolean)
        .join(' | ');

      const newLog: AuditLog = {
        id: `audit-${Date.now()}`,
        palletId: pallet?.id || 'master-dashboard',
        date: nowIso,
        itemsScanned: scannedTotalUnits || verifiedCount,
        itemsLost: damagedUnits,
        itemsDamaged: damagedUnits,
        itemsStolen: stolenUnits,
        ...(resolvedBooth ? { boothNumber: resolvedBooth } : {}),
        ...(policeReportNumber.trim() ? { policeReportNumber: policeReportNumber.trim() } : {}),
        ...(policeReportUrl ? { policeReportUrl } : {}),
        ...(policeReportFileName ? { policeReportFileName } : {}),
        notes: summaryNote,
      };

      await addAuditLog(newLog, finalItems);
      onAuditSaved?.(newLog);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save audit.');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!isOpen) return null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="audit-scanner-modal-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onPointerDown={(e) => {
        if (e.target === dialogRef.current) {
          const rect = dialogRef.current.getBoundingClientRect();
          if (
            e.clientX < rect.left ||
            e.clientX > rect.right ||
            e.clientY < rect.top ||
            e.clientY > rect.bottom
          ) {
            onClose();
          }
        }
      }}
      className="m-auto w-[min(100dvw-0.75rem,68rem)] max-h-[94dvh] rounded-2xl border border-cyan-500/30 bg-[#0b1020] text-slate-100 p-0 shadow-2xl overscroll-contain backdrop:bg-slate-950/80 backdrop:backdrop-blur-sm backdrop:overflow-hidden backdrop:overscroll-contain overflow-hidden"
    >
      <div className="flex flex-col flex-1 min-h-0 h-full min-w-0">
        {/* Header */}
        <header className="px-4 sm:px-6 py-4 bg-[#11182c] border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 rounded-xl bg-cyan-500/15 border border-cyan-400/30 text-cyan-300 shrink-0">
              <QrCode className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h1
                id="audit-scanner-modal-title"
                className="text-base sm:text-lg font-bold text-white truncate"
              >
                Booth Stock Audit Scanner
              </h1>
              <p className="text-xs text-slate-400 truncate">
                {pallet ? pallet.name : 'All Inventory'} · {verifiedCount}/{checklistPool.length} verified
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setSoundEnabled((s) => !s)}
              className="touch-target px-3 py-1.5 rounded-xl bg-slate-800/80 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
              aria-label={soundEnabled ? 'Mute scan beep' : 'Enable scan beep'}
            >
              {soundEnabled ? (
                <Volume2 className="w-4 h-4 text-lime-400" aria-hidden="true" />
              ) : (
                <VolumeX className="w-4 h-4 text-slate-400" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">{soundEnabled ? 'Beep On' : 'Muted'}</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="touch-target p-2 rounded-xl bg-slate-800/80 hover:bg-slate-700 text-slate-300 hover:text-white cursor-pointer"
              aria-label="Close Audit Scanner"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* Scope & Mode Tabs */}
        <div className="px-4 sm:px-6 py-2.5 bg-[#0f172a] border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shrink-0 min-w-0">
          <div
            role="tablist"
            aria-label="Audit scanner modes"
            className="flex items-center gap-1.5 overflow-x-auto pb-0.5"
          >
            {(
              [
                { id: 'scan', label: 'Camera QR Scan', icon: Camera },
                { id: 'list', label: `Checklist (${checklistPool.length})`, icon: ClipboardCheck },
                { id: 'csv', label: 'CSV Booth Audit', icon: FileSpreadsheet },
                { id: 'finish', label: 'Review & Commit', icon: CheckCircle2 },
              ] as const
            ).map((t) => {
              const Icon = t.icon;
              const selected = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setActiveTab(t.id)}
                  className={`flex-none px-3 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 border transition-colors cursor-pointer whitespace-nowrap ${
                    selected
                      ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/50'
                      : 'bg-slate-900/60 text-slate-400 border-slate-800 hover:text-slate-200'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <select
              aria-label="Audit Booth Scope"
              value={auditBoothScope}
              onChange={(e) => setAuditBoothScope(e.target.value)}
              className="min-w-0 w-full sm:w-auto max-w-full px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs font-semibold text-slate-100"
            >
              <option value="All">All Booths / Stock</option>
              {stores.map((s) => (
                <option key={s.boothNumber} value={s.boothNumber}>
                  {formatBoothOptionLabel(s)}
                </option>
              ))}
              <option value="Unassigned">Unassigned Backstock</option>
            </select>

            {(auditBoothScope === '713-CRA' || auditBoothScope === '713') && (
              <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-cyan-500/10 border border-cyan-500/30 text-[11px] font-semibold text-cyan-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowLegacy713Alias}
                  onChange={(e) => setAllowLegacy713Alias(e.target.checked)}
                  className="accent-cyan-400"
                />
                <span>Include legacy &apos;713&apos;</span>
              </label>
            )}
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden p-4 sm:p-6 space-y-4">
          {error && (
            <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {/* Smart Tag-Swap Banner */}
          {smartSwapProposals.length > 0 && (
            <div className="p-3.5 rounded-xl bg-violet-500/15 border border-violet-400/40 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-violet-200 inline-flex items-center gap-1.5">
                  <RefreshCw className="w-4 h-4" aria-hidden="true" />
                  Smart Tag-Swap Detected ({approvedSmartSwaps.length}/{smartSwapProposals.length} approved)
                </span>
              </div>
              <div className="space-y-1.5">
                {smartSwapProposals.map((p) => {
                  const approved = !skippedSwapSoldIds.includes(p.soldTagItem.id);
                  return (
                    <label
                      key={p.soldTagItem.id}
                      className="flex items-start gap-2 text-xs text-slate-200 bg-slate-900/60 p-2 rounded-lg border border-violet-500/20 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={approved}
                        onChange={() =>
                          setSkippedSwapSoldIds((prev) =>
                            prev.includes(p.soldTagItem.id)
                              ? prev.filter((id) => id !== p.soldTagItem.id)
                              : [...prev, p.soldTagItem.id]
                          )
                        }
                        className="mt-0.5 accent-violet-400"
                      />
                      <span>
                        Restore <strong>{p.soldTagItem.sku}</strong> to Active &amp; transfer Sold
                        status{p.soldPrice !== null ? ` ($${p.soldPrice.toFixed(2)})` : ''} to
                        unscanned sibling <strong>{p.activeSiblingItem.sku}</strong>.
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          {/* TAB: CAMERA SCAN */}
          {activeTab === 'scan' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-7 space-y-3">
                <div className="relative aspect-[4/3] bg-slate-950 rounded-2xl border border-slate-800 overflow-hidden flex items-center justify-center">
                  <video
                    ref={videoRef}
                    playsInline
                    muted
                    className={`w-full h-full object-cover transition-transform ${getVideoZoomScaleClass(softwareScale)} ${
                      cameraActive ? 'block' : 'hidden'
                    }`}
                  />
                  <canvas ref={scanCanvasRef} className="hidden" />

                  {!cameraActive && (
                    <div className="text-center p-6 space-y-3">
                      <ScanLine className="w-10 h-10 text-cyan-400 mx-auto opacity-80" aria-hidden="true" />
                      <p className="text-sm font-semibold text-slate-200">
                        Scan Neon Pallets QR Tags or Retail Barcodes
                      </p>
                      {cameraError && (
                        <p className="text-xs text-amber-300 max-w-sm mx-auto">{cameraError}</p>
                      )}
                      <div className="flex flex-wrap justify-center gap-2">
                        <button
                          type="button"
                          onClick={startScannerCamera}
                          className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Camera className="w-4 h-4" aria-hidden="true" />
                          <span>Start Rear Camera</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => labelPhotoInputRef.current?.click()}
                          className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Upload className="w-4 h-4" aria-hidden="true" />
                          <span>Scan From Photo</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {cameraActive && (
                    <div className="absolute inset-x-3 bottom-3 flex flex-wrap items-center justify-between gap-2 bg-slate-950/75 backdrop-blur-sm px-3 py-2 rounded-xl border border-slate-800">
                      <div className="flex items-center gap-1.5">
                        {[1, 1.5, 2].map((z) => (
                          <button
                            key={z}
                            type="button"
                            onClick={() => handleZoomStep(z)}
                            className={`px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer ${
                              Math.abs(cameraZoom - z) < 0.2
                                ? 'bg-cyan-500 text-slate-950'
                                : 'bg-slate-800 text-slate-300'
                            }`}
                          >
                            {z}x
                          </button>
                        ))}
                        {supportsTorch && (
                          <button
                            type="button"
                            onClick={handleToggleTorch}
                            className={`px-2.5 py-1 rounded-lg text-xs font-bold inline-flex items-center gap-1 cursor-pointer ${
                              torchOn
                                ? 'bg-amber-400 text-slate-950'
                                : 'bg-slate-800 text-slate-300'
                            }`}
                            aria-label="Toggle flashlight"
                          >
                            <Flashlight className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={stopScannerCamera}
                        className="px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold cursor-pointer"
                      >
                        Stop Camera
                      </button>
                    </div>
                  )}

                  <input
                    ref={labelPhotoInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      void handleLabelPhotoUpload(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                </div>

                {scanBanner && (
                  <div
                    className={`p-3 rounded-xl border text-xs ${
                      scanBanner.tone === 'ok'
                        ? 'bg-lime-500/15 border-lime-400/40 text-lime-200'
                        : scanBanner.tone === 'swap'
                          ? 'bg-violet-500/15 border-violet-400/40 text-violet-200'
                          : scanBanner.tone === 'dup'
                            ? 'bg-cyan-500/15 border-cyan-400/40 text-cyan-200'
                            : 'bg-amber-500/15 border-amber-400/40 text-amber-200'
                    }`}
                  >
                    <div className="font-bold">{scanBanner.title}</div>
                    <div className="text-[11px] opacity-90">{scanBanner.detail}</div>
                  </div>
                )}

                <form onSubmit={handleManualScanSubmit} className="flex gap-2">
                  <input
                    type="text"
                    value={manualScanInput}
                    onChange={(e) => setManualScanInput(e.target.value)}
                    placeholder="Type or paste QR payload (ID:...|SKU:...|U:1), SKU, or UPC..."
                    className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white placeholder:text-slate-500"
                  />
                  <button
                    type="submit"
                    className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-extrabold cursor-pointer shrink-0"
                  >
                    Verify
                  </button>
                </form>
              </div>

              <div className="lg:col-span-5 bg-[#11182c] border border-slate-800 rounded-2xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                    Recent Scans ({recentQueue.length})
                  </h2>
                  <span className="text-xs font-mono text-cyan-300">
                    {verifiedCount}/{checklistPool.length} verified
                  </span>
                </div>
                {recentQueue.length === 0 ? (
                  <p className="text-xs text-slate-500 py-8 text-center">
                    Point camera at a Neon Pallets QR label or verify manually to start logging scans.
                  </p>
                ) : (
                  <ul className="divide-y divide-slate-800 max-h-72 overflow-y-auto">
                    {recentQueue.map((q) => (
                      <li key={q.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <div className="font-mono font-bold text-cyan-300 truncate">{q.sku}</div>
                          <div className="text-slate-300 truncate">{q.name}</div>
                        </div>
                        <div className="text-right shrink-0">
                          <span className="px-2 py-0.5 rounded-md bg-lime-500/15 text-lime-300 font-bold text-[11px]">
                            {q.status}
                          </span>
                          <div className="text-[10px] text-slate-500 mt-0.5">{q.time}</div>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}

          {/* TAB: CHECKLIST */}
          {activeTab === 'list' && (
            <div className="space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter checklist by SKU, item name, or booth..."
                    className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      { id: 'all', label: `All (${checklistPool.length})` },
                      { id: 'unscanned', label: `Unscanned (${unscannedCount})` },
                      { id: 'verified', label: `Verified (${verifiedCount})` },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setScanFilterTab(f.id)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold border cursor-pointer ${
                        scanFilterTab === f.id
                          ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/40'
                          : 'bg-slate-900 text-slate-400 border-slate-800'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                  <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-800 text-xs text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={showAllStatuses}
                      onChange={(e) => setShowAllStatuses(e.target.checked)}
                      className="accent-cyan-400"
                    />
                    <span>Show Non-Active</span>
                  </label>
                </div>
              </div>

              <div className="space-y-2">
                {filteredChecklist.slice(0, 120).map((item) => {
                  const audited = isItemAudited(item.id);
                  const currentStatus = scannedItems[item.id] || item.status;
                  const bd = getItemBreakdown(item.id, item.quantity || 1, item.status);
                  const isExpanded = expandedItemIds.includes(item.id);
                  const imgSrc = getRenderableImageSrc(parseImageUrls(item.imageUrl)[0]);

                  return (
                    <div
                      key={item.id}
                      className={`p-3 rounded-xl border transition-colors ${
                        audited
                          ? 'bg-lime-500/5 border-lime-500/30'
                          : 'bg-[#11182c] border-slate-800'
                      }`}
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                        <div className="flex items-start gap-2.5 min-w-0">
                          {imgSrc ? (
                            <img
                              src={imgSrc}
                              alt={item.name}
                              className="w-11 h-11 rounded-lg object-cover border border-slate-700 shrink-0"
                            />
                          ) : (
                            <div className="w-11 h-11 rounded-lg bg-slate-900 border border-slate-800 flex items-center justify-center text-[10px] font-mono text-slate-500 shrink-0">
                              {isLegacyAttachmentUrl(item.imageUrl) ? 'LEG' : 'IMG'}
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono text-[11px] font-bold px-1.5 py-0.5 rounded bg-slate-800 text-cyan-300">
                                {item.sku}
                              </span>
                              <span className="text-[11px] text-slate-400">
                                Qty {item.quantity || 1} · ${Number(item.resaleValue || 0).toFixed(2)}
                              </span>
                              {item.boothNumber && (
                                <span className="text-[11px] px-1.5 py-0.5 rounded bg-slate-800/80 text-slate-300">
                                  {formatBoothShortLabel(item.boothNumber, stores)}
                                </span>
                              )}
                            </div>
                            <div className="text-xs font-semibold text-white mt-0.5 break-words">
                              {item.name}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          {(['Active', 'Sold', 'Stolen', 'Damaged'] as const).map((st) => (
                            <button
                              key={st}
                              type="button"
                              onClick={() => setItemStatusQuick(item, st)}
                              className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border cursor-pointer ${
                                audited && currentStatus === st
                                  ? st === 'Active'
                                    ? 'bg-lime-500 text-slate-950 border-lime-400'
                                    : st === 'Sold'
                                      ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                                      : st === 'Stolen'
                                        ? 'bg-rose-500 text-white border-rose-400'
                                        : 'bg-amber-500 text-slate-950 border-amber-400'
                                  : 'bg-slate-900 text-slate-300 border-slate-700 hover:border-slate-500'
                              }`}
                            >
                              {st}
                            </button>
                          ))}
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedItemIds((prev) =>
                                prev.includes(item.id)
                                  ? prev.filter((id) => id !== item.id)
                                  : [...prev, item.id]
                              )
                            }
                            className="p-1.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-300 cursor-pointer"
                            aria-label="Toggle split and evidence options"
                          >
                            {isExpanded ? (
                              <ChevronUp className="w-4 h-4" aria-hidden="true" />
                            ) : (
                              <ChevronDown className="w-4 h-4" aria-hidden="true" />
                            )}
                          </button>
                        </div>
                      </div>

                      {isExpanded && (
                        <div className="mt-3 pt-3 border-t border-slate-800 grid grid-cols-2 sm:grid-cols-5 gap-2 items-end">
                          {(
                            [
                              { key: 'active', label: 'Active Qty' },
                              { key: 'sold', label: 'Sold Qty' },
                              { key: 'stolen', label: 'Stolen Qty' },
                              { key: 'damaged', label: 'Damaged Qty' },
                            ] as const
                          ).map((f) => (
                            <label key={f.key} className="text-[11px] text-slate-400 space-y-1">
                              <span className="block">{f.label}</span>
                              <input
                                type="number"
                                min={0}
                                value={bd[f.key]}
                                onChange={(e) =>
                                  updateBreakdownField(item, f.key, Number(e.target.value))
                                }
                                className="w-full px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white font-mono"
                              />
                            </label>
                          ))}

                          <div className="col-span-2 sm:col-span-1 flex flex-col gap-1">
                            <label className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] font-bold text-slate-200 inline-flex items-center justify-center gap-1 cursor-pointer">
                              <Camera className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Damage Photo</span>
                              <input
                                type="file"
                                accept="image/*"
                                className="hidden"
                                onChange={(e) => {
                                  void handleUploadItemDamagePhoto(item, e.target.files?.[0]);
                                  e.target.value = '';
                                }}
                              />
                            </label>
                            {parseImageUrls(damagePhotos[item.id] ?? item.imageUrl).length > 0 && (
                              <button
                                type="button"
                                onClick={() => void handleRemoveItemDamagePhoto(item, 0)}
                                className="text-[10px] text-rose-300 underline text-center cursor-pointer"
                              >
                                Remove photo 1
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
                {filteredChecklist.length === 0 && (
                  <p className="text-xs text-slate-500 text-center py-8">
                    No inventory items match the current booth/search filter.
                  </p>
                )}
              </div>
            </div>
          )}

          {/* TAB: CSV BOOTH AUDIT RECONCILER */}
          {activeTab === 'csv' && (
            <div className="space-y-4">
              <div className="bg-[#11182c] border border-slate-800 rounded-2xl p-4 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold text-white">
                      CSV Booth Stock List Reconciler
                    </h2>
                    <p className="text-xs text-slate-400">
                      Upload or paste a physical booth inventory count CSV to match Active stock and handle unlisted items safely.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => csvInputRef.current?.click()}
                    className="px-3.5 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                  >
                    <Upload className="w-4 h-4" aria-hidden="true" />
                    <span>{csvFileName ? `Loaded: ${csvFileName}` : 'Upload Audit CSV'}</span>
                  </button>
                  <input
                    ref={csvInputRef}
                    type="file"
                    accept=".csv,.tsv,.txt"
                    className="hidden"
                    onChange={(e) => {
                      void handleUploadCsvFile(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                </div>

                <textarea
                  rows={4}
                  value={csvRawText}
                  onChange={(e) => setCsvRawText(e.target.value)}
                  placeholder="Or paste CSV rows: Description, Qty, SKU, Price..."
                  className="w-full rounded-xl bg-slate-900 border border-slate-700 p-3 text-xs font-mono text-slate-100"
                />

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 min-w-0">
                  <label className="text-xs text-slate-300 space-y-1 min-w-0">
                    <span className="block font-semibold">Target Booth</span>
                    <select
                      value={csvBooth}
                      onChange={(e) => setCsvBooth(e.target.value)}
                      className="min-w-0 w-full max-w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                    >
                      {stores.map((s) => (
                        <option key={s.boothNumber} value={s.boothNumber}>
                          {formatBoothOptionLabel(s)}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="text-xs text-slate-300 space-y-1 min-w-0">
                    <span className="block font-semibold">Unlisted Active Items Action</span>
                    <select
                      value={csvUnlistedAction}
                      onChange={(e) => setCsvUnlistedAction(e.target.value as UnlistedAuditAction)}
                      className="min-w-0 w-full max-w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                    >
                      <option value="mark_sold">Mark Unlisted as Sold</option>
                      <option value="mark_stolen">Mark Unlisted as Stolen</option>
                      <option value="mark_damaged">Mark Unlisted as Damaged</option>
                      <option value="keep_active">Keep Unlisted Active</option>
                    </select>
                  </label>

                  <div className="flex flex-col justify-end gap-1.5 text-xs">
                    <label className="inline-flex items-center gap-2 text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={csvScopeToBoothOnly}
                        onChange={(e) => setCsvScopeToBoothOnly(e.target.checked)}
                        className="accent-cyan-400"
                      />
                      <span>Strict Booth Isolation (`scopeToBoothOnly`)</span>
                    </label>
                    <label className="inline-flex items-center gap-2 text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={csvCreateMissing}
                        onChange={(e) => setCsvCreateMissing(e.target.checked)}
                        className="accent-cyan-400"
                      />
                      <span>Create unmatched rows as new Active stock</span>
                    </label>
                  </div>
                </div>
              </div>

              {csvPreview && (
                <div className="bg-[#11182c] border border-cyan-500/30 rounded-2xl p-4 space-y-3">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                    <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800">
                      <div className="text-slate-400">CSV Rows</div>
                      <div className="text-lg font-bold text-white">{csvPreview.stats.csvRowCount}</div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800">
                      <div className="text-slate-400">Matched Active</div>
                      <div className="text-lg font-bold text-lime-300">
                        {csvPreview.stats.matchedExistingCount}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800">
                      <div className="text-slate-400">Unlisted in Scope</div>
                      <div className="text-lg font-bold text-amber-300">
                        {csvPreview.stats.unlistedActiveItemsCount}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800">
                      <div className="text-slate-400">Sold / Stolen / Dmg</div>
                      <div className="text-sm font-bold text-cyan-300">
                        {csvPreview.stats.newlyMarkedSoldUnits} / {csvPreview.stats.newlyMarkedStolenUnits} /{' '}
                        {csvPreview.stats.newlyMarkedDamagedUnits}
                      </div>
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={handleApplyCsvReconcile}
                      className="px-4 py-2.5 rounded-xl bg-lime-400 hover:bg-lime-300 disabled:opacity-50 text-slate-950 text-xs font-extrabold inline-flex items-center gap-2 cursor-pointer"
                    >
                      {isSubmitting ? (
                        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                      ) : (
                        <Check className="w-4 h-4" aria-hidden="true" />
                      )}
                      <span>Commit Booth CSV Audit ({csvPreview.detectedBoothNumber})</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB: FINISH & COMMIT */}
          {activeTab === 'finish' && (
            <div className="space-y-4">
              <div className="bg-[#11182c] border border-slate-800 rounded-2xl p-4 space-y-3">
                <h2 className="text-sm font-bold text-white">
                  Missing / Unscanned Items Policy ({unscannedCount} unscanned)
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                  {(
                    [
                      { id: 'keep_active', label: 'Keep Unscanned Active' },
                      { id: 'mark_sold', label: 'Mark Missing as Sold' },
                      { id: 'mark_stolen', label: 'Mark Missing as Stolen' },
                      { id: 'mark_damaged', label: 'Mark Missing as Damaged' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setUnscannedAction(opt.id)}
                      className={`p-2.5 rounded-xl border text-xs font-bold text-left cursor-pointer ${
                        unscannedAction === opt.id
                          ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                          : 'bg-slate-900 border-slate-800 text-slate-300'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="bg-[#11182c] border border-slate-800 rounded-2xl p-4 space-y-3">
                <h2 className="text-sm font-bold text-white inline-flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4 text-rose-400" aria-hidden="true" />
                  <span>Police Report &amp; Session Audit Notes</span>
                </h2>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="text-xs text-slate-300 space-y-1">
                    <span className="block">Police Report / Case # (Optional)</span>
                    <input
                      type="text"
                      value={policeReportNumber}
                      onChange={(e) => setPoliceReportNumber(e.target.value)}
                      placeholder="e.g. CPD-2026-0419"
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white"
                    />
                  </label>
                  <div className="text-xs text-slate-300 space-y-1">
                    <span className="block">Police Report File (PDF / Photo)</span>
                    <button
                      type="button"
                      onClick={() => policeInputRef.current?.click()}
                      className="w-full px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs text-slate-200 inline-flex items-center gap-2 cursor-pointer"
                    >
                      <Paperclip className="w-4 h-4 text-cyan-300" aria-hidden="true" />
                      <span className="truncate">
                        {policeReportFileName || 'Attach Police Report'}
                      </span>
                    </button>
                    <input
                      ref={policeInputRef}
                      type="file"
                      accept=".pdf,image/*"
                      className="hidden"
                      onChange={(e) => {
                        void handleUploadPoliceReport(e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                  </div>
                </div>

                <label className="block text-xs text-slate-300 space-y-1">
                  <span className="block">Audit Session Notes</span>
                  <textarea
                    rows={3}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Summary of booth audit findings..."
                    className="w-full rounded-xl bg-slate-900 border border-slate-700 p-3 text-xs text-white"
                  />
                </label>

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={handleCommitManualAudit}
                    className="px-5 py-2.5 rounded-xl bg-lime-400 hover:bg-lime-300 disabled:opacity-50 text-slate-950 text-xs font-extrabold inline-flex items-center gap-2 cursor-pointer"
                  >
                    {isSubmitting ? (
                      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <FileText className="w-4 h-4" aria-hidden="true" />
                    )}
                    <span>Save Audit Log &amp; Update Inventory</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
