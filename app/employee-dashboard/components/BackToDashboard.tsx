"use client";

import Link from "next/link";
import { FaArrowLeft } from "react-icons/fa";
import styles from "./back-to-dashboard.module.css";

type Props = {
  href?: string;
  label?: string;
  className?: string;
};

export function BackToDashboard({
  href = "/employee-dashboard",
  label = "Dashboard",
  className,
}: Props) {
  return (
    <Link
      href={href}
      className={className ? `${styles.backLink} ${className}` : styles.backLink}
      data-back-to-dashboard=""
    >
      <FaArrowLeft aria-hidden /> {label}
    </Link>
  );
}

/**
 * Shared row for the dashboard shells. Place it directly before `<main>`;
 * it hides itself when the page inside `<main>` renders its own link.
 */
export function ShellBackToDashboard({ href, className }: Pick<Props, "href" | "className">) {
  return (
    <div className={className ? `${styles.shellRow} ${className}` : styles.shellRow}>
      <BackToDashboard href={href} className={styles.shellLink} />
    </div>
  );
}
