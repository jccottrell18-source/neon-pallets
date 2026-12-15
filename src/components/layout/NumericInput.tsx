import {
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type InputHTMLAttributes,
  type KeyboardEvent,
} from 'react';

export interface NumericInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange'> {
  value: number;
  onValueChange: (nextValue: number) => void;
  min?: number;
  max?: number;
  allowDecimal?: boolean;
  /** Value passed to onValueChange if the user leaves the field empty on blur (default: min ?? 0). */
  emptyFallback?: number;
  /** Optional handler invoked when the user explicitly clears the field to empty and blurs (e.g. reset a manual override back to rule). */
  onEmptyBlur?: () => void;
  /** When true, pressing Enter blurs the input to commit inline edits immediately. */
  blurOnEnter?: boolean;
}

/**
 * Sanitizes raw text typed into a price/cost/quantity field and parses it safely.
 * Returns `null` for intermediate empty/decimal states (`""`, `"."`, `"-"`) so the user
 * can clear the field without a sticky `0` snapping back while typing.
 */
export function parseNumericInputText(
  raw: string,
  options?: { min?: number; max?: number; allowDecimal?: boolean }
): { cleanedText: string; parsedValue: number | null } {
  const allowDecimal = options?.allowDecimal !== false;
  const allowNegative = options?.min === undefined || options.min < 0;

  let cleaned = '';
  let seenDot = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch >= '0' && ch <= '9') {
      cleaned += ch;
    } else if (ch === '.' && allowDecimal && !seenDot) {
      cleaned += ch;
      seenDot = true;
    } else if (ch === '-' && allowNegative && i === 0 && cleaned.length === 0) {
      cleaned += ch;
    }
  }

  if (cleaned === '' || cleaned === '.' || cleaned === '-' || cleaned === '-.') {
    return { cleanedText: cleaned, parsedValue: null };
  }

  let num = Number(cleaned);
  if (!Number.isFinite(num)) {
    return { cleanedText: cleaned, parsedValue: null };
  }
  if (options?.min !== undefined && num < options.min) num = options.min;
  if (options?.max !== undefined && num > options.max) num = options.max;
  return { cleanedText: cleaned, parsedValue: num };
}

/**
 * Returns the initial draft string when focusing a numeric input:
 * clears `0` to `""` automatically so users can immediately type a price without fighting a sticky zero.
 */
export function getInitialNumericFocusDraft(value: number, clearZeroOnFocus = true): string {
  const num = Number(value);
  if (!Number.isFinite(num)) return '';
  if (clearZeroOnFocus && num === 0) return '';
  return String(num);
}

/**
 * Touch- and keyboard-friendly numeric price/cost/quantity input:
 * - Clears `0` automatically on focus so typing `25` never becomes `025` or `250`.
 * - Selects existing non-zero values on focus for instant replacement.
 * - Lets users backspace to empty `""` cleanly without snapping back to `0` mid-edit.
 * - Uses `inputMode="decimal"` / `"numeric"` so mobile keyboards show digits reliably.
 */
export default function NumericInput({
  value,
  onValueChange,
  min = 0,
  max,
  allowDecimal = true,
  emptyFallback,
  onEmptyBlur,
  blurOnEnter = false,
  placeholder,
  onFocus,
  onBlur,
  onKeyDown,
  ...rest
}: NumericInputProps) {
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState<string>('');
  const dirtyRef = useRef(false);
  const fallbackVal = emptyFallback ?? (min !== undefined && min > 0 ? min : 0);

  useEffect(() => {
    if (!focused) {
      setDraft(Number.isFinite(value) ? String(value) : String(fallbackVal));
    }
  }, [value, focused, fallbackVal]);

  const handleFocus = (e: FocusEvent<HTMLInputElement>) => {
    const initial = getInitialNumericFocusDraft(value, true);
    dirtyRef.current = false;
    setFocused(true);
    setDraft(initial);
    const input = e.currentTarget;
    if (initial !== '') {
      requestAnimationFrame(() => {
        try {
          input.select();
        } catch {
          // ignore selection errors on unsupported inputs
        }
      });
    }
    onFocus?.(e);
  };

  const handleBlur = (e: FocusEvent<HTMLInputElement>) => {
    const wasDirty = dirtyRef.current;
    dirtyRef.current = false;
    setFocused(false);
    if (wasDirty) {
      const { parsedValue } = parseNumericInputText(draft, { min, max, allowDecimal });
      if (parsedValue === null) {
        if (onEmptyBlur) {
          onEmptyBlur();
          setDraft(Number.isFinite(value) ? String(value) : String(fallbackVal));
        } else {
          onValueChange(fallbackVal);
          setDraft(String(fallbackVal));
        }
      } else {
        onValueChange(parsedValue);
        setDraft(String(parsedValue));
      }
    } else {
      setDraft(Number.isFinite(value) ? String(value) : String(fallbackVal));
    }
    onBlur?.(e);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (blurOnEnter && e.key === 'Enter') {
      e.preventDefault();
      e.currentTarget.blur();
    }
    onKeyDown?.(e);
  };

  const displayValue = focused
    ? draft
    : Number.isFinite(value)
      ? String(value)
      : String(fallbackVal);

  return (
    <input
      {...rest}
      type="text"
      inputMode={allowDecimal ? 'decimal' : 'numeric'}
      autoComplete="off"
      placeholder={placeholder ?? String(fallbackVal)}
      value={displayValue}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
      onChange={(e) => {
        dirtyRef.current = true;
        const { cleanedText, parsedValue } = parseNumericInputText(e.target.value, {
          min,
          max,
          allowDecimal,
        });
        setDraft(cleanedText);
        if (parsedValue !== null) {
          onValueChange(parsedValue);
        } else if (cleanedText === '' && !onEmptyBlur) {
          onValueChange(fallbackVal);
        }
      }}
    />
  );
}
