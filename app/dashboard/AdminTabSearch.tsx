"use client";

import React from "react";
import { useRouter } from "next/navigation";
import { FaSearch } from "react-icons/fa";
import { filterAdminNavTabs, type AdminNavTab } from "@/lib/admin-nav-tabs";
import styles from "./dashboard.module.css";

export function AdminTabSearch() {
  const router = useRouter();
  const wrapRef = React.useRef<HTMLDivElement | null>(null);
  const [query, setQuery] = React.useState("");
  const [open, setOpen] = React.useState(false);
  const [activeIndex, setActiveIndex] = React.useState(0);

  const matches = React.useMemo(() => filterAdminNavTabs(query), [query]);
  const showResults = open && query.trim().length > 0;

  React.useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  React.useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, []);

  const goTo = (tab: AdminNavTab) => {
    setQuery("");
    setOpen(false);
    router.push(tab.path);
  };

  return (
    <div className={styles.tabSearch} ref={wrapRef}>
      <label className={styles.tabSearchField}>
        <FaSearch className={styles.tabSearchIcon} aria-hidden />
        <input
          type="search"
          className={styles.tabSearchInput}
          placeholder="Search tabs — type a name or first letters"
          value={query}
          autoComplete="off"
          aria-label="Search tabs"
          aria-expanded={showResults}
          aria-controls="admin-tab-search-results"
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setOpen(false);
              return;
            }
            if (!showResults || matches.length === 0) return;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActiveIndex((i) => (i + 1) % matches.length);
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActiveIndex((i) => (i - 1 + matches.length) % matches.length);
            } else if (e.key === "Enter") {
              e.preventDefault();
              const tab = matches[activeIndex] || matches[0];
              if (tab) goTo(tab);
            }
          }}
        />
      </label>
      {showResults ? (
        <div className={styles.tabSearchResults} id="admin-tab-search-results" role="listbox">
          {matches.length === 0 ? (
            <p className={styles.tabSearchEmpty}>No tabs match “{query.trim()}”</p>
          ) : (
            matches.map((tab, index) => (
              <button
                key={`${tab.path}-${tab.name}`}
                type="button"
                role="option"
                aria-selected={index === activeIndex}
                className={
                  index === activeIndex
                    ? `${styles.tabSearchItem} ${styles.tabSearchItemActive}`
                    : styles.tabSearchItem
                }
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => goTo(tab)}
              >
                <span className={styles.tabSearchItemName}>{tab.name}</span>
                <span className={styles.tabSearchItemMeta}>
                  {tab.parent ? `${tab.parent} · ${tab.group}` : tab.group}
                </span>
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}
