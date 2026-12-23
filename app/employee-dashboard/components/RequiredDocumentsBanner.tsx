"use client";

import { useEffect, useState } from "react";
import styles from "./required-documents-banner.module.css";

type Props = {
  employeeId: string;
  onNavigate: (path: string) => void;
};

export function RequiredDocumentsBanner({ employeeId, onNavigate }: Props) {
  const [missingCount, setMissingCount] = useState(0);
  const [reminded, setReminded] = useState(false);

  useEffect(() => {
    if (!employeeId || !/^\d+$/.test(employeeId)) {
      setMissingCount(0);
      setReminded(false);
      return;
    }
    let cancelled = false;
    fetch(
      `/api/employee-required-documents?employeeId=${encodeURIComponent(employeeId)}`,
      {
        cache: "no-store",
        headers: {
          "x-employee-id": employeeId,
          "x-hrm-employee-id": employeeId,
        },
      },
    )
      .then((r) => r.json())
      .then((data) => {
        if (cancelled || !data?.success) return;
        setMissingCount(Number(data.missingCount) || 0);
        setReminded(Boolean(data.lastReminderAt));
      })
      .catch(() => {
        if (!cancelled) {
          setMissingCount(0);
          setReminded(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [employeeId]);

  if (!missingCount) return null;

  return (
    <button
      type="button"
      className={styles.banner}
      onClick={() => onNavigate("/employee-dashboard/my-documents")}
    >
      <span>
        {missingCount} mandatory document{missingCount === 1 ? "" : "s"} still
        need{missingCount === 1 ? "s" : ""} to be uploaded.
      </span>
      <strong>Upload now</strong>
    </button>
  );
}
