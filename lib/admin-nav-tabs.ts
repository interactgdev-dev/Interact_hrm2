export type AdminNavTab = {
  name: string;
  path: string;
  group: string;
  parent?: string;
};

/** Admin sidebar tabs, flattened for dashboard search. Keep in sync with layout-dashboard. */
export const ADMIN_NAV_TABS: AdminNavTab[] = [
  { name: "Dashboard", path: "/dashboard", group: "Main" },
  { name: "Admin", path: "/admin", group: "Main" },
  { name: "Manage Leave", path: "/admin/manage-leaves?tab=requests", group: "HR", parent: "PTO" },
  { name: "Calendar", path: "/admin/calendar", group: "HR", parent: "PTO" },
  { name: "Summaries", path: "/summaries", group: "HR", parent: "Attendance" },
  { name: "Monthly Attendance", path: "/admin/monthly-attendance", group: "HR", parent: "Attendance" },
  { name: "Tungsten IN/OUT", path: "/admin/tungsten-in-out", group: "HR", parent: "Attendance" },
  { name: "Presence / Idle", path: "/admin/presence-idle", group: "HR", parent: "Attendance" },
  { name: "Employee Report", path: "/attendance/employee-report", group: "HR", parent: "Attendance" },
  { name: "Recruitment", path: "/recruitment", group: "HR" },
  { name: "Ticket Inbox", path: "/admin/tickets", group: "HR" },
  { name: "Employee Files", path: "/admin/employee-files", group: "HR" },
  { name: "Employee Documents", path: "/admin/employee-document-checklist", group: "HR" },
  { name: "Form Templates", path: "/admin/formats-library", group: "HR" },
  { name: "Medical Tracker", path: "/admin/medical-tracker", group: "HR" },
  { name: "Pending Appraisals", path: "/admin/pending-appraisals", group: "HR" },
  { name: "Add Employee", path: "/add-employee", group: "HR", parent: "Onboard" },
  { name: "Employee List", path: "/admin/employee-list", group: "HR", parent: "Onboard" },
  { name: "Face Enrollment", path: "/admin/face-enrollment", group: "HR", parent: "Onboard" },
  { name: "Employee Credentials", path: "/admin/employee-credentials", group: "HR", parent: "Onboard" },
  { name: "Shift Scheduler", path: "/admin/shift-scheduler", group: "HR", parent: "Shifts" },
  { name: "Shift Management", path: "/admin/shift-management", group: "HR", parent: "Shifts" },
  { name: "Monthly Payroll", path: "/admin/monthly-payroll", group: "HR", parent: "Payroll" },
  { name: "Commissions", path: "/admin/commissions", group: "HR", parent: "Payroll" },
  { name: "Claims", path: "/admin/claims", group: "HR", parent: "Payroll" },
  { name: "Loan & Advance", path: "/admin/financial-requests", group: "HR", parent: "Payroll" },
  { name: "Events", path: "/admin/events", group: "HR" },
  { name: "Departments", path: "/admin/departments", group: "HR" },
  { name: "Login Carousel", path: "/admin/login-carousel", group: "HR" },
  { name: "System Control", path: "/admin/system-control", group: "HR" },
  { name: "My Info", path: "/my-info", group: "Personal" },
  { name: "Performance", path: "/performance", group: "Personal" },
];

function normalize(value: string) {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function wordsOf(value: string) {
  return normalize(value).split(/[^a-z0-9]+/).filter(Boolean);
}

/** Prefix, word-start, or full/partial name — "sh", "shift", and "Shift Management" all match. */
export function adminTabMatches(tab: AdminNavTab, rawQuery: string) {
  const q = normalize(rawQuery);
  if (!q) return false;
  const haystacks = [tab.name, tab.parent || ""];
  if (normalize(tab.group) === q) return true;
  return haystacks.some((text) => {
    const n = normalize(text);
    if (!n) return false;
    return n.startsWith(q) || wordsOf(text).some((word) => word.startsWith(q));
  });
}

export function filterAdminNavTabs(rawQuery: string) {
  const q = normalize(rawQuery);
  if (!q) return [];
  return ADMIN_NAV_TABS.filter((tab) => adminTabMatches(tab, q));
}
