"use client";

import React from "react";
import OptionalAdminShell from "@/app/components/OptionalAdminShell";
import { showAppToast } from "@/lib/app-toast";
import { isAdminBrowserSession } from "@/lib/access-control/employee-shell";
import styles from "./checklist.module.css";

type DocStatus = "missing" | "submitted" | "approved" | "rejected";

type DocCell = {
  type: string;
  label: string;
  status: DocStatus;
  documentId: number | null;
  fileName: string | null;
  mimeType: string | null;
  reviewNote: string | null;
};

type EmpRow = {
  id: number;
  name: string;
  employeeCode: string | null;
  department: string | null;
  docs: DocCell[];
  approvedCount: number;
  submittedCount: number;
  status: "complete" | "review" | "incomplete";
};

type FilterKey = "all" | "incomplete" | "review" | "complete";
type SortKey = "name" | "ida" | "idd" | "prog";
type ViewTab = "hr" | "checklist";

type ViewerState = {
  title: string;
  subtitle: string;
  documentId: number;
  mimeType: string | null;
  employeeId: number;
  docType: string | null;
  canReview: boolean;
};

const PAGE_SIZE = 12;
const SHORT: Record<string, string> = {
  resume: "Resume",
  cnic_front: "CNIC front",
  cnic_back: "CNIC back",
  photo: "Photo",
  experience_letter: "Experience letter",
  degree: "Degree",
  utility_bill: "Utility bill",
};

const STATUS_LABEL: Record<DocStatus, string> = {
  missing: "Not uploaded",
  submitted: "Waiting for review",
  approved: "Approved",
  rejected: "Sent back",
};

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: "all", label: "All" },
  { key: "incomplete", label: "Incomplete" },
  { key: "review", label: "Needs review" },
  { key: "complete", label: "Complete" },
];

const ROW_STATUS: Record<EmpRow["status"], { label: string; className: string }> = {
  complete: { label: "Complete", className: "pillComplete" },
  review: { label: "Needs review", className: "pillReview" },
  incomplete: { label: "Incomplete", className: "pillIncomplete" },
};

function viewerHeaders(viewerId: string): HeadersInit {
  return viewerId
    ? { "x-employee-id": viewerId, "x-hrm-employee-id": viewerId }
    : {};
}

function glyph(status: DocStatus) {
  if (status === "approved") return "✓";
  if (status === "submitted") return "●";
  if (status === "rejected") return "!";
  return "✗";
}

function cellClass(status: DocStatus) {
  if (status === "approved") return styles.approved;
  if (status === "submitted") return styles.submitted;
  if (status === "rejected") return styles.rejected;
  return styles.missing;
}

function previewUrl(documentId: number, loginId: string) {
  return `/api/employee-documents/${documentId}?action=preview&isHr=1&actorLogin=${encodeURIComponent(loginId)}`;
}

function pct(part: number, total: number) {
  if (!total) return "0.0";
  return ((part / total) * 100).toFixed(1);
}

export default function EmployeeDocumentChecklistPage() {
  const [rows, setRows] = React.useState<EmpRow[]>([]);
  const [departments, setDepartments] = React.useState<string[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState("");
  const [tab, setTab] = React.useState<ViewTab>("hr");
  const [q, setQ] = React.useState("");
  const [idq, setIdq] = React.useState("");
  const [dept, setDept] = React.useState("all");
  const [sort, setSort] = React.useState<SortKey>("name");
  const [filter, setFilter] = React.useState<FilterKey>("all");
  const [page, setPage] = React.useState(0);
  const [picked, setPicked] = React.useState<Record<number, true>>({});
  const [drawerId, setDrawerId] = React.useState<number | null>(null);
  const [viewer, setViewer] = React.useState<ViewerState | null>(null);
  const [rejectNote, setRejectNote] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const uploadTargetRef = React.useRef<{ employeeId: number; docType: string } | null>(null);

  const viewerId =
    typeof window !== "undefined"
      ? String(localStorage.getItem("employeeId") || "").trim()
      : "";
  const loginId =
    typeof window !== "undefined"
      ? localStorage.getItem("loginId") || localStorage.getItem("employeeLogin") || "hr"
      : "hr";

  const load = React.useCallback(async () => {
    const id =
      typeof window !== "undefined"
        ? String(localStorage.getItem("employeeId") || "").trim()
        : "";
    const admin = typeof window !== "undefined" && isAdminBrowserSession();
    if (!admin && !id) {
      setError("Login session not found. Please log in again.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const qs = id ? `?viewerId=${encodeURIComponent(id)}` : "";
      const res = await fetch(`/api/admin/employee-document-checklist${qs}`, {
        cache: "no-store",
        credentials: "same-origin",
        headers: viewerHeaders(id),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Could not load checklist");
      }
      const employees = Array.isArray(data.employees) ? (data.employees as EmpRow[]) : [];
      setRows(employees);
      setDepartments(Array.isArray(data.departments) ? data.departments : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load checklist");
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  const overview = React.useMemo(() => {
    const counts = { approved: 0, submitted: 0, rejected: 0, missing: 0 };
    let complete = 0;
    let nothingSubmitted = 0;
    for (const row of rows) {
      if (row.status === "complete") complete += 1;
      if (row.approvedCount === 0 && row.submittedCount === 0) nothingSubmitted += 1;
      for (const doc of row.docs) counts[doc.status] += 1;
    }
    const slots = rows.length * 7;
    const deptStats = departments.map((name) => {
      const list = rows.filter((row) => (row.department || "") === name);
      const approved = list.reduce((sum, row) => sum + row.approvedCount, 0);
      const total = list.length * 7;
      return {
        name,
        count: list.length,
        percent: total ? Math.round((approved / total) * 100) : 0,
      };
    });
    return { counts, slots, complete, nothingSubmitted, deptStats };
  }, [rows, departments]);

  const filtered = React.useMemo(() => {
    const nameQ = q.trim().toLowerCase();
    const idQ = idq.trim();
    const list = rows.filter((row) => {
      if (filter !== "all" && row.status !== filter) return false;
      if (dept !== "all" && (row.department || "") !== dept) return false;
      if (nameQ && !row.name.toLowerCase().includes(nameQ)) return false;
      if (
        idQ &&
        !String(row.id).includes(idQ) &&
        !(row.employeeCode || "").toLowerCase().includes(idQ.toLowerCase())
      ) {
        return false;
      }
      return true;
    });
    list.sort((a, b) => {
      if (sort === "idd") return b.id - a.id;
      if (sort === "ida") return a.id - b.id;
      if (sort === "prog") return a.approvedCount - b.approvedCount || a.name.localeCompare(b.name);
      return a.name.localeCompare(b.name);
    });
    return list;
  }, [rows, q, idq, dept, sort, filter]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const pageRows = filtered.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);
  const selectedIds = Object.keys(picked).map(Number);
  const incompleteInFilter = filtered.filter((row) => row.status !== "complete");
  const drawer = rows.find((row) => row.id === drawerId) || null;

  React.useEffect(() => {
    if (page !== safePage) setPage(safePage);
  }, [page, safePage]);

  function clearFilters() {
    setQ("");
    setIdq("");
    setDept("all");
    setSort("name");
    setFilter("all");
    setPage(0);
  }

  function togglePick(id: number, on: boolean) {
    setPicked((prev) => {
      const next = { ...prev };
      if (on) next[id] = true;
      else delete next[id];
      return next;
    });
  }

  function openDoc(row: EmpRow, doc: DocCell) {
    if (!doc.documentId) {
      setDrawerId(row.id);
      return;
    }
    setRejectNote(doc.reviewNote || "");
    setViewer({
      title: doc.label,
      subtitle: `${row.name} · ID ${row.id} · ${STATUS_LABEL[doc.status]}`,
      documentId: doc.documentId,
      mimeType: doc.mimeType,
      employeeId: row.id,
      docType: doc.type,
      canReview: doc.status === "submitted",
    });
  }

  async function review(action: "approve" | "reject") {
    if (!viewer?.docType) return;
    if (action === "reject" && !rejectNote.trim()) {
      showAppToast({
        message: "Please enter a reason the employee will see.",
        variant: "error",
      });
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/admin/employee-required-documents", {
        method: "PATCH",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...viewerHeaders(viewerId),
        },
        body: JSON.stringify({
          employeeId: viewer.employeeId,
          docType: viewer.docType,
          action,
          note: rejectNote.trim(),
          actorLogin: loginId,
          viewerId,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Review failed");
      showAppToast({
        message: action === "approve" ? "Document approved." : "Sent back to employee.",
        variant: "success",
      });
      setViewer(null);
      await load();
    } catch (err) {
      showAppToast({
        message: err instanceof Error ? err.message : "Review failed",
        variant: "error",
      });
    } finally {
      setBusy(false);
    }
  }

  async function remind(ids: number[], docType?: string) {
    if (!ids.length) return;
    setBusy(true);
    try {
      const res = await fetch("/api/admin/employee-document-checklist", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...viewerHeaders(viewerId),
        },
        body: JSON.stringify({
          employeeIds: ids,
          actorLogin: loginId,
          viewerId,
          docType: docType || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Request failed");
      showAppToast({
        message: docType
          ? "Upload request sent to the employee."
          : `Request sent to ${data.sent} employee${data.sent === 1 ? "" : "s"}.`,
        variant: "success",
      });
      setPicked({});
      await load();
    } catch (err) {
      showAppToast({
        message: err instanceof Error ? err.message : "Request failed",
        variant: "error",
      });
    } finally {
      setBusy(false);
    }
  }

  const from = filtered.length ? safePage * PAGE_SIZE + 1 : 0;
  const to = Math.min(filtered.length, safePage * PAGE_SIZE + PAGE_SIZE);
  const allPagePicked =
    pageRows.length > 0 && pageRows.every((row) => picked[row.id]);

  const filters = (
    <>
      <div className={styles.toolbar}>
        <input
          className={styles.search}
          placeholder="Search by name"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(0);
          }}
        />
        <input
          className={`${styles.search} ${styles.idSearch}`}
          placeholder="Employee ID"
          value={idq}
          onChange={(e) => {
            setIdq(e.target.value);
            setPage(0);
          }}
        />
        <select
          className={styles.select}
          value={dept}
          onChange={(e) => {
            setDept(e.target.value);
            setPage(0);
          }}
        >
          <option value="all">All departments</option>
          {departments.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <select
          className={styles.select}
          value={sort}
          onChange={(e) => setSort(e.target.value as SortKey)}
        >
          <option value="name">Sort: Name</option>
          <option value="ida">Sort: ID low to high</option>
          <option value="idd">Sort: ID high to low</option>
          <option value="prog">Sort: Least complete first</option>
        </select>
      </div>

      <div className={styles.chips}>
        {FILTERS.map((item) => (
          <button
            key={item.key}
            type="button"
            className={`${styles.chip} ${filter === item.key ? styles.chipActive : ""}`}
            onClick={() => {
              setFilter(item.key);
              setPage(0);
            }}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className={styles.bulk}>
        <button
          type="button"
          className={styles.btn}
          disabled={!selectedIds.length || busy}
          onClick={() => void remind(selectedIds)}
        >
          Request selected ({selectedIds.length})
        </button>
        <button
          type="button"
          className={`${styles.btn} ${styles.btnPrimary}`}
          disabled={!incompleteInFilter.length || busy}
          onClick={() => void remind(incompleteInFilter.map((row) => row.id))}
        >
          Request all {incompleteInFilter.length} incomplete in this filter
        </button>
        <button type="button" className={styles.btn} onClick={clearFilters}>
          Clear filters
        </button>
      </div>
    </>
  );

  const pager = (
    <div className={styles.pager}>
      <span>
        Showing {from}-{to} of {filtered.length} employees
      </span>
      <div className={styles.pagerBtns}>
        <button
          type="button"
          className={styles.btn}
          disabled={safePage === 0}
          onClick={() => setPage((p) => Math.max(0, p - 1))}
        >
          Previous
        </button>
        <span>
          Page {safePage + 1} of {pageCount}
        </span>
        <button
          type="button"
          className={styles.btn}
          disabled={safePage + 1 >= pageCount}
          onClick={() => setPage((p) => p + 1)}
        >
          Next
        </button>
      </div>
    </div>
  );

  return (
    <OptionalAdminShell>
      <div className={styles.page}>
        <div className={styles.inner}>
          <header className={styles.header}>
            <h1 className={styles.title}>Employee documents</h1>
            <p className={styles.subtitle}>
              Har employee apne documents khud scan ya upload kare. HR sirf check aur approve kare.
            </p>
          </header>

          <div className={styles.tabs} role="tablist" aria-label="View">
            {(
              [
                ["hr", "HR view"],
                ["checklist", "Checklist"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                className={`${styles.tab} ${tab === key ? styles.tabActive : ""}`}
                onClick={() => setTab(key)}
              >
                {label}
              </button>
            ))}
          </div>

          {error ? <p className={styles.error}>{error}</p> : null}

          {tab === "hr" ? (
            <>
              <div className={styles.stats}>
                <div className={styles.stat}>
                  <b>{rows.length}</b>
                  <span>Employees</span>
                </div>
                <div className={styles.stat}>
                  <b>{overview.complete}</b>
                  <span>Fully complete</span>
                </div>
                <div className={styles.stat}>
                  <b>{overview.counts.submitted}</b>
                  <span>Waiting for your review</span>
                </div>
                <div className={styles.stat}>
                  <b>{overview.counts.missing}</b>
                  <span>Documents still missing</span>
                </div>
              </div>

              <div className={styles.summary}>
                <h2>Summary</h2>
                <div className={styles.sbar}>
                  <i className={styles.sApproved} style={{ width: `${pct(overview.counts.approved, overview.slots)}%` }} />
                  <i className={styles.sSubmitted} style={{ width: `${pct(overview.counts.submitted, overview.slots)}%` }} />
                  <i className={styles.sRejected} style={{ width: `${pct(overview.counts.rejected, overview.slots)}%` }} />
                  <i className={styles.sMissing} style={{ width: `${pct(overview.counts.missing, overview.slots)}%` }} />
                </div>
                <div className={styles.legendRow}>
                  <span><i className={`${styles.dot} ${styles.sApproved}`} />Approved {overview.counts.approved} ({pct(overview.counts.approved, overview.slots)}%)</span>
                  <span><i className={`${styles.dot} ${styles.sSubmitted}`} />Waiting for review {overview.counts.submitted} ({pct(overview.counts.submitted, overview.slots)}%)</span>
                  <span><i className={`${styles.dot} ${styles.sRejected}`} />Sent back {overview.counts.rejected} ({pct(overview.counts.rejected, overview.slots)}%)</span>
                  <span><i className={`${styles.dot} ${styles.sMissing}`} />Not uploaded {overview.counts.missing} ({pct(overview.counts.missing, overview.slots)}%)</span>
                </div>
                <div className={styles.kv}>
                  <div>
                    <b>{overview.complete}</b>
                    <span>Fully complete, all documents approved</span>
                  </div>
                  <div>
                    <b>{overview.counts.submitted}</b>
                    <span>Documents waiting for review</span>
                  </div>
                  <div>
                    <b>{overview.counts.rejected}</b>
                    <span>Documents sent back</span>
                  </div>
                  <div>
                    <b>{overview.nothingSubmitted}</b>
                    <span>Employees with nothing submitted</span>
                  </div>
                </div>
              </div>

              <div className={styles.depts}>
                {overview.deptStats.map((item) => (
                  <button
                    key={item.name}
                    type="button"
                    className={`${styles.chip} ${dept === item.name ? styles.chipActive : ""}`}
                    onClick={() => {
                      setDept((current) => (current === item.name ? "all" : item.name));
                      setPage(0);
                    }}
                  >
                    {item.name} · {item.count} · {item.percent}%
                  </button>
                ))}
              </div>

              <div className={styles.panel}>
                {filters}
                <div className={styles.tableWrap}>
                  <table className={`${styles.table} ${styles.hrTable}`}>
                    <thead>
                      <tr>
                        <th>
                          <input
                            type="checkbox"
                            aria-label="Select page"
                            checked={allPagePicked}
                            onChange={(e) => {
                              const on = e.target.checked;
                              setPicked((prev) => {
                                const next = { ...prev };
                                for (const row of pageRows) {
                                  if (on) next[row.id] = true;
                                  else delete next[row.id];
                                }
                                return next;
                              });
                            }}
                          />
                        </th>
                        <th className={styles.emp}>Employee</th>
                        <th className={styles.left}>Department</th>
                        <th className={styles.left}>Employee documents</th>
                        <th className={styles.left}>Status</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {loading ? (
                        <tr>
                          <td colSpan={6} className={styles.empty}>Loading employees…</td>
                        </tr>
                      ) : pageRows.length === 0 ? (
                        <tr>
                          <td colSpan={6} className={styles.empty}>No employees match these filters.</td>
                        </tr>
                      ) : (
                        pageRows.map((row) => {
                          const status = ROW_STATUS[row.status];
                          const width = Math.round((row.approvedCount / (row.docs.length || 7)) * 100);
                          return (
                            <tr key={row.id}>
                              <td>
                                <input
                                  type="checkbox"
                                  aria-label={`Select ${row.name}`}
                                  checked={Boolean(picked[row.id])}
                                  onChange={(e) => togglePick(row.id, e.target.checked)}
                                />
                              </td>
                              <td className={styles.emp}>
                                <button type="button" className={styles.empBtn} onClick={() => setDrawerId(row.id)}>
                                  <span className={styles.empName}>{row.name}</span>
                                  <span className={styles.empMeta}>ID {row.id}</span>
                                </button>
                              </td>
                              <td className={styles.left}>{row.department || "—"}</td>
                              <td className={styles.left}>
                                <div className={styles.progLabel}>
                                  {row.approvedCount}/{row.docs.length || 7}
                                  {row.submittedCount ? (
                                    <small> ({row.submittedCount} to review)</small>
                                  ) : null}
                                </div>
                                <div className={styles.prog}>
                                  <i style={{ width: `${width}%` }} />
                                </div>
                              </td>
                              <td className={styles.left}>
                                <span className={`${styles.pill} ${styles[status.className]}`}>{status.label}</span>
                              </td>
                              <td>
                                <button type="button" className={styles.btn} onClick={() => setDrawerId(row.id)}>
                                  Open
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
                {pager}
              </div>
            </>
          ) : null}

          {tab === "checklist" ? (
            <div className={styles.panel}>
              {filters}
              <p className={styles.legend}>
                ✓ Approved · ● Waiting for review · ! Sent back · ✗ Missing. Click a mark to open the file.
              </p>
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>
                        <input
                          type="checkbox"
                          aria-label="Select page"
                          checked={allPagePicked}
                          onChange={(e) => {
                            const on = e.target.checked;
                            setPicked((prev) => {
                              const next = { ...prev };
                              for (const row of pageRows) {
                                if (on) next[row.id] = true;
                                else delete next[row.id];
                              }
                              return next;
                            });
                          }}
                        />
                      </th>
                      <th className={styles.emp}>Employee</th>
                      {Object.values(SHORT).map((label) => (
                        <th key={label}>{label}</th>
                      ))}
                      <th>Done</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loading ? (
                      <tr>
                        <td colSpan={10} className={styles.empty}>Loading checklist…</td>
                      </tr>
                    ) : pageRows.length === 0 ? (
                      <tr>
                        <td colSpan={10} className={styles.empty}>No employees match these filters.</td>
                      </tr>
                    ) : (
                      pageRows.map((row) => (
                        <tr key={row.id}>
                          <td>
                            <input
                              type="checkbox"
                              aria-label={`Select ${row.name}`}
                              checked={Boolean(picked[row.id])}
                              onChange={(e) => togglePick(row.id, e.target.checked)}
                            />
                          </td>
                          <td className={styles.emp}>
                            <button type="button" className={styles.empBtn} onClick={() => setDrawerId(row.id)}>
                              <span className={styles.empName}>{row.name}</span>
                              <span className={styles.empMeta}>
                                ID {row.id}
                                {row.department ? ` · ${row.department}` : ""}
                              </span>
                            </button>
                          </td>
                          {row.docs.map((doc) => (
                            <td key={doc.type}>
                              <button
                                type="button"
                                className={`${styles.cell} ${cellClass(doc.status)}`}
                                title={`${SHORT[doc.type] || doc.label}: ${STATUS_LABEL[doc.status]}`}
                                aria-label={`${SHORT[doc.type] || doc.label}: ${STATUS_LABEL[doc.status]}`}
                                onClick={() => openDoc(row, doc)}
                              >
                                {glyph(doc.status)}
                              </button>
                            </td>
                          ))}
                          <td className={styles.done}>
                            {row.approvedCount}/{row.docs.length || 7}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
              {pager}
            </div>
          ) : null}

        </div>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="application/pdf,image/png,image/jpeg,image/webp"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          const target = uploadTargetRef.current;
          uploadTargetRef.current = null;
          if (file && target) void uploadForEmployee(target.employeeId, target.docType, file);
        }}
      />

      {drawer ? (
        <>
          <button type="button" className={styles.scrim} aria-label="Close" onClick={() => setDrawerId(null)} />
          <aside className={styles.drawer} aria-label="Employee documents">
            <div className={styles.drawerHead}>
              <div>
                <h2 className={styles.drawerTitle}>{drawer.name}</h2>
                <p className={styles.empMeta}>
                  ID {drawer.id}
                  {drawer.department ? ` · ${drawer.department}` : ""} · {drawer.approvedCount} of {drawer.docs.length} approved
                </p>
              </div>
              <button type="button" className={styles.btn} onClick={() => setDrawerId(null)}>
                Close
              </button>
            </div>
            <div className={styles.actions} style={{ justifyContent: "flex-start" }}>
              <button
                type="button"
                className={styles.btn}
                disabled={drawer.status === "complete" || busy}
                onClick={() => void remind([drawer.id])}
              >
                Request employee
              </button>
              <button
                type="button"
                className={`${styles.btn} ${styles.btnPrimary}`}
                disabled={!drawer.submittedCount || busy}
                onClick={() => void approveAll(drawer)}
              >
                Approve all submitted
              </button>
            </div>
            <h3 className={styles.section}>Required documents</h3>
            {drawer.docs.map((doc) => (
              <div key={doc.type} className={styles.docRow}>
                <div>
                  <div className={styles.docLabel}>{doc.label}</div>
                  <div className={styles.docMeta}>{STATUS_LABEL[doc.status]}</div>
                  {doc.reviewNote ? <div className={styles.note}>{doc.reviewNote}</div> : null}
                </div>
                <div className={styles.actions}>
                  {doc.documentId ? (
                    <button type="button" className={styles.btn} onClick={() => openDoc(drawer, doc)}>
                      View
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={styles.btn}
                    disabled={busy}
                    onClick={() => {
                      uploadTargetRef.current = { employeeId: drawer.id, docType: doc.type };
                      fileInputRef.current?.click();
                    }}
                  >
                    {doc.documentId ? "Replace" : "Upload"}
                  </button>
                  {doc.status === "missing" || doc.status === "rejected" ? (
                    <button
                      type="button"
                      className={styles.btn}
                      disabled={busy}
                      onClick={() => void remind([drawer.id], doc.type)}
                    >
                      Request
                    </button>
                  ) : null}
                  {doc.status === "submitted" ? (
                    <>
                      <button
                        type="button"
                        className={`${styles.btn} ${styles.btnOk}`}
                        disabled={busy}
                        onClick={() => void reviewDoc(drawer.id, doc.type, "approve")}
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        className={`${styles.btn} ${styles.btnDanger}`}
                        onClick={() => openDoc(drawer, doc)}
                      >
                        Send back
                      </button>
                    </>
                  ) : null}
                </div>
              </div>
            ))}
          </aside>
        </>
      ) : null}

      {viewer ? (
        <div className={styles.modal} onClick={() => setViewer(null)}>
          <div className={styles.modalBox} onClick={(e) => e.stopPropagation()}>
            <div className={styles.drawerHead}>
              <div>
                <h2 className={styles.drawerTitle}>{viewer.title}</h2>
                <p className={styles.empMeta}>{viewer.subtitle}</p>
              </div>
              <button type="button" className={styles.btn} onClick={() => setViewer(null)}>
                Close
              </button>
            </div>
            {viewer.mimeType?.startsWith("image/") ? (
              <img className={styles.preview} alt={viewer.title} src={previewUrl(viewer.documentId, loginId)} />
            ) : (
              <iframe className={styles.frame} title={viewer.title} src={previewUrl(viewer.documentId, loginId)} />
            )}
            {viewer.canReview && viewer.docType ? (
              <div className={styles.rejectBox}>
                <textarea
                  placeholder="Reason if sending back (employee will see this)"
                  value={rejectNote}
                  onChange={(e) => setRejectNote(e.target.value)}
                />
                <div className={styles.actions} style={{ marginTop: 10 }}>
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnOk}`}
                    disabled={busy}
                    onClick={() => void review("approve")}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnDanger}`}
                    disabled={busy}
                    onClick={() => void review("reject")}
                  >
                    Send back
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </OptionalAdminShell>
  );

  async function uploadForEmployee(employeeId: number, docType: string, file: File) {
    setBusy(true);
    try {
      const fd = new FormData();
      fd.set("employeeId", String(employeeId));
      fd.set("docType", docType);
      fd.set("actorLogin", loginId);
      fd.set("viewerId", viewerId);
      fd.set("file", file);
      const res = await fetch("/api/admin/employee-required-documents", {
        method: "POST",
        credentials: "same-origin",
        headers: viewerHeaders(viewerId),
        body: fd,
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Upload failed");
      showAppToast({ message: "Document uploaded for the employee.", variant: "success" });
      await load();
    } catch (err) {
      showAppToast({
        message: err instanceof Error ? err.message : "Upload failed",
        variant: "error",
      });
    } finally {
      setBusy(false);
    }
  }

  async function reviewDoc(
    employeeId: number,
    docType: string,
    action: "approve" | "reject",
    note = "",
  ) {
    setBusy(true);
    try {
      const res = await fetch("/api/admin/employee-required-documents", {
        method: "PATCH",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...viewerHeaders(viewerId),
        },
        body: JSON.stringify({
          employeeId,
          docType,
          action,
          note,
          actorLogin: loginId,
          viewerId,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Review failed");
      showAppToast({
        message: action === "approve" ? "Document approved." : "Sent back to employee.",
        variant: "success",
      });
      setViewer(null);
      await load();
    } catch (err) {
      showAppToast({
        message: err instanceof Error ? err.message : "Review failed",
        variant: "error",
      });
    } finally {
      setBusy(false);
    }
  }

  async function approveAll(row: EmpRow) {
    const pending = row.docs.filter((doc) => doc.status === "submitted");
    if (!pending.length) return;
    setBusy(true);
    try {
      for (const doc of pending) {
        const res = await fetch("/api/admin/employee-required-documents", {
          method: "PATCH",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            ...viewerHeaders(viewerId),
          },
          body: JSON.stringify({
            employeeId: row.id,
            docType: doc.type,
            action: "approve",
            actorLogin: loginId,
            viewerId,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || "Review failed");
      }
      showAppToast({ message: "Submitted documents approved.", variant: "success" });
      await load();
    } catch (err) {
      showAppToast({
        message: err instanceof Error ? err.message : "Review failed",
        variant: "error",
      });
    } finally {
      setBusy(false);
    }
  }
}
