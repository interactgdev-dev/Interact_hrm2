"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { FaBell, FaExclamation } from "react-icons/fa";
import { EmployeeAvatar } from "@/app/components/EmployeeAvatar";
import { employeeInitials, resolveEmployeePhoto } from "@/lib/employee-photo-shared";
import {
  fetchOrgChartPhotosBundle,
  type OrgChartPhotosBundle,
} from "@/lib/org-chart-photos-client-cache";
import {
  clearInboxToasts,
  dismissInboxToast,
  inboxPath,
  markInboxMessageRead,
  useInbox,
  type InboxMessage,
} from "@/lib/inbox-store";
import {
  formatAlertDuration,
  formatAlertTime,
  restrictedBreakLabel,
  type TungstenBreakAlertDetails,
} from "@/lib/tungsten-break-alert-shared";
import styles from "./inbox-toast.module.css";

const VISIBLE = 3;
const LIFETIME_MS = 10000;
const EXIT_MS = 220;

/** Auto-dismiss timer that pauses while hovered or focused. */
function useAutoDismiss(onDone: () => void) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;
  const [leaving, setLeaving] = useState(false);
  const remaining = useRef(LIFETIME_MS);
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  });

  useEffect(() => {
    if (paused || leaving) return;
    const started = Date.now();
    const timer = window.setTimeout(() => setLeaving(true), remaining.current);
    return () => {
      window.clearTimeout(timer);
      remaining.current = Math.max(1500, remaining.current - (Date.now() - started));
    };
  }, [paused, leaving]);

  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => done.current(), EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [leaving]);

  return {
    paused,
    leaving,
    close: () => setLeaving(true),
    handlers: {
      onMouseEnter: () => setHovered(true),
      onMouseLeave: () => setHovered(false),
      onFocus: () => setFocused(true),
      onBlur: () => setFocused(false),
    },
  };
}

function describe(a: TungstenBreakAlertDetails) {
  const { text, meta } = describeTrip(a);
  if (!a.breakType) return { text, meta };
  const away = a.returnPunch
    ? ` (outside ${formatAlertDuration(a.firstPunch.at, a.returnPunch.at)})`
    : "";
  return {
    text: `punched on Tungsten while on a ${restrictedBreakLabel(a.breakType)} break${away}.`,
    meta,
  };
}

function describeTrip(a: TungstenBreakAlertDetails) {
  const first = formatAlertTime(a.firstPunch.at, false);
  if (a.returnPunch) {
    return {
      text: `was outside for ${formatAlertDuration(a.firstPunch.at, a.returnPunch.at)} without marking a break.`,
      meta: `Exit ${first} → Back ${formatAlertTime(a.returnPunch.at, false)}`,
    };
  }
  if (a.firstPunch.direction === "exit") {
    return { text: "exited without marking a break.", meta: `Exit ${first} · No return yet` };
  }
  if (a.firstPunch.direction === "entry") {
    return { text: "entered without marking a break.", meta: `Entry ${first}` };
  }
  return { text: "punched on Tungsten without marking a break.", meta: `Punch ${first}` };
}

function Progress({ paused }: { paused: boolean }) {
  return (
    <span
      className={styles.progress}
      style={{ animationDuration: `${LIFETIME_MS}ms`, animationPlayState: paused ? "paused" : "running" }}
      aria-hidden
    />
  );
}

function AlertToast({
  message,
  alert,
  photo,
  onOpen,
}: {
  message: InboxMessage;
  alert: TungstenBreakAlertDetails;
  photo: string | null;
  onOpen: () => void;
}) {
  const t = useAutoDismiss(() => dismissInboxToast(alert.id));
  const { text, meta } = describe(alert);
  return (
    <div
      className={`${styles.toast} ${t.leaving ? styles.leaving : ""}`}
      role="status"
      aria-label={message.title}
      {...t.handlers}
    >
      <button type="button" className={styles.main} onClick={onOpen}>
        <span className={styles.avatarWrap}>
          <EmployeeAvatar
            name={alert.employeeName}
            initials={employeeInitials(alert.employeeName)}
            photo={photo}
            size="lg"
          />
          <span className={styles.avatarBadge} aria-hidden>
            <FaExclamation />
          </span>
        </span>
        <span className={styles.body}>
          <span className={styles.kicker}>Attendance Alert · Just now</span>
          <span className={styles.text}>
            <strong>{alert.employeeName}</strong> {text}
          </span>
          <span className={styles.meta}>
            {alert.department} · {meta}
          </span>
        </span>
      </button>
      <button
        type="button"
        className={styles.close}
        aria-label="Dismiss notification"
        onClick={t.close}
      >
        ×
      </button>
      <Progress paused={t.paused} />
    </div>
  );
}

function MoreToast({ ids, onOpen }: { ids: number[]; onOpen: () => void }) {
  const t = useAutoDismiss(() => ids.forEach(dismissInboxToast));
  return (
    <div className={`${styles.toast} ${styles.more} ${t.leaving ? styles.leaving : ""}`} {...t.handlers}>
      <button type="button" className={styles.main} onClick={onOpen}>
        <span className={styles.moreIcon} aria-hidden>
          <FaBell />
        </span>
        <span className={styles.text}>
          <strong>
            +{ids.length} more attendance alert{ids.length === 1 ? "" : "s"}
          </strong>{" "}
          · View in Inbox
        </span>
      </button>
      <button type="button" className={styles.close} aria-label="Dismiss more alerts" onClick={t.close}>
        ×
      </button>
    </div>
  );
}

export function InboxToastHost({ employeeId }: { employeeId: string }) {
  const router = useRouter();
  const { messages, toasts } = useInbox(employeeId);
  const [photos, setPhotos] = useState<OrgChartPhotosBundle | null>(null);
  const active = toasts.length > 0;

  useEffect(() => {
    if (!active || photos) return;
    let cancelled = false;
    fetchOrgChartPhotosBundle()
      .then((bundle) => {
        if (!cancelled) setPhotos(bundle);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [active, photos]);

  if (!active || typeof document === "undefined") return null;

  const byAlert = new Map(messages.filter((m) => m.alert).map((m) => [m.alert!.id, m]));
  const shown = toasts.slice(0, VISIBLE);
  const rest = toasts.slice(VISIBLE);

  return createPortal(
    <section className={styles.stack} aria-label="New notifications" aria-live="polite">
      {rest.length ? (
        <MoreToast
          ids={rest}
          onOpen={() => {
            clearInboxToasts();
            router.push(inboxPath(employeeId));
          }}
        />
      ) : null}
      {[...shown].reverse().map((id) => {
        const message = byAlert.get(id);
        const alert = message?.alert;
        if (!message || !alert) return null;
        return (
          <AlertToast
            key={id}
            message={message}
            alert={alert}
            photo={
              photos
                ? resolveEmployeePhoto(alert.employeeId, photos.employeePhotos || {}, photos.employeeAvatars || {})
                : null
            }
            onOpen={() => {
              void markInboxMessageRead(message.id);
              router.push(message.linkPath || `${inboxPath(employeeId)}?alert=${id}`);
            }}
          />
        );
      })}
    </section>,
    document.body,
  );
}
