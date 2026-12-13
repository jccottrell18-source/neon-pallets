export type CameraErrorCode =
  | 'PERMISSION_DENIED'
  | 'NO_CAMERA'
  | 'UNSUPPORTED'
  | 'IN_USE'
  | 'UNKNOWN';

export interface CameraError {
  ok: false;
  code: CameraErrorCode;
  message: string;
}

export interface CameraStreamCapabilities {
  supportsTorch: boolean;
  supportsZoom: boolean;
  minZoom: number;
  maxZoom: number;
  currentZoom: number;
  supportsContinuousFocus: boolean;
  deviceId: string | null;
}

export interface CameraSession {
  stream: MediaStream;
  activeZoom: number;
  hardwareZoom: number;
  softwareScale: number;
  minZoom: number;
  maxZoom: number;
  supportsHardwareZoom: boolean;
  supportsTorch: boolean;
  ultraWideDeviceId: string | null;
  standardRearDeviceId: string | null;
  alternateRearDeviceIds: string[];
  activeDeviceId: string | null;
  zoomStatusNote: string;
}

export type StartCameraResult =
  | {
      ok: true;
      session: CameraSession;
    }
  | CameraError;

export interface CapturedFrameResult {
  dataUrl: string;
  base64: string;
  mimeType: string;
  width: number;
  height: number;
}

const ULTRA_WIDE_LABEL_RE =
  /\b(ultra[- ]?wide|0\.5\s*x?|0\.6\s*x?|wide[- ]?angle|super[- ]?wide|camera2?\s*[23]\b.*facing\s*back|back\s*ultra)\b/i;
const PRIMARY_REAR_LABEL_RE =
  /\b(camera2?\s*0\b.*facing\s*back|back\s*camera\s*1\b|back\s*dual|main\s*camera)\b/i;
const BACK_CAMERA_LABEL_RE = /\b(back|rear|environment|trasera|arrière|rück)\b/i;
const FRONT_CAMERA_LABEL_RE = /\b(front|user|selfie|facetime|delantera|avant)\b/i;
const TELE_LABEL_RE = /\b(tele|telephoto|periscope|3x|5x|10x)\b/i;

export function classifyCameraError(err: unknown): CameraError {
  if (!err || typeof err !== 'object') {
    return {
      ok: false,
      code: 'UNKNOWN',
      message: 'Unable to access camera. You can upload or choose a photo file instead.',
    };
  }
  const e = err as { name?: string; message?: string };
  const name = String(e.name || '');
  const msg = String(e.message || '');

  if (
    name === 'NotAllowedError' ||
    name === 'PermissionDeniedError' ||
    /permission|denied|not allowed/i.test(msg)
  ) {
    return {
      ok: false,
      code: 'PERMISSION_DENIED',
      message:
        'Camera permission was denied. Enable camera access in browser settings or upload a photo file.',
    };
  }

  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || /no camera|not found/i.test(msg)) {
    return {
      ok: false,
      code: 'NO_CAMERA',
      message: 'No rear camera was detected on this device. Use photo upload instead.',
    };
  }

  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return {
      ok: false,
      code: 'IN_USE',
      message:
        'Camera is currently in use by another app or tab. Close it and retry, or upload a photo.',
    };
  }

  if (name === 'OverconstrainedError' || name === 'NotSupportedError' || name === 'SecurityError') {
    return {
      ok: false,
      code: 'UNSUPPORTED',
      message:
        'Camera streaming is not supported in this context (HTTPS required). Upload a photo file instead.',
    };
  }

  return {
    ok: false,
    code: 'UNKNOWN',
    message: msg || 'Camera failed to start. Use photo file upload instead.',
  };
}

export function stopMediaStream(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  try {
    stream.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {
        // Ignore track stop errors
      }
    });
  } catch {
    // Ignore stream stop errors
  }
}

export function getStreamCapabilities(
  stream: MediaStream | null | undefined
): CameraStreamCapabilities {
  const empty: CameraStreamCapabilities = {
    supportsTorch: false,
    supportsZoom: false,
    minZoom: 1,
    maxZoom: 1,
    currentZoom: 1,
    supportsContinuousFocus: false,
    deviceId: null,
  };
  if (!stream) return empty;

  try {
    const track = stream.getVideoTracks()[0];
    if (!track) return empty;
    const caps = (typeof track.getCapabilities === 'function' ? track.getCapabilities() : {}) as Record<
      string,
      unknown
    >;
    const settings = (typeof track.getSettings === 'function' ? track.getSettings() : {}) as Record<
      string,
      unknown
    >;

    const zoomCap = caps?.zoom as { min?: number; max?: number } | undefined;
    const minZoom = typeof zoomCap?.min === 'number' ? zoomCap.min : 1;
    const maxZoom = typeof zoomCap?.max === 'number' ? zoomCap.max : 1;
    const currentZoom = typeof settings?.zoom === 'number' ? settings.zoom : 1;

    return {
      supportsTorch: Boolean(caps?.torch),
      supportsZoom: Boolean(zoomCap && maxZoom > minZoom + 0.01),
      minZoom,
      maxZoom,
      currentZoom,
      supportsContinuousFocus:
        Array.isArray(caps?.focusMode) && caps.focusMode.includes('continuous'),
      deviceId: typeof settings?.deviceId === 'string' ? settings.deviceId : null,
    };
  } catch {
    return empty;
  }
}

export function supportsStreamTorch(stream: MediaStream | null | undefined): boolean {
  return getStreamCapabilities(stream).supportsTorch;
}

export async function setStreamTorch(
  stream: MediaStream | null | undefined,
  enabled: boolean
): Promise<boolean> {
  if (!stream) return false;
  try {
    const track = stream.getVideoTracks()[0];
    if (!track || typeof track.applyConstraints !== 'function') return false;
    await track.applyConstraints({
      advanced: [{ torch: enabled } as MediaTrackConstraintSet],
    });
    return true;
  } catch {
    return false;
  }
}

export async function enableContinuousCameraFocus(
  stream: MediaStream | null | undefined
): Promise<void> {
  if (!stream) return;
  try {
    const track = stream.getVideoTracks()[0];
    if (!track || typeof track.getCapabilities !== 'function') return;
    const caps = track.getCapabilities() as Record<string, unknown>;
    if (Array.isArray(caps?.focusMode) && caps.focusMode.includes('continuous')) {
      await track.applyConstraints({
        advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
      });
    }
  } catch {
    // Ignore unsupported focus mode
  }
}

async function applyTrackZoom(stream: MediaStream, targetZoom: number): Promise<number | null> {
  try {
    const track = stream.getVideoTracks()[0];
    if (!track || typeof track.getCapabilities !== 'function') return null;
    const caps = track.getCapabilities() as { zoom?: { min?: number; max?: number } };
    if (!caps?.zoom || typeof caps.zoom !== 'object') return null;
    const min = typeof caps.zoom.min === 'number' ? caps.zoom.min : 1;
    const max = typeof caps.zoom.max === 'number' ? caps.zoom.max : 1;
    if (max <= min + 0.01) return null;

    const clamped = Math.min(max, Math.max(min, targetZoom));
    try {
      await track.applyConstraints({
        advanced: [{ zoom: clamped } as MediaTrackConstraintSet],
      });
      return clamped;
    } catch {
      await track.applyConstraints({ zoom: clamped } as MediaTrackConstraints);
      return clamped;
    }
  } catch {
    return null;
  }
}

async function discoverRearLenses(): Promise<{
  ultraWideDeviceId: string | null;
  standardRearDeviceId: string | null;
  alternateRearDeviceIds: string[];
}> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
    return { ultraWideDeviceId: null, standardRearDeviceId: null, alternateRearDeviceIds: [] };
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const videoInputs = devices.filter((d) => d.kind === 'videoinput' && d.deviceId);
    if (videoInputs.length <= 1) {
      return {
        ultraWideDeviceId: null,
        standardRearDeviceId: videoInputs[0]?.deviceId || null,
        alternateRearDeviceIds: [],
      };
    }

    const explicitRear = videoInputs.filter(
      (d) => BACK_CAMERA_LABEL_RE.test(d.label) && !FRONT_CAMERA_LABEL_RE.test(d.label)
    );
    const nonFront = videoInputs.filter((d) => !FRONT_CAMERA_LABEL_RE.test(d.label));
    const pool = explicitRear.length > 0 ? explicitRear : nonFront.length > 0 ? nonFront : videoInputs;

    const ultraWide = pool.find((d) => ULTRA_WIDE_LABEL_RE.test(d.label)) || null;
    const primaryByLabel = pool.find(
      (d) =>
        d.deviceId !== ultraWide?.deviceId &&
        PRIMARY_REAR_LABEL_RE.test(d.label) &&
        !TELE_LABEL_RE.test(d.label)
    );
    const standardRear =
      primaryByLabel ||
      pool.find(
        (d) =>
          d.deviceId !== ultraWide?.deviceId &&
          !ULTRA_WIDE_LABEL_RE.test(d.label) &&
          !TELE_LABEL_RE.test(d.label)
      ) ||
      pool.find((d) => d.deviceId !== ultraWide?.deviceId) ||
      pool[0] ||
      null;

    const alternateRearDeviceIds = pool
      .map((d) => d.deviceId)
      .filter((id) => id && id !== standardRear?.deviceId);

    return {
      ultraWideDeviceId: ultraWide?.deviceId || null,
      standardRearDeviceId: standardRear?.deviceId || null,
      alternateRearDeviceIds,
    };
  } catch {
    return { ultraWideDeviceId: null, standardRearDeviceId: null, alternateRearDeviceIds: [] };
  }
}

function computeSoftwareScale(targetZoom: number, opticalZoom: number): number {
  if (targetZoom <= opticalZoom + 0.04) return 1;
  const raw = targetZoom / Math.max(0.25, opticalZoom);
  return Math.min(4, Math.max(1, Math.round(raw * 100) / 100));
}

export async function startRearCamera(
  preferredZoom = 1,
  mediaDevicesOverride?: Pick<MediaDevices, 'getUserMedia' | 'enumerateDevices'>
): Promise<StartCameraResult> {
  const mediaDevices =
    mediaDevicesOverride ||
    (typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined);

  if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
    return {
      ok: false,
      code: 'UNSUPPORTED',
      message:
        'Camera API is unavailable in this browser/context. Use photo upload instead.',
    };
  }

  let stream: MediaStream;
  try {
    stream = await mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1600 },
        height: { ideal: 1200 },
      },
      audio: false,
    });
  } catch (err) {
    return classifyCameraError(err);
  }

  const lenses = await discoverRearLenses();
  let caps = getStreamCapabilities(stream);
  let activeDeviceId = caps.deviceId || lenses.standardRearDeviceId || null;
  let resolvedUltraWideId = lenses.ultraWideDeviceId;
  let hardwareZoom = 1;
  let activeZoom = preferredZoom;
  let softwareScale = 1;
  let zoomStatusNote = '';

  if (caps.supportsZoom) {
    const applied = await applyTrackZoom(stream, preferredZoom);
    hardwareZoom = applied ?? caps.currentZoom;
    activeZoom = preferredZoom;
    softwareScale = computeSoftwareScale(preferredZoom, hardwareZoom);
  } else if (preferredZoom <= 0.65 && resolvedUltraWideId && resolvedUltraWideId !== activeDeviceId) {
    try {
      const uwStream = await mediaDevices.getUserMedia({
        video: {
          deviceId: { exact: resolvedUltraWideId },
          width: { ideal: 1600 },
          height: { ideal: 1200 },
        },
        audio: false,
      });
      stopMediaStream(stream);
      stream = uwStream;
      activeDeviceId = resolvedUltraWideId;
      caps = getStreamCapabilities(stream);
      hardwareZoom = 0.5;
      activeZoom = 0.5;
      softwareScale = 1;
    } catch {
      hardwareZoom = 1;
      activeZoom = 1;
      zoomStatusNote = 'Widest lens active (1x)';
    }
  } else {
    hardwareZoom = resolvedUltraWideId && activeDeviceId === resolvedUltraWideId ? 0.5 : 1;
    activeZoom = Math.max(hardwareZoom, preferredZoom);
    softwareScale = computeSoftwareScale(activeZoom, hardwareZoom);
  }

  await enableContinuousCameraFocus(stream);

  return {
    ok: true,
    session: {
      stream,
      activeZoom: Math.round(activeZoom * 10) / 10,
      hardwareZoom: Math.round(hardwareZoom * 10) / 10,
      softwareScale,
      minZoom: resolvedUltraWideId ? Math.min(0.5, caps.minZoom) : caps.minZoom,
      maxZoom: Math.max(caps.maxZoom, 2),
      supportsHardwareZoom: caps.supportsZoom || Boolean(resolvedUltraWideId),
      supportsTorch: caps.supportsTorch,
      ultraWideDeviceId: resolvedUltraWideId,
      standardRearDeviceId:
        lenses.standardRearDeviceId && lenses.standardRearDeviceId !== resolvedUltraWideId
          ? lenses.standardRearDeviceId
          : activeDeviceId !== resolvedUltraWideId
            ? activeDeviceId
            : lenses.standardRearDeviceId,
      alternateRearDeviceIds: lenses.alternateRearDeviceIds,
      activeDeviceId,
      zoomStatusNote,
    },
  };
}

export async function changeCameraZoomLevel(
  session: CameraSession,
  targetZoom: number
): Promise<CameraSession> {
  const cleanTarget = Math.round(targetZoom * 10) / 10;
  const caps = getStreamCapabilities(session.stream);

  let effectiveOpticalZoom = session.hardwareZoom || 1;
  if (caps.supportsZoom) {
    const applied = await applyTrackZoom(session.stream, cleanTarget);
    if (applied !== null) {
      effectiveOpticalZoom = applied;
    }
  }
  await enableContinuousCameraFocus(session.stream);

  const softwareScale = computeSoftwareScale(cleanTarget, effectiveOpticalZoom);
  return {
    ...session,
    activeZoom: cleanTarget,
    hardwareZoom: Math.round(effectiveOpticalZoom * 10) / 10,
    softwareScale,
    zoomStatusNote:
      !caps.supportsZoom && cleanTarget < 1
        ? 'Widest lens active (1x)'
        : '',
  };
}

export function getVideoZoomScaleClass(softwareScale: number | undefined): string {
  const s = Number(softwareScale) || 1;
  if (s <= 1.05) return 'scale-100';
  if (s <= 1.3) return 'scale-125';
  if (s <= 1.65) return 'scale-150';
  if (s <= 1.9) return 'scale-[1.75]';
  if (s <= 2.25) return 'scale-[2]';
  if (s <= 2.75) return 'scale-[2.5]';
  if (s <= 3.35) return 'scale-[3]';
  return 'scale-[4]';
}

export function drawZoomedVideoFrameToCanvas(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  softwareScale = 1,
  maxWidth = 1200
): boolean {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return false;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;

  const scale = Math.max(1, Math.min(4, Number(softwareScale) || 1));
  const cropW = Math.max(64, Math.floor(vw / scale));
  const cropH = Math.max(64, Math.floor(vh / scale));
  const sx = Math.floor((vw - cropW) / 2);
  const sy = Math.floor((vh - cropH) / 2);

  let outW = cropW;
  let outH = cropH;
  if (outW > maxWidth) {
    outH = Math.round((outH * maxWidth) / outW);
    outW = maxWidth;
  }

  canvas.width = outW;
  canvas.height = outH;
  ctx.drawImage(video, sx, sy, cropW, cropH, 0, 0, outW, outH);
  return true;
}

export function captureVideoFrameAsJpeg(
  video: HTMLVideoElement,
  opts?: { softwareScale?: number; maxWidth?: number; quality?: number; canvas?: HTMLCanvasElement }
): CapturedFrameResult | null {
  if (typeof document === 'undefined' && !opts?.canvas) return null;
  const canvas = opts?.canvas || document.createElement('canvas');
  const drawn = drawZoomedVideoFrameToCanvas(
    video,
    canvas,
    opts?.softwareScale ?? 1,
    opts?.maxWidth ?? 1080
  );
  if (!drawn) return null;

  const quality = Math.min(0.95, Math.max(0.3, opts?.quality ?? 0.82));
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;

  return {
    dataUrl,
    base64,
    mimeType: 'image/jpeg',
    width: canvas.width,
    height: canvas.height,
  };
}

export async function readImageFileToBase64(
  file: Blob,
  opts?: { maxWidth?: number; quality?: number; decodeTimeoutMs?: number }
): Promise<CapturedFrameResult> {
  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });

  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    const mimeType = file.type || 'image/jpeg';
    const base64 = rawDataUrl.includes(',') ? rawDataUrl.split(',')[1] : rawDataUrl;
    return { dataUrl: rawDataUrl, base64, mimeType, width: 0, height: 0 };
  }

  const maxWidth = opts?.maxWidth ?? 1080;
  const quality = opts?.quality ?? 0.82;
  const decodeTimeoutMs = Math.max(20, opts?.decodeTimeoutMs ?? 1500);

  return new Promise<CapturedFrameResult>((resolve) => {
    let settled = false;
    const fallbackResolve = () => {
      if (settled) return;
      settled = true;
      const base64 = rawDataUrl.includes(',') ? rawDataUrl.split(',')[1] : rawDataUrl;
      resolve({
        dataUrl: rawDataUrl,
        base64,
        mimeType: file.type || 'image/jpeg',
        width: 0,
        height: 0,
      });
    };

    const timer = setTimeout(fallbackResolve, decodeTimeoutMs);
    const img = new Image();
    img.onload = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        let w = img.naturalWidth || img.width || 800;
        let h = img.naturalHeight || img.height || 600;
        if (w > maxWidth) {
          h = Math.round((h * maxWidth) / w);
          w = maxWidth;
        }
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, w);
        canvas.height = Math.max(1, h);
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          const base64 = rawDataUrl.includes(',') ? rawDataUrl.split(',')[1] : rawDataUrl;
          resolve({
            dataUrl: rawDataUrl,
            base64,
            mimeType: file.type || 'image/jpeg',
            width: w,
            height: h,
          });
          return;
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const jpegUrl = canvas.toDataURL('image/jpeg', quality);
        const base64 = jpegUrl.includes(',') ? jpegUrl.split(',')[1] : jpegUrl;
        resolve({
          dataUrl: jpegUrl,
          base64,
          mimeType: 'image/jpeg',
          width: canvas.width,
          height: canvas.height,
        });
      } catch {
        const base64 = rawDataUrl.includes(',') ? rawDataUrl.split(',')[1] : rawDataUrl;
        resolve({
          dataUrl: rawDataUrl,
          base64,
          mimeType: file.type || 'image/jpeg',
          width: 0,
          height: 0,
        });
      }
    };
    img.onerror = () => {
      clearTimeout(timer);
      fallbackResolve();
    };
    img.src = rawDataUrl;
  });
}
