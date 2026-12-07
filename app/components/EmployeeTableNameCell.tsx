"use client";

import React from "react";
import { EmployeeAvatar } from "./EmployeeAvatar";
import { employeeInitials } from "@/lib/employee-photo-shared";
import styles from "./employee-table-name-cell.module.css";

type Props = {
  /** Primary line (bold) — e.g. pseudo name on Leaves tabs */
  name: string;
  /** Grey line under primary — e.g. original full name */
  secondary?: string | null;
  employeeId: string | number;
  photo?: string | null;
  onOpen: () => void;
  /** Name used for avatar initials (defaults to secondary || name) */
  avatarName?: string;
};

export function EmployeeTableNameCell({
  name,
  secondary,
  employeeId,
  photo,
  onOpen,
  avatarName,
}: Props) {
  const secondaryText = String(secondary || "").trim();
  const primary = String(name || "").trim() || "—";
  const forAvatar =
    String(avatarName || "").trim() || secondaryText || primary || String(employeeId);
  const initials = employeeInitials(forAvatar);

  return (
    <div className={styles.cell}>
      <button
        type="button"
        className={styles.avatarBtn}
        onClick={onOpen}
        aria-label={`View ${forAvatar} profile`}
        title="View profile"
      >
        <EmployeeAvatar
          name={forAvatar}
          initials={initials}
          photo={photo}
          size="sm"
          ring="purple"
        />
      </button>
      <button type="button" className={styles.nameBtn} onClick={onOpen}>
        <span className={styles.name}>{primary}</span>
        {secondaryText ? (
          <span className={styles.secondary}>{secondaryText}</span>
        ) : null}
      </button>
    </div>
  );
}
