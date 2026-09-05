import React, { useEffect, useRef, ReactNode } from "react";

interface ModalProps {
  onClose: () => void;
  children: ReactNode;
  className?: string;
  ariaLabel?: string;
  id?: string;
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Shared modal wrapper (audit H5): every modal in this app used to be a
 * plain backdrop <div> with no role/aria-modal, no Escape handling, and no
 * focus trap or focus restoration -- a keyboard/screen-reader user had no
 * indication a dialog had opened, Tab could leave it for the page behind
 * it, and closing it dropped focus back to <body> instead of wherever they
 * were before. This wraps just the outer backdrop element (callers keep
 * their own panel markup/styling as children) and owns exactly those four
 * behaviors:
 *  - role="dialog" + aria-modal="true" (+ optional aria-label)
 *  - Escape closes it
 *  - Tab/Shift+Tab cycle only through elements inside the modal
 *  - focus moves in on open, and back to whatever was focused before on close
 *
 * Not a redesign of any modal's visuals -- pass the same className the
 * backdrop <div> already had.
 */
export default function Modal({ onClose, children, className, ariaLabel, id }: ModalProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const previouslyFocused = useRef<HTMLElement | null>(null);

  useEffect(() => {
    previouslyFocused.current = document.activeElement as HTMLElement | null;
    const container = containerRef.current;
    const firstFocusable = container?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
    (firstFocusable ?? container)?.focus();

    return () => {
      previouslyFocused.current?.focus?.();
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // stopImmediatePropagation, not just stopPropagation: a handful of
        // screens nest one Modal inside another (e.g. a badge-detail popup
        // opened from within an already-open profile modal). Both listeners
        // sit on `document`, so without this an Escape press would fire
        // both handlers and close both modals at once instead of just the
        // topmost one.
        e.stopImmediatePropagation();
        onClose();
        return;
      }
      if (e.key !== "Tab") return;
      const container = containerRef.current;
      if (!container) return;
      const focusableEls = (Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)) as HTMLElement[]).filter(
        (el) => el.offsetParent !== null
      );
      if (focusableEls.length === 0) return;
      const first = focusableEls[0];
      const last = focusableEls[focusableEls.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [onClose]);

  return (
    <div id={id} ref={containerRef} role="dialog" aria-modal="true" aria-label={ariaLabel} tabIndex={-1} className={className}>
      {children}
    </div>
  );
}
