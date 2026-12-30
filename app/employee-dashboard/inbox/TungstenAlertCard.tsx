"use client";

import { useEffect, useState, type KeyboardEvent } from "react";
import { FaChevronDown, FaExclamationTriangle } from "react-icons/fa";
import { OPEN_ALERT_EVENT } from "@/lib/inbox-store";
import {
  alertDirectionLabel,
  formatAlertDate,
  formatAlertDuration,
  formatAlertTime,
  restrictedBreakLabel,
  type TungstenAlertPunch,
  type TungstenBreakAlertDetails,
} from "@/lib/tungsten-break-alert-shared";
import styles from "./inbox.module.css";

function Field({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={styles.field}>
      <dt>{label}</dt>
      <dd className={strong ? styles.fieldStrong : undefined}>{value}</dd>
    </div>
  );
}

function punchText(p: TungstenAlertPunch) {
  return p.reader ? `${formatAlertTime(p.at)} · Reader ${p.reader}` : formatAlertTime(p.at);
}

export function TungstenAlertCard({
  alert,
  title,
  when,
  unread,
  focused,
  onRead,
}: {
  alert: TungstenBreakAlertDetails;
  title: string;
  when: string;
  unread: boolean;
  focused: boolean;
  onRead: () => void;
}) {
  const { firstPunch, returnPunch } = alert;
  const breakName = alert.breakType ? restrictedBreakLabel(alert.breakType) : null;
  const [open, setOpen] = useState(focused);

  useEffect(() => {
    const onOpened = (e: Event) => {
      if ((e as CustomEvent<number>).detail === alert.id) setOpen(true);
    };
    window.addEventListener(OPEN_ALERT_EVENT, onOpened);
    return () => window.removeEventListener(OPEN_ALERT_EVENT, onOpened);
  }, [alert.id]);

  const detailsId = `alert-${alert.id}-details`;

  function toggle() {
    if (!open && unread) onRead();
    setOpen(!open);
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    toggle();
  }

  return (
    <article
      id={`alert-${alert.id}`}
      className={`${styles.card} ${unread ? styles.alertUnread : ""} ${focused ? styles.alertFocused : ""}`}
      onClick={open ? undefined : toggle}
    >
      <span className={`${styles.avatar} ${styles.alertAvatar}`} aria-hidden>
        <FaExclamationTriangle />
      </span>
      <div className={styles.content}>
        <div
          className={styles.alertHead}
          role="button"
          tabIndex={0}
          aria-expanded={open}
          aria-controls={open ? detailsId : undefined}
          onClick={(e) => {
            e.stopPropagation();
            toggle();
          }}
          onKeyDown={onKeyDown}
        >
          <div className={`${styles.cardTop} ${styles.alertTop}`}>
            <div>
              <span className={`${styles.from} ${styles.alertFrom}`}>
                Attendance Alert
                {unread ? <span className={`${styles.badge} ${styles.alertBadge}`}>New</span> : null}
              </span>
              <h2 className={styles.cardTitle}>{title}</h2>
            </div>
            <span className={styles.alertSide}>
              <span className={styles.time}>{when}</span>
              <FaChevronDown className={`${styles.chevron} ${open ? styles.chevronOpen : ""}`} aria-hidden />
            </span>
          </div>
          <p className={styles.body}>
            {breakName
              ? `${alert.employeeName} was clocked in and used Tungsten while on a ${breakName} break in HRM.`
              : `${alert.employeeName} was clocked in and used Tungsten with no break marked in HRM.`}
          </p>
        </div>
        {open ? (
          <dl id={detailsId} className={styles.fields}>
            <Field label="Employee" value={alert.employeeName} />
            {alert.pseudonym ? <Field label="Pseudonym" value={alert.pseudonym} /> : null}
            <Field label="Department" value={alert.department} />
            <Field label="Shift" value={alert.shiftLabel || "Not assigned"} />
            <Field label="Date" value={formatAlertDate(firstPunch.at)} />
            <Field label="HRM clock-in" value={formatAlertTime(alert.clockIn)} />
            <Field label={`Tungsten ${alertDirectionLabel(firstPunch.direction).toLowerCase()}`} value={punchText(firstPunch)} />
            {returnPunch ? (
              <>
                <Field label="Returned" value={punchText(returnPunch)} />
                <Field label="Time outside" value={formatAlertDuration(firstPunch.at, returnPunch.at)} strong />
              </>
            ) : firstPunch.direction === "exit" ? (
              <Field label="Returned" value="No return punch yet" />
            ) : firstPunch.direction === "entry" ? (
              <Field label="Tungsten exit" value="No exit punch found" />
            ) : null}
            <Field label="Break in HRM" value={breakName || "None marked"} strong />
          </dl>
        ) : null}
      </div>
    </article>
  );
}
