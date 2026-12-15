import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

export interface NeonDialogProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  maxWidthClass?: string;
  children: ReactNode;
  footer?: ReactNode;
  dismissOnBackdrop?: boolean;
}

export default function NeonDialog({
  isOpen,
  onClose,
  title,
  subtitle,
  maxWidthClass = 'max-w-2xl',
  children,
  footer,
  dismissOnBackdrop = true,
}: NeonDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const pressedOutsideRef = useRef(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isOpen) {
      if (!dialog.open) {
        try {
          dialog.showModal();
        } catch {
          dialog.setAttribute('open', '');
        }
      }
    } else if (dialog.open) {
      dialog.returnValue = '';
      dialog.close();
    }
  }, [isOpen]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleCancel = (e: Event) => {
      e.preventDefault();
      onClose();
    };

    const handleClose = () => {
      dialog.returnValue = '';
      if (isOpen) onClose();
    };

    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };

    const handlePointerDown = (e: PointerEvent) => {
      if (!dismissOnBackdrop) return;
      pressedOutsideRef.current = isOutside(e);
    };

    const handlePointerUp = (e: PointerEvent) => {
      if (!dismissOnBackdrop) return;
      if (pressedOutsideRef.current && isOutside(e)) {
        onClose();
      }
      pressedOutsideRef.current = false;
    };

    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('close', handleClose);
    dialog.addEventListener('pointerdown', handlePointerDown);
    dialog.addEventListener('pointerup', handlePointerUp);
    return () => {
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('close', handleClose);
      dialog.removeEventListener('pointerdown', handlePointerDown);
      dialog.removeEventListener('pointerup', handlePointerUp);
    };
  }, [isOpen, onClose, dismissOnBackdrop]);

  if (!isOpen) return null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      style={{ overscrollBehavior: 'contain' }}
      className={`m-auto w-[calc(100dvw-0.75rem)] sm:w-full ${maxWidthClass} max-h-[94dvh] rounded-2xl border border-cyan-400/25 bg-[#0f172a] text-slate-100 p-0 shadow-2xl shadow-black/70 backdrop:bg-slate-950/80 backdrop:backdrop-blur-sm backdrop:overflow-hidden backdrop:overscroll-contain overflow-hidden`}
    >
      <div className="flex flex-col flex-1 min-h-0 h-full w-full min-w-0">
        <div className="flex items-start justify-between gap-3 px-4 py-3.5 sm:px-6 border-b border-slate-800 bg-[#11182c] shrink-0 min-w-0">
          <div className="min-w-0">
            <h1 id={titleId} className="text-base sm:text-lg font-bold tracking-tight text-white truncate">
              {title}
            </h1>
            {subtitle && (
              <p className="text-xs text-slate-400 mt-0.5 line-clamp-2">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={`Close ${title}`}
            className="touch-target inline-flex items-center justify-center rounded-xl border border-slate-700/80 bg-slate-800/70 text-slate-300 hover:text-white hover:border-cyan-400/50 transition-colors shrink-0 cursor-pointer"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div
          className="flex-1 min-h-0 min-w-0 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6 space-y-4"
          style={{ overscrollBehavior: 'contain' }}
        >
          {children}
        </div>

        {footer && (
          <div className="relative z-10 px-4 py-3 sm:px-6 border-t border-slate-800 bg-[#11182c] flex flex-wrap items-center justify-end gap-2 shrink-0">
            {footer}
          </div>
        )}
      </div>
    </dialog>
  );
}
