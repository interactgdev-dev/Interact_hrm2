"use client";

import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import styles from "./leave-ledger.module.css";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function parseYmd(ymd: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || "").trim());
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function toYmd(d: Date): string {
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${mo}-${day}`;
}

function formatDisplay(ymd: string): string {
  const d = parseYmd(ymd);
  if (!d) return "";
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${mo}/${day}/${d.getFullYear()}`;
}

function startOfMonth(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

function sameDay(a: Date, b: Date) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

type Props = {
  id?: string;
  value: string;
  onChange: (ymd: string) => void;
  disabled?: boolean;
  min?: string;
};

/**
 * Custom date field with a body-ported popover calendar.
 * Native `input[type=date]` mis-anchors inside the employee shell scroll area.
 */
export function LeaveDateInput({ id, value, onChange, disabled, min }: Props) {
  const autoId = useId();
  const inputId = id || autoId;
  const wrapRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(() => startOfMonth(parseYmd(value) || new Date()));
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [mounted, setMounted] = useState(false);

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (!open) return;
    const selected = parseYmd(value);
    setView(startOfMonth(selected || new Date()));
  }, [open, value]);

  useLayoutEffect(() => {
    if (!open || !wrapRef.current) return;
    const place = () => {
      const rect = wrapRef.current!.getBoundingClientRect();
      const popH = popRef.current?.offsetHeight || 320;
      const popW = popRef.current?.offsetWidth || 280;
      const gap = 6;
      // Always anchor just under the field — flipping upward was jumping to the top of the page.
      let top = rect.bottom + gap;
      let left = rect.left;
      left = Math.min(left, window.innerWidth - popW - 8);
      left = Math.max(8, left);
      if (top + popH > window.innerHeight - 8) {
        top = Math.max(8, window.innerHeight - popH - 8);
        // If clamping would detach from the field, keep glued under the input instead.
        if (top < rect.bottom) top = rect.bottom + gap;
      }
      setPos({ top, left });
    };
    place();
    const onScroll = () => place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, view]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (wrapRef.current?.contains(t)) return;
      if (popRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const minDate = parseYmd(min || "");
  const selected = parseYmd(value);
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const year = view.getFullYear();
  const month = view.getMonth();
  const firstDow = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells: (Date | null)[] = [];
  for (let i = 0; i < firstDow; i++) cells.push(null);
  for (let day = 1; day <= daysInMonth; day++) {
    cells.push(new Date(year, month, day));
  }

  const pick = (d: Date) => {
    if (minDate && d < minDate) return;
    onChange(toYmd(d));
    setOpen(false);
  };

  return (
    <div className={styles.datePickerWrap} ref={wrapRef}>
      <button
        type="button"
        id={inputId}
        className={`${styles.input} ${styles.datePickerBtn}`}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          if (!disabled) setOpen((v) => !v);
        }}
      >
        <span className={value ? undefined : styles.datePickerPlaceholder}>
          {value ? formatDisplay(value) : "mm/dd/yyyy"}
        </span>
        <span className={styles.datePickerIcon} aria-hidden>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
            <rect
              x="3"
              y="5"
              width="18"
              height="16"
              rx="2"
              stroke="currentColor"
              strokeWidth="1.75"
            />
            <path
              d="M3 10h18M8 3v4M16 3v4"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
            />
          </svg>
        </span>
      </button>
      {mounted && open
        ? createPortal(
            <div
              ref={popRef}
              className={styles.datePopover}
              role="dialog"
              aria-label="Choose date"
              style={{ top: pos.top, left: pos.left }}
            >
              <div className={styles.datePopoverHead}>
                <button
                  type="button"
                  className={styles.dateNavBtn}
                  aria-label="Previous month"
                  onClick={() =>
                    setView(new Date(view.getFullYear(), view.getMonth() - 1, 1))
                  }
                >
                  ‹
                </button>
                <div className={styles.datePopoverTitle}>
                  {MONTHS[month]} {year}
                </div>
                <button
                  type="button"
                  className={styles.dateNavBtn}
                  aria-label="Next month"
                  onClick={() =>
                    setView(new Date(view.getFullYear(), view.getMonth() + 1, 1))
                  }
                >
                  ›
                </button>
              </div>
              <div className={styles.dateDow}>
                {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((d) => (
                  <span key={d}>{d}</span>
                ))}
              </div>
              <div className={styles.dateGrid}>
                {cells.map((d, i) => {
                  if (!d) return <span key={`e-${i}`} />;
                  const disabledDay = Boolean(minDate && d < minDate);
                  const isSel = selected ? sameDay(d, selected) : false;
                  const isToday = sameDay(d, today);
                  return (
                    <button
                      key={toYmd(d)}
                      type="button"
                      disabled={disabledDay}
                      className={`${styles.dateDay}${
                        isSel ? ` ${styles.dateDayOn}` : ""
                      }${isToday && !isSel ? ` ${styles.dateDayToday}` : ""}`}
                      onClick={() => pick(d)}
                    >
                      {d.getDate()}
                    </button>
                  );
                })}
              </div>
              <div className={styles.datePopoverFoot}>
                <button
                  type="button"
                  className={styles.dateFootBtn}
                  onClick={() => {
                    onChange("");
                    setOpen(false);
                  }}
                >
                  Clear
                </button>
                <button
                  type="button"
                  className={styles.dateFootBtn}
                  disabled={Boolean(minDate && today < minDate)}
                  onClick={() => pick(today)}
                >
                  Today
                </button>
              </div>
            </div>,
            document.body
          )
        : null}
    </div>
  );
}
