"use client";
import React, { useEffect, useMemo, useState } from "react";
import OptionalAdminShell from "@/app/components/OptionalAdminShell";
import styles from "./shift-management.module.css";
import tableStyles from "../../break-summary/break-summary.module.css";
import leaveStyles from "../../leave/leave.module.css";
import adminStyles from "../admin-page.module.css";
import { EmployeeTableNameCell } from "../../components/EmployeeTableNameCell";
import { useEmployeeDetailPopup } from "../../components/use-employee-detail-popup";
import { toastError, toastSuccess } from "@/lib/app-toast";
import {
  FaClock,
  FaCheckCircle,
  FaTimesCircle,
  FaSave,
} from "react-icons/fa";

interface Employee {
  id: number;
  first_name: string;
  last_name: string;
  status: string;
  shift_name?: string;
  start_time?: string;
  end_time?: string;
  assigned_date?: string;
  assignment_id?: number;
  allow_overtime?: number;
  department_name?: string;
  pseudonym?: string;
}

interface Department {
  id: number;
  name: string;
}

interface MasterShift {
  id: number;
  name: string;
  shift_in: string;
  shift_out: string;
  overtime_daily: number;
  working_days: string;
}

// Convert 24-hour time to 12-hour format with AM/PM
const formatTimeTo12Hour = (time: string): string => {
  if (!time) return "";
  const [hours, minutes] = time.split(":");
  const hour = parseInt(hours, 10);
  const ampm = hour >= 12 ? "PM" : "AM";
  const displayHour = hour % 12 || 12;
  return `${displayHour}:${minutes} ${ampm}`;
};

export default function ShiftManagementPage() {
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [masterShifts, setMasterShifts] = useState<MasterShift[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "inactive">("active");
  const [selectedScope, setSelectedScope] = useState<string>(""); // all, dept-<id>, emp-<id>
  const [selectedAll, setSelectedAll] = useState(false);
  const [selectedEmployeeIds, setSelectedEmployeeIds] = useState<number[]>([]);
  const [selectedMasterShift, setSelectedMasterShift] = useState<string>("");
  const [shiftName, setShiftName] = useState("");
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [assigningId, setAssigningId] = useState<number | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editAssignmentId, setEditAssignmentId] = useState<number | null>(null);
  const [editShiftName, setEditShiftName] = useState("");
  const [editStartTime, setEditStartTime] = useState("");
  const [editEndTime, setEditEndTime] = useState("");
  const [editAllowOvertime, setEditAllowOvertime] = useState(true);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [targetSearch, setTargetSearch] = useState("");
  
  // Overtime Target Selection States
  const [overtimeScope, setOvertimeScope] = useState<string>("");
  const [overtimeSelectedAll, setOvertimeSelectedAll] = useState(false);
  const [overtimeSelectedEmployeeIds, setOvertimeSelectedEmployeeIds] = useState<number[]>([]);
  const [overtimeDropdownOpen, setOvertimeDropdownOpen] = useState(false);
  const [overtimeTargetSearch, setOvertimeTargetSearch] = useState("");
  const [updatingOvertimeId, setUpdatingOvertimeId] = useState<number | null>(null);
  const [listPopup, setListPopup] = useState<"inactive" | "unassigned" | null>(null);
  const { openFromRow, popup, getPhoto } = useEmployeeDetailPopup();

  useEffect(() => {
    fetchEmployees();
    fetchDepartments();
    fetchMasterShifts();
  }, []);

  const isActiveStatus = (status?: string) => {
    const s = String(status || "").toLowerCase();
    return s === "active" || s === "enabled";
  };

  const matchesStatusFilter = (status?: string) => {
    if (statusFilter === "all") return true;
    const active = isActiveStatus(status);
    return statusFilter === "active" ? active : !active;
  };

  const hasAssignedShift = (emp: Employee) =>
    Boolean(emp.shift_name && emp.start_time && emp.end_time);

  const overtimeSearchMatches = (emp: Employee, rawTerm: string) => {
    const term = rawTerm.trim().toLowerCase();
    if (!term) return true;
    const pseudo = String(emp.pseudonym || "").trim().toLowerCase();
    const first = String(emp.first_name || "").toLowerCase();
    const last = String(emp.last_name || "").toLowerCase();
    const full = `${first} ${last}`.trim();
    return (
      first.includes(term) ||
      last.includes(term) ||
      full.includes(term) ||
      String(emp.id).includes(term) ||
      (Boolean(pseudo) && pseudo !== "-" && pseudo.includes(term))
    );
  };

  const assignedShiftIds = (extraFilter?: (emp: Employee) => boolean) =>
    employees
      .filter(
        (emp) =>
          matchesStatusFilter(emp.status) &&
          hasAssignedShift(emp) &&
          (!extraFilter || extraFilter(emp)),
      )
      .map((emp) => emp.id);

  const resolveOvertimeTargets = (): number[] | null => {
    const hasManualEmployees = overtimeSelectedEmployeeIds.length > 0;
    if (!overtimeSelectedAll && !overtimeScope && !hasManualEmployees) {
      return null;
    }

    const isAll = overtimeSelectedAll || overtimeScope === "all";
    const isDept = overtimeScope.startsWith("dept-");

    if (isAll) return assignedShiftIds();
    if (isDept) {
      const deptId = parseInt(overtimeScope.replace("dept-", ""), 10);
      const deptName = departments.find((d) => d.id === deptId)?.name;
      return assignedShiftIds((emp) => emp.department_name === deptName);
    }
    return overtimeSelectedEmployeeIds.filter((id) => {
      const emp = employees.find((e) => e.id === id);
      return emp ? hasAssignedShift(emp) : false;
    });
  };

  // Keep selections in sync when "all" is toggled or list changes
  useEffect(() => {
    if (selectedAll) {
      setSelectedEmployeeIds(employees.filter((e) => matchesStatusFilter(e.status)).map((e) => e.id));
    }
  }, [selectedAll, employees, statusFilter]);

  const fetchEmployees = async () => {
    try {
      setLoading(true);
      const res = await fetch("/api/hrm-shifts-assignments", {
        cache: "no-store",
        headers: { "Cache-Control": "no-cache" },
      });
      const data = await res.json();
      if (!data.success || !Array.isArray(data.employees)) {
        toastError(data.error || "Failed to fetch employees");
        return;
      }

      // Start with base shift-management API data first so table always shows.
      const baseEmployees: Employee[] = data.employees.map((emp: any) => ({
        ...emp,
        first_name: emp.first_name || "",
        last_name: emp.last_name || "",
      }));

      // Fetch employee list for department (best effort).
      const deptMap = new Map<number, string>();
      const employeeInfoMap = new Map<number, { first_name?: string; last_name?: string; status?: string; pseudonym?: string }>();
      try {
        const empListRes = await fetch("/api/employee-list");
        const empListData = await empListRes.json();
        if (empListData.success && Array.isArray(empListData.employees)) {
          empListData.employees.forEach((emp: any) => {
            deptMap.set(Number(emp.id), emp.department_name || "-");
            employeeInfoMap.set(Number(emp.id), {
              first_name: emp.first_name || "",
              last_name: emp.last_name || "",
              status: emp.status || "",
              pseudonym: emp.pseudonym || "-",
            });
          });
        }
      } catch {
        // keep defaults if enrichment fails
      }

      // Fetch attendance data to get pseudonym (best effort).
      const pseudonymMap = new Map<number, string>();
      try {
        const attendanceRes = await fetch("/api/attendance?fromDate=2020-01-01&toDate=2099-12-31");
        const attendanceData = await attendanceRes.json();
        if (attendanceData.success && Array.isArray(attendanceData.attendance)) {
          attendanceData.attendance.forEach((att: any) => {
            const empId = Number(att.employee_id);
            if (!pseudonymMap.has(empId)) {
              pseudonymMap.set(empId, att.pseudonym || "-");
            }
          });
        }
      } catch {
        // keep defaults if enrichment fails
      }

      // Merge enrichment maps
      const enrichedEmployees = baseEmployees.map((emp: Employee) => {
        const info = employeeInfoMap.get(Number(emp.id));
        return {
          ...emp,
          first_name: emp.first_name || info?.first_name || "",
          last_name: emp.last_name || info?.last_name || "",
          status: info?.status || emp.status || "",
          department_name: deptMap.get(Number(emp.id)) || emp.department_name || "-",
          pseudonym:
            pseudonymMap.get(Number(emp.id)) ||
            emp.pseudonym ||
            info?.pseudonym ||
            "-",
        };
      });
      setEmployees(enrichedEmployees);
    } catch (err) {
      toastError("Failed to fetch employees");
    } finally {
      setLoading(false);
    }
  };

  const fetchDepartments = async () => {
    try {
      const res = await fetch("/api/departments");
      const data = await res.json();
      if (data.success && Array.isArray(data.departments)) {
        setDepartments(data.departments);
      } else if (Array.isArray(data)) {
        // Fallback for old API format
        setDepartments(data);
      }
    } catch (err) {
      console.error("Failed to fetch departments:", err);
    }
  };
  const fetchMasterShifts = async () => {
    try {
      const res = await fetch("/api/master-shifts");
      const data = await res.json();
      if (data.success) {
        setMasterShifts(data.shifts || []);
      }
    } catch (err) {
      console.error("Error fetching master shifts:", err);
    }
  };

  const handleMasterShiftChange = (shiftId: string) => {
    setSelectedMasterShift(shiftId);
    const shift = masterShifts.find(s => s.id === parseInt(shiftId));
    if (shift) {
      setShiftName(shift.name);
      setStartTime(shift.shift_in);
      setEndTime(shift.shift_out);
    }
  };

  const toTimeValue = (time?: string) => {
    if (!time) return "";
    return String(time).slice(0, 5);
  };

  const handleAssignMasterShiftToEmployee = async (employeeId: number, masterShiftId: number) => {
    const shift = masterShifts.find((s) => s.id === masterShiftId);
    if (!shift) {
      toastError("Shift not found");
      return;
    }
    setAssigningId(employeeId);
    try {
      const res = await fetch("/api/hrm-shifts-assignments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          employee_id: employeeId,
          shift_name: shift.name,
          start_time: toTimeValue(shift.shift_in),
          end_time: toTimeValue(shift.shift_out),
          allow_overtime: Number(shift.overtime_daily) === 1,
        }),
      });
      const data = await res.json();
      if (data.success) {
        toastSuccess(`Shift "${shift.name}" assigned.`);
        fetchEmployees();
      } else {
        toastError(data.error || "Failed to assign shift");
      }
    } catch {
      toastError("Failed to assign shift");
    } finally {
      setAssigningId(null);
    }
  };
  const handleAssignShift = async () => {
    const hasManualEmployees = selectedEmployeeIds.length > 0;

    if (!selectedAll && !selectedScope && !hasManualEmployees) {
      toastError("Please select target (all / department / employees)");
      return;
    }

    if (!shiftName || !startTime || !endTime) {
      toastError("Please fill all fields");
      return;
    }

    const isAll = selectedAll || selectedScope === "all";
    const isDept = selectedScope.startsWith("dept-");

    const payload: any = {
      shift_name: shiftName,
      start_time: startTime,
      end_time: endTime,
    };

    if (isAll) {
      payload.employee_ids = employees.filter((e) => matchesStatusFilter(e.status)).map((e) => e.id);
    } else if (isDept) {
      const deptId = parseInt(selectedScope.replace("dept-", ""));
      const deptName = departments.find((d) => d.id === deptId)?.name;
      payload.employee_ids = employees
        .filter((e) => e.department_name === deptName && matchesStatusFilter(e.status))
        .map((e) => e.id);
    } else if (hasManualEmployees) {
      payload.employee_ids = selectedEmployeeIds;
    } else {
      toastError("Invalid selection");
      return;
    }

    if (!Array.isArray(payload.employee_ids) || payload.employee_ids.length === 0) {
      toastError("No employees found for the current status filter");
      return;
    }

    setAssigningId(null);

    try {
      const res = await fetch("/api/hrm-shifts-assignments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (data.success) {
        toastSuccess("Shift assigned successfully!");
        setShiftName("");
        setStartTime("");
        setEndTime("");
        setSelectedScope("");
        setSelectedAll(false);
        setSelectedEmployeeIds([]);
        fetchEmployees();
      } else {
        toastError(data.error || "Failed to assign shift");
      }
    } catch (err) {
      toastError("Failed to assign shift");
    } finally {
      setAssigningId(null);
    }
  };

  const handleEditShift = (emp: Employee) => {
    setEditingId(emp.id);
    setEditAssignmentId(emp.assignment_id || null);
    setEditShiftName(emp.shift_name || "");
    setEditStartTime(toTimeValue(emp.start_time));
    setEditEndTime(toTimeValue(emp.end_time));
    setEditAllowOvertime((emp as any).allow_overtime !== false);
  };

  const applyMasterShiftToEdit = (shiftId: string) => {
    const shift = masterShifts.find((s) => String(s.id) === String(shiftId));
    if (!shift) return;
    setEditShiftName(shift.name);
    setEditStartTime(toTimeValue(shift.shift_in));
    setEditEndTime(toTimeValue(shift.shift_out));
    setEditAllowOvertime(Number(shift.overtime_daily) === 1);
  };

  const handleUpdateShift = async () => {
    if (!editingId) {
      toastError("Employee is required");
      return;
    }
    if (!editStartTime || !editEndTime) {
      toastError("Please fill both start and end times");
      return;
    }

    try {
      const res = await fetch("/api/hrm-shifts-assignments", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editAssignmentId,
          employee_id: editingId,
          shift_name: editShiftName,
          start_time: editStartTime,
          end_time: editEndTime,
          allow_overtime: editAllowOvertime,
        }),
      });

      const data = await res.json();
      if (data.success) {
        toastSuccess("Shift timing updated successfully!");
        // Instant UI update — don't wait for full refetch / browser cache.
        setEmployees((prev) =>
          prev.map((emp) =>
            emp.id === editingId
              ? {
                  ...emp,
                  assignment_id: data.assignment_id ?? emp.assignment_id,
                  shift_name: data.shift_name ?? editShiftName,
                  start_time: data.start_time ?? editStartTime,
                  end_time: data.end_time ?? editEndTime,
                  allow_overtime:
                    data.allow_overtime !== undefined
                      ? data.allow_overtime
                      : editAllowOvertime
                        ? 1
                        : 0,
                  assigned_date: data.assigned_date ?? data.effective_from ?? emp.assigned_date,
                }
              : emp,
          ),
        );
        setEditingId(null);
        setEditAssignmentId(null);
        void fetchEmployees();
      } else {
        toastError(data.error || "Failed to update shift");
      }
    } catch (err) {
      toastError("Failed to update shift");
    }
  };

  const handleCancelEdit = () => {
    setEditingId(null);
    setEditAssignmentId(null);
    setEditShiftName("");
    setEditStartTime("");
    setEditEndTime("");
    setEditAllowOvertime(true);
  };

  const toggleEmployeeSelection = (empId: number) => {
    setSelectedAll(false);
    setSelectedScope("");
    setSelectedEmployeeIds((prev) =>
      prev.includes(empId) ? prev.filter((id) => id !== empId) : [...prev, empId]
    );
  };

  const toggleOvertimeEmployeeSelection = (empId: number) => {
    setOvertimeSelectedAll(false);
    setOvertimeScope("");
    setOvertimeSelectedEmployeeIds((prev) =>
      prev.includes(empId) ? prev.filter((id) => id !== empId) : [...prev, empId]
    );
  };

  const handleAllowOvertime = async () => {
    const targetEmployees = resolveOvertimeTargets();
    if (targetEmployees == null) {
      toastError("Please select target for overtime (all / department / employees)");
      return;
    }

    setUpdatingOvertimeId(null);

    try {
      if (targetEmployees.length === 0) {
        toastError("No employees with an assigned shift in this selection");
        return;
      }

      const res = await fetch("/api/hrm-shifts-assignments", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          employee_ids: targetEmployees,
          allow_overtime: true,
        }),
      });

      const data = await res.json();
      if (!data.success) {
        toastError(data.error || "Failed to allow overtime for selected employees");
        return;
      }

      toastSuccess("Overtime allowed for employees with an assigned shift.");
      setOvertimeScope("");
      setOvertimeSelectedAll(false);
      setOvertimeSelectedEmployeeIds([]);
      fetchEmployees();
    } catch (err) {
      toastError("Failed to update overtime settings");
    } finally {
      setUpdatingOvertimeId(null);
    }
  };

  const handleDisallowOvertime = async () => {
    const targetEmployees = resolveOvertimeTargets();
    if (targetEmployees == null) {
      toastError("Please select target (all / department / employees)");
      return;
    }

    setUpdatingOvertimeId(null);

    try {
      if (targetEmployees.length === 0) {
        toastError("No employees with an assigned shift in this selection");
        return;
      }

      const res = await fetch("/api/hrm-shifts-assignments", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          employee_ids: targetEmployees,
          allow_overtime: false,
        }),
      });

      const data = await res.json();
      if (!data.success) {
        toastError(data.error || "Failed to disallow overtime for selected employees");
        return;
      }

      toastSuccess("Overtime turned off for employees with an assigned shift.");
      setOvertimeScope("");
      setOvertimeSelectedAll(false);
      setOvertimeSelectedEmployeeIds([]);
      fetchEmployees();
    } catch (err) {
      toastError("Failed to update overtime settings");
    } finally {
      setUpdatingOvertimeId(null);
    }
  };

  const handleDeleteShift = async (emp: Employee) => {
    if (!emp.assignment_id) {
      toastError("No shift assignment found");
      return;
    }

    if (!confirm(`Are you sure you want to delete shift assignment for ${emp.first_name} ${emp.last_name}?`)) {
      return;
    }

    try {
      const res = await fetch("/api/hrm-shifts-assignments", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: emp.assignment_id, employee_id: emp.id }),
      });

      const data = await res.json();
      if (data.success) {
        toastSuccess("Shift assignment deleted successfully!");
        fetchEmployees();
      } else {
        toastError(data.error || "Failed to delete shift");
      }
    } catch (err) {
      toastError("Failed to delete shift");
    }
  };

  const getStatusColor = (status: string) => {
    return status === "enabled" || status === "active"
      ? styles.statusActive
      : styles.statusInactive;
  };

  const filteredEmployees = employees.filter((emp) => {
    if (!matchesStatusFilter(emp.status)) return false;
    const term = search.trim().toLowerCase();
    const matchesSearch =
      !term ||
      emp.first_name?.toLowerCase().includes(term) ||
      emp.last_name?.toLowerCase().includes(term) ||
      emp.id?.toString().includes(term) ||
      (emp.pseudonym || "").toLowerCase().includes(term) ||
      `${emp.first_name || ""} ${emp.last_name || ""}`.toLowerCase().includes(term);
    
    // Filter by selected department if a department is selected
    if (selectedScope.startsWith("dept-")) {
      const selectedDeptId = parseInt(selectedScope.replace("dept-", ""));
      const selectedDept = departments.find(d => d.id === selectedDeptId);
      const matchesDepartment = emp.department_name === selectedDept?.name;
      return matchesSearch && matchesDepartment;
    }
    
    return matchesSearch;
  });

  const stats = useMemo(() => {
    const total = employees.length;
    const active = employees.filter((e) => isActiveStatus(e.status)).length;
    const inactiveEmployees = employees.filter((e) => !isActiveStatus(e.status));
    const inactive = inactiveEmployees.length;
    const unassigned = employees.filter((e) => !hasAssignedShift(e));
    const deptCount = new Set(
      employees
        .map((e) => (e.department_name || "").trim())
        .filter((name) => name && name !== "-")
    ).size;
    return {
      total,
      active,
      inactive,
      inactiveEmployees,
      unassigned,
      unassignedCount: unassigned.length,
      deptCount,
      activePct: total ? Math.round((active / total) * 100) : 0,
      inactivePct: total ? Math.round((inactive / total) * 100) : 0,
    };
  }, [employees]);

  return (
    <OptionalAdminShell>
      <div className={adminStyles.page}>
      <div className={tableStyles.breakSummaryContainer}>
        <div className={adminStyles.pageHeader}>
          <div>
            <h1 className={adminStyles.pageHeaderTitle}>
              <FaClock style={{ marginRight: 10, color: "#0f766e", verticalAlign: "middle" }} />
              Shift Management
            </h1>
            <p className={tableStyles.mgmtAttMeta} style={{ marginTop: 4 }}>
              Assign shifts and timings to employees
            </p>
          </div>
        </div>

        <div className={styles.statsRow}>
          <div className={`${styles.statCard} ${styles.statPurple}`}>
            <span className={styles.statLabel}>Total Employees</span>
            <span className={styles.statValue}>{stats.total}</span>
            <span className={styles.statHint}>
              across {stats.deptCount} department{stats.deptCount === 1 ? "" : "s"}
            </span>
          </div>
          <div className={`${styles.statCard} ${styles.statGreen}`}>
            <span className={styles.statLabel}>Active</span>
            <span className={styles.statValue}>{stats.active}</span>
            <span className={styles.statHint}>{stats.activePct}% of workforce</span>
          </div>
          <button
            type="button"
            className={`${styles.statCard} ${styles.statRed} ${styles.statClickable}`}
            onClick={() => setListPopup("inactive")}
            title="Show inactive employees"
          >
            <span className={styles.statLabel}>Inactive</span>
            <span className={styles.statValue}>{stats.inactive}</span>
            <span className={styles.statHint}>{stats.inactivePct}% of workforce</span>
          </button>
          <button
            type="button"
            className={`${styles.statCard} ${styles.statOrange} ${styles.statClickable}`}
            onClick={() => setListPopup("unassigned")}
            title="Show employees without an assigned shift"
          >
            <span className={styles.statLabel}>Not Assigned</span>
            <span className={styles.statValue}>{stats.unassignedCount}</span>
            <span className={styles.statHint}>need a shift today</span>
          </button>
        </div>

        <div className={leaveStyles.toolbar}>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as "all" | "active" | "inactive")}
            className={leaveStyles.toolbarSelect}
            title="Filter employees by status"
          >
            <option value="all">All</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
          <div className={leaveStyles.searchWrap}>
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden
            >
              <circle cx="11" cy="11" r="7" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            <input
              type="search"
              className={leaveStyles.toolbarSearch}
              placeholder="Search by name, pseudo name, or ID..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              autoComplete="off"
            />
          </div>
          <span className={tableStyles.empListShowing}>
            Showing: {filteredEmployees.length} /{" "}
            {employees.filter((e) => matchesStatusFilter(e.status)).length}
          </span>
        </div>

        <div className={styles.controlsContainer}>
          <div className={styles.controlGroup}>
            <label className={styles.controlLabel}>Select Target</label>
            <div className={styles.customDropdown}>
              <div
                className={styles.dropdownToggle}
                onClick={() => setDropdownOpen(!dropdownOpen)}
              >
                {selectedAll ? (
                  <span className={styles.selectedBadge}>✓ All employees selected</span>
                ) : selectedScope.startsWith("dept-") ? (
                  `Department: ${departments.find(d => d.id === parseInt(selectedScope.replace("dept-", "")))?.name}`
                ) : selectedEmployeeIds.length > 0 ? (
                  `${selectedEmployeeIds.length} employee${selectedEmployeeIds.length > 1 ? "s" : ""} selected`
                ) : selectedScope === "" ? (
                  "-- Choose Target --"
                ) : (
                  "-- Choose Target --"
                )}
              </div>
              {dropdownOpen && (
                <div className={styles.dropdownMenu}>
                  <input
                    type="text"
                    placeholder="Search employees..."
                    value={targetSearch}
                    onChange={(e) => setTargetSearch(e.target.value.toLowerCase())}
                    className={styles.dropdownSearch}
                    autoFocus
                  />
                  <div className={styles.dropdownContent}>
                    <div
                      className={`${styles.dropdownOption} ${selectedAll ? styles.dropdownOptionSelected : ""}`}
                      onClick={() => {
                        setSelectedAll(true);
                        setSelectedScope("all");
                        setSelectedEmployeeIds(employees.filter((e) => matchesStatusFilter(e.status)).map((e) => e.id));
                        setDropdownOpen(false);
                        setTargetSearch("");
                      }}
                    >
                      <div className={styles.optionRow}>
                        <span
                          className={`${styles.optionCheckbox} ${selectedAll ? styles.optionCheckboxChecked : ""}`}
                        >
                          {selectedAll ? "✓" : ""}
                        </span>
                        <span>Assign to all employees</span>
                      </div>
                    </div>
                    
                    {departments.length > 0 && (
                      <React.Fragment key="target-departments-group">
                        <div className={styles.dropdownGroup}>Departments</div>
                        {departments.map((d, idx) => (
                          <div
                            key={`target-dept-${d.id}-${idx}`}
                            className={`${styles.dropdownOption} ${selectedScope === `dept-${d.id}` ? styles.dropdownOptionSelected : ""}`}
                            onClick={() => {
                              setSelectedScope(`dept-${d.id}`);
                              setSelectedAll(false);
                              setSelectedEmployeeIds([]);
                              setDropdownOpen(false);
                              setTargetSearch("");
                            }}
                          >
                            <div className={styles.optionRow}>
                              <span
                                className={`${styles.optionCheckbox} ${selectedScope === `dept-${d.id}` ? styles.optionCheckboxChecked : ""}`}
                              >
                                {selectedScope === `dept-${d.id}` ? "✓" : ""}
                              </span>
                              <span>📁 {d.name}</span>
                            </div>
                          </div>
                        ))}
                      </React.Fragment>
                    )}

                    <div className={styles.dropdownGroup}>Employees</div>
                    {employees
                      .filter(emp => {
                        if (!matchesStatusFilter(emp.status)) return false;
                        const term = targetSearch.toLowerCase();
                        return (
                          emp.first_name?.toLowerCase().includes(term) ||
                          emp.last_name?.toLowerCase().includes(term) ||
                          emp.id?.toString().includes(term) ||
                          (emp.pseudonym || "").toLowerCase().includes(term) ||
                          `${emp.first_name || ""} ${emp.last_name || ""}`.toLowerCase().includes(term)
                        );
                      })
                      .map((emp, idx) => (
                        <div
                          key={`target-emp-${emp.id}-${idx}`}
                          className={`${styles.dropdownOption} ${selectedAll || selectedEmployeeIds.includes(emp.id) ? styles.dropdownOptionSelected : ""}`}
                          onClick={() => {
                            toggleEmployeeSelection(emp.id);
                            if (emp?.shift_name) {
                              setShiftName(emp.shift_name);
                              setStartTime(emp.start_time || "");
                              setEndTime(emp.end_time || "");
                            }
                          }}
                        >
                          <div className={styles.optionRow}>
                            <span
                              className={`${styles.optionCheckbox} ${selectedAll || selectedEmployeeIds.includes(emp.id) ? styles.optionCheckboxChecked : ""}`}
                            >
                              {selectedAll || selectedEmployeeIds.includes(emp.id) ? "✓" : ""}
                            </span>
                            <span>{emp.id} - {emp.first_name} {emp.last_name}</span>
                          </div>
                        </div>
                      ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className={styles.controlGroup}>
            <label className={styles.controlLabel}>Select Predefined Shift (Optional)</label>
            <select
              value={selectedMasterShift}
              onChange={(e) => handleMasterShiftChange(e.target.value)}
              className={styles.controlInput}
            >
              <option value="">-- Select from Shift Scheduler --</option>
              {masterShifts.map((shift, idx) => (
                <option key={`master-shift-${shift.id}-${idx}`} value={shift.id}>
                  {shift.name} ({shift.shift_in} - {shift.shift_out})
                </option>
              ))}
            </select>
          </div>

          <div className={styles.divider}>OR Enter Manually</div>

          <div className={styles.controlGroup}>
            <label className={styles.controlLabel}>Shift Name</label>
            <input
              type="text"
              placeholder="e.g., Morning, Afternoon, Night"
              value={shiftName}
              onChange={(e) => setShiftName(e.target.value)}
              className={styles.controlInput}
            />
          </div>

          <div className={styles.controlGroup}>
            <label className={styles.controlLabel}>Start Time</label>
            <input
              type="time"
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
              className={styles.controlInput}
            />
          </div>

          <div className={styles.controlGroup}>
            <label className={styles.controlLabel}>End Time</label>
            <input
              type="time"
              value={endTime}
              onChange={(e) => setEndTime(e.target.value)}
              className={styles.controlInput}
            />
          </div>

          <button
            onClick={handleAssignShift}
            className={styles.assignButton}
            disabled={assigningId !== null}
          >
            <FaSave /> {assigningId !== null ? "Assigning..." : "Assign"}
          </button>
        </div>

        {/* OVERTIME ALLOWANCE SECTION */}
        <div style={{ marginTop: "35px", backgroundColor: "#F7FAFC", borderRadius: "10px", padding: "20px", border: "1px solid #E2E8F0" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: "200px" }}>
              <FaClock style={{ color: "#ED8936", fontSize: "16px" }} />
              <span style={{ fontSize: "13px", fontWeight: "600", color: "#2D3748" }}>Select Target for Over Time</span>
            </div>

            <div style={{ flex: 1, minWidth: "250px" }}>
              <div className={styles.customDropdown}>
                <div
                  className={styles.dropdownToggle}
                  onClick={() => setOvertimeDropdownOpen(!overtimeDropdownOpen)}
                  style={{ padding: "9px 12px", fontSize: "13px", borderRadius: "6px" }}
                >
                  {overtimeSelectedAll ? (
                    <span style={{ color: "#48BB78", fontWeight: "600" }}>✓ All</span>
                  ) : overtimeScope.startsWith("dept-") ? (
                    `Dept: ${departments.find(d => d.id === parseInt(overtimeScope.replace("dept-", "")))?.name || "..."}`
                  ) : overtimeSelectedEmployeeIds.length > 0 ? (
                    `${overtimeSelectedEmployeeIds.length} emp${overtimeSelectedEmployeeIds.length > 1 ? "s" : ""}`
                  ) : (
                    "-- Choose --"
                  )}
                </div>

                {overtimeDropdownOpen && (
                  <div className={styles.dropdownMenu} style={{ maxHeight: "350px", overflowY: "auto" }}>
                    <input
                      type="text"
                      placeholder="Search name, ID or P.Name..."
                      value={overtimeTargetSearch}
                      onChange={(e) => setOvertimeTargetSearch(e.target.value)}
                      className={styles.dropdownSearch}
                      autoFocus
                      style={{ padding: "8px 10px", fontSize: "13px", marginBottom: "6px" }}
                    />

                    <div className={styles.dropdownContent}>
                      {!overtimeTargetSearch.trim() ? (
                      <div
                        className={`${styles.dropdownOption} ${overtimeSelectedAll ? styles.dropdownOptionSelected : ""}`}
                        onClick={() => {
                          setOvertimeSelectedAll(true);
                          setOvertimeScope("all");
                          setOvertimeSelectedEmployeeIds(assignedShiftIds());
                          setOvertimeDropdownOpen(false);
                          setOvertimeTargetSearch("");
                        }}
                        style={{ padding: "8px 10px", fontSize: "13px" }}
                      >
                        <div className={styles.optionRow}>
                          <span className={`${styles.optionCheckbox} ${overtimeSelectedAll ? styles.optionCheckboxChecked : ""}`}>
                            {overtimeSelectedAll ? "✓" : ""}
                          </span>
                          <span>All employees with a shift</span>
                        </div>
                      </div>
                      ) : null}

                      {!overtimeTargetSearch.trim() && departments.length > 0 && (
                        <React.Fragment key="overtime-departments-group">
                          <div className={styles.dropdownGroup}>Departments</div>
                          {departments.map((d, idx) => (
                            <div
                              key={`ot-dept-${d.id}-${idx}`}
                              className={`${styles.dropdownOption} ${overtimeScope === `dept-${d.id}` ? styles.dropdownOptionSelected : ""}`}
                              onClick={() => {
                                setOvertimeScope(`dept-${d.id}`);
                                setOvertimeSelectedAll(false);
                                setOvertimeSelectedEmployeeIds([]);
                                setOvertimeDropdownOpen(false);
                                setOvertimeTargetSearch("");
                              }}
                              style={{ padding: "8px 10px", fontSize: "13px" }}
                            >
                              <div className={styles.optionRow}>
                                <span className={`${styles.optionCheckbox} ${overtimeScope === `dept-${d.id}` ? styles.optionCheckboxChecked : ""}`}>
                                  {overtimeScope === `dept-${d.id}` ? "✓" : ""}
                                </span>
                                <span>{d.name}</span>
                              </div>
                            </div>
                          ))}
                        </React.Fragment>
                      )}

                      <div className={styles.dropdownGroup}>Employees</div>
                      {employees
                        .filter((emp) => {
                          if (!matchesStatusFilter(emp.status)) return false;
                          return overtimeSearchMatches(emp, overtimeTargetSearch);
                        })
                        .map((emp, idx) => (
                          <div
                            key={`ot-emp-${emp.id}-${idx}`}
                            className={`${styles.dropdownOption} ${overtimeSelectedEmployeeIds.includes(emp.id) ? styles.dropdownOptionSelected : ""}`}
                            onClick={() => toggleOvertimeEmployeeSelection(emp.id)}
                            style={{ padding: "8px 10px", fontSize: "13px" }}
                          >
                            <div className={styles.optionRow}>
                              <span className={`${styles.optionCheckbox} ${overtimeSelectedEmployeeIds.includes(emp.id) ? styles.optionCheckboxChecked : ""}`}>
                                {overtimeSelectedEmployeeIds.includes(emp.id) ? "✓" : ""}
                              </span>
                              <span>
                                {emp.id} - {emp.first_name} {emp.last_name}
                                {emp.pseudonym && emp.pseudonym !== "-" ? ` (${emp.pseudonym})` : ""}
                              </span>
                            </div>
                          </div>
                        ))}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <button
              onClick={handleAllowOvertime}
              disabled={updatingOvertimeId !== null}
              style={{
                padding: "8px 14px",
                fontSize: "13px",
                backgroundColor: "#48BB78",
                color: "white",
                border: "none",
                borderRadius: "6px",
                cursor: updatingOvertimeId !== null ? "not-allowed" : "pointer",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "5px",
                transition: "all 0.2s ease",
                opacity: updatingOvertimeId !== null ? 0.65 : 1,
                boxShadow: "0 2px 6px rgba(72, 187, 120, 0.15)",
                whiteSpace: "nowrap"
              }}
              onMouseEnter={(e) => {
                if (updatingOvertimeId === null) {
                  e.currentTarget.style.backgroundColor = "#38A169";
                  e.currentTarget.style.boxShadow = "0 3px 10px rgba(72, 187, 120, 0.25)";
                }
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = "#48BB78";
                e.currentTarget.style.boxShadow = "0 2px 6px rgba(72, 187, 120, 0.15)";
              }}
            >
              <FaCheckCircle style={{ fontSize: "12px" }} />
              <span>{updatingOvertimeId !== null ? "..." : "Allow"}</span>
            </button>
            <button
              onClick={handleDisallowOvertime}
              disabled={updatingOvertimeId !== null}
              style={{
                padding: "8px 14px",
                fontSize: "13px",
                backgroundColor: "#E53E3E",
                color: "white",
                border: "none",
                borderRadius: "6px",
                cursor: updatingOvertimeId !== null ? "not-allowed" : "pointer",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "5px",
                transition: "all 0.2s ease",
                opacity: updatingOvertimeId !== null ? 0.65 : 1,
                boxShadow: "0 2px 6px rgba(229, 62, 62, 0.15)",
                whiteSpace: "nowrap",
              }}
              onMouseEnter={(e) => {
                if (updatingOvertimeId === null) {
                  e.currentTarget.style.backgroundColor = "#C53030";
                  e.currentTarget.style.boxShadow = "0 3px 10px rgba(229, 62, 62, 0.25)";
                }
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = "#E53E3E";
                e.currentTarget.style.boxShadow = "0 2px 6px rgba(229, 62, 62, 0.15)";
              }}
            >
              <FaTimesCircle style={{ fontSize: "12px" }} />
              <span>{updatingOvertimeId !== null ? "..." : "Not Allow"}</span>
            </button>
          </div>
        </div>

        <div className={leaveStyles.reqTableShell} style={{ marginTop: 16 }}>
          <div className={tableStyles.shiftMgmtScroll}>
          <table className={`${leaveStyles.reqTable} ${tableStyles.shiftMgmtTableFit}`}>
            <thead>
              <tr>
                <th>ID</th>
                <th>Name</th>
                <th>Pseudonym</th>
                <th>Department</th>
                <th>Status</th>
                <th>Shift</th>
                <th>Shift Timing</th>
                <th>Overtime?</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
                {employees.length === 0 ? (
                  <tr>
                    <td colSpan={9} className={leaveStyles.reqEmpty}>
                      No employees found
                    </td>
                  </tr>
                ) : filteredEmployees.length === 0 ? (
                  <tr>
                    <td colSpan={9} className={leaveStyles.reqEmpty}>
                      No employees match this filter
                    </td>
                  </tr>
                ) : (
                  filteredEmployees.map((emp, idx) => (
                    <tr key={`row-emp-${emp.id}-${idx}`}>
                      <td className={leaveStyles.reqId}>
                        {emp.id}
                      </td>
                      <td>
                        {editingId === emp.id ? (
                          <span>{emp.first_name} {emp.last_name}</span>
                        ) : (
                          <EmployeeTableNameCell
                            name={`${emp.first_name} ${emp.last_name}`.trim()}
                            employeeId={emp.id}
                            photo={getPhoto(emp.id)}
                            onOpen={() =>
                              openFromRow({
                                id: emp.id,
                                first_name: emp.first_name,
                                last_name: emp.last_name,
                                pseudonym: emp.pseudonym,
                                department_name: emp.department_name,
                                shift_name: emp.shift_name,
                                start_time: emp.start_time,
                                end_time: emp.end_time,
                              })
                            }
                          />
                        )}
                      </td>
                      <td>{emp.pseudonym || '-'}</td>
                      <td>{emp.department_name || '-'}</td>
                      <td>
                        <span className={getStatusColor(emp.status)}>
                          {emp.status === "enabled" || emp.status === "active"
                            ? "Active"
                            : "Inactive"}
                        </span>
                      </td>
                      <td>
                        {editingId === emp.id ? (
                          <select
                            className={styles.controlInput}
                            value={
                              masterShifts.find((s) => s.name === editShiftName)?.id?.toString() ||
                              (editShiftName ? "__current__" : "")
                            }
                            onChange={(e) => {
                              if (e.target.value === "__current__") return;
                              applyMasterShiftToEdit(e.target.value);
                            }}
                          >
                            <option value="" disabled>
                              {masterShifts.length ? "Select shift" : "No shifts"}
                            </option>
                            {editShiftName &&
                            !masterShifts.some((s) => s.name === editShiftName) ? (
                              <option value="__current__">{editShiftName}</option>
                            ) : null}
                            {masterShifts.map((shift) => (
                              <option key={shift.id} value={shift.id}>
                                {shift.name} ({formatTimeTo12Hour(toTimeValue(shift.shift_in))} - {formatTimeTo12Hour(toTimeValue(shift.shift_out))})
                              </option>
                            ))}
                          </select>
                        ) : emp.shift_name ? (
                          <span className={styles.shiftName} title={emp.shift_name}>
                            {emp.shift_name}
                          </span>
                        ) : (
                          <span className={styles.noShift}>Not assigned</span>
                        )}
                      </td>
                      <td>
                        {editingId === emp.id ? (
                          <div className={styles.editTimeInputs}>
                            <input
                              type="time"
                              value={editStartTime}
                              onChange={(e) => setEditStartTime(e.target.value)}
                              className={styles.timeInput}
                            />
                            <span className={styles.timeSeparator}>-</span>
                            <input
                              type="time"
                              value={editEndTime}
                              onChange={(e) => setEditEndTime(e.target.value)}
                              className={styles.timeInput}
                            />
                          </div>
                        ) : (
                          <div className={styles.shiftInfo}>
                            {emp.start_time && emp.end_time ? (
                              <span className={styles.shiftTime}>
                                {formatTimeTo12Hour(emp.start_time)} - {formatTimeTo12Hour(emp.end_time)}
                              </span>
                            ) : (
                              <span className={styles.noShift}>-</span>
                            )}
                          </div>
                        )}
                      </td>
                      <td>
                        {editingId === emp.id ? (
                          <input
                            type="checkbox"
                            checked={editAllowOvertime}
                            onChange={(e) => setEditAllowOvertime(e.target.checked)}
                            style={{ cursor: "pointer", width: "18px", height: "18px" }}
                          />
                        ) : (
                          <span style={{ fontSize: "18px", color: (emp as any).allow_overtime === 1 || (emp as any).allow_overtime === true ? "#48BB78" : "#999" }}>
                            {(emp as any).allow_overtime === 1 || (emp as any).allow_overtime === true ? "✓" : "-"}
                          </span>
                        )}
                      </td>
                      <td className={styles.actionsCell}>
                        {editingId === emp.id ? (
                          <div className={styles.actionButtons}>
                            <button
                              onClick={() => handleUpdateShift()}
                              className={styles.saveButton}
                              title="Save"
                            >
                              ✓
                            </button>
                            <button
                              onClick={handleCancelEdit}
                              className={styles.cancelButton}
                              title="Cancel"
                            >
                              ✕
                            </button>
                          </div>
                        ) : emp.start_time && emp.end_time ? (
                          <div className={styles.actionButtons}>
                            <button
                              onClick={() => handleEditShift(emp)}
                              className={styles.editButton}
                              title="Edit timing"
                            >
                              ✎
                            </button>
                            <button
                              onClick={() => handleDeleteShift(emp)}
                              className={styles.deleteButton}
                              title="Delete shift"
                            >
                              🗑
                            </button>
                          </div>
                        ) : (
                          <select
                            className={styles.rowAssignSelect}
                            value=""
                            disabled={assigningId === emp.id || masterShifts.length === 0}
                            onChange={(e) => {
                              const shiftId = Number(e.target.value);
                              if (shiftId) handleAssignMasterShiftToEmployee(emp.id, shiftId);
                            }}
                            title="Assign a shift"
                          >
                            <option value="">
                              {assigningId === emp.id
                                ? "Assigning..."
                                : masterShifts.length === 0
                                  ? "No shifts"
                                  : "Assign shift"}
                            </option>
                            {masterShifts.map((shift) => (
                              <option key={shift.id} value={shift.id}>
                                {shift.name} ({formatTimeTo12Hour(toTimeValue(shift.shift_in))} - {formatTimeTo12Hour(toTimeValue(shift.shift_out))})
                              </option>
                            ))}
                          </select>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          </div>
      </div>
      </div>
      {popup}
      {listPopup && (
        <div
          className={styles.popupOverlay}
          onClick={() => setListPopup(null)}
        >
          <div className={styles.popupCard} onClick={(e) => e.stopPropagation()}>
            <div className={styles.popupHeader}>
              <div>
                <h2 className={styles.popupTitle}>
                  {listPopup === "inactive" ? "Inactive employees" : "Employees without a shift"}
                </h2>
                <p className={styles.popupSubtitle}>
                  {listPopup === "inactive"
                    ? `${stats.inactive} employee${stats.inactive === 1 ? "" : "s"} with inactive status`
                    : `${stats.unassignedCount} employee${stats.unassignedCount === 1 ? "" : "s"} still need a shift assignment`}
                </p>
              </div>
              <button
                type="button"
                className={styles.popupClose}
                onClick={() => setListPopup(null)}
                aria-label="Close"
              >
                ✕
              </button>
            </div>
            <div className={styles.popupBody}>
              {(listPopup === "inactive" ? stats.inactiveEmployees : stats.unassigned).length === 0 ? (
                <p className={styles.popupEmpty}>
                  {listPopup === "inactive"
                    ? "No inactive employees."
                    : "All employees have a shift assigned."}
                </p>
              ) : (
                <table className={styles.popupTable}>
                  <thead>
                    <tr>
                      <th>ID</th>
                      <th>Name</th>
                      <th>P.Name</th>
                      <th>Department</th>
                      <th>Status</th>
                      <th>Shift</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(listPopup === "inactive" ? stats.inactiveEmployees : stats.unassigned).map((emp) => (
                      <tr key={emp.id}>
                        <td>{emp.id}</td>
                        <td>{`${emp.first_name || ""} ${emp.last_name || ""}`.trim() || "-"}</td>
                        <td>{emp.pseudonym || "-"}</td>
                        <td>{emp.department_name || "-"}</td>
                        <td>
                          <span
                            className={
                              isActiveStatus(emp.status)
                                ? styles.popupStatusActive
                                : styles.popupStatusInactive
                            }
                          >
                            {isActiveStatus(emp.status) ? "Active" : "Inactive"}
                          </span>
                        </td>
                        <td>{hasAssignedShift(emp) ? emp.shift_name || "Assigned" : "Not assigned"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
    </OptionalAdminShell>
  );
}
