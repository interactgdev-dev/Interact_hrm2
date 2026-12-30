"use client";
import React from "react";
import { useRouter, usePathname } from "next/navigation";
import styles from "./layout-dashboard.module.css";
import "./globals.css";
import "./dashboard/nexatech-theme.module.css";
import { FaTachometerAlt, FaUserShield, FaCalendarAlt, FaClock, FaUserPlus, FaIdBadge, FaListAlt, FaClipboardList, FaBuilding, FaCog, FaUser, FaChartBar, FaKey, FaCalendarCheck, FaEdit, FaFileAlt, FaWallet, FaChartLine, FaNotesMedical, FaExchangeAlt, FaTicketAlt, FaFolderOpen, FaDesktop, FaImages, FaLock, FaUnlock, FaSearch, FaInbox } from "react-icons/fa";
import { FiChevronDown, FiChevronRight } from "react-icons/fi";

const SIDEBAR_LOCK_KEY = "hrm-admin-sidebar-locked";
import { EmployeeAvatar } from "./components/EmployeeAvatar";
import { AdminProfileMenu } from "./components/AdminProfileMenu";
import { ShellImageUpload } from "./components/ShellImageUpload";
import { InteractGlobeLogo } from "./employee-dashboard/components/InteractGlobeLogo";
import {
	fetchShellBranding,
	removeCompanyLogo,
	saveCompanyLogo,
} from "./shell-branding-api";
import { toastError } from "@/lib/app-toast";
import { ShellBackToDashboard } from "./employee-dashboard/components/BackToDashboard";
import { NotificationBell } from "./employee-dashboard/components/NotificationBell";
import { InboxToastHost } from "./employee-dashboard/components/InboxToastHost";
import { ADMIN_INBOX_ID } from "@/lib/inbox-store";
import { ADMIN_PATH_TO_EMPLOYEE } from "@/lib/access-control/menu-registry";
import {
	isEmployeeBrowserSession,
	markAdminPortal,
	isAdminBrowserSession,
} from "@/lib/access-control/employee-shell";

/** Sub-menu row ~44–48px; full height so items are not clipped inside scrollable nav */
function sidebarDropdownMaxHeightPx(itemCount: number) {
	return Math.max(100, itemCount * 50 + 16);
}

type SidebarSubLink = { name: string; path: string; icon: React.ReactNode };
type SidebarLink = {
	name: string;
	icon: React.ReactNode;
	path?: string;
	dropdown?: SidebarSubLink[];
};
type SidebarGroup = { group: string; links: SidebarLink[] };

function matchesTabQuery(name: string, rawQuery: string) {
	const q = rawQuery.trim().toLowerCase();
	if (!q) return true;
	const n = String(name || "").toLowerCase();
	if (n === q || n.startsWith(q)) return true;
	return n.split(/[^a-z0-9]+/).filter(Boolean).some((word) => word.startsWith(q));
}

const sidebarLinks = [
	{
		group: "Main",
		links: [
			{ name: "Dashboard", path: "/dashboard", icon: <FaTachometerAlt /> },
			{ name: "Admin", path: "/admin", icon: <FaUserShield /> },
			{ name: "Inbox", path: "/admin/inbox", icon: <FaInbox /> },
		],
	},
	{
		group: "HR",
		links: [
			{
				name: "PTO",
				icon: <FaCalendarAlt />,
				dropdown: [
					{ name: "Manage Leave", path: "/admin/manage-leaves?tab=requests", icon: <FaEdit /> },
					{ name: "Calendar", path: "/admin/calendar", icon: <FaCalendarAlt /> },
				]
			},
			{
				name: "Attendance",
				icon: <FaClipboardList />,
				dropdown: [
					{ name: "Summaries", path: "/summaries", icon: <FaClipboardList /> },
					{ name: "Monthly Attendance", path: "/admin/monthly-attendance", icon: <FaFileAlt /> },
					{ name: "Tungsten IN/OUT", path: "/admin/tungsten-in-out", icon: <FaExchangeAlt /> },
					{ name: "Presence / Idle", path: "/admin/presence-idle", icon: <FaDesktop /> },
					{ name: "Employee Report", path: "/attendance/employee-report", icon: <FaClipboardList /> },
				]
			},
			{ name: "Recruitment", path: "/recruitment", icon: <FaUserPlus /> },
			{ name: "Ticket Inbox", path: "/admin/tickets", icon: <FaTicketAlt /> },
			{ name: "Employee Files", path: "/admin/employee-files", icon: <FaFolderOpen /> },
			{ name: "Employee Documents", path: "/admin/employee-document-checklist", icon: <FaClipboardList /> },
			{ name: "Form Templates", path: "/admin/formats-library", icon: <FaFileAlt /> },
			{ name: "Medical Tracker", path: "/admin/medical-tracker", icon: <FaNotesMedical /> },
			{ name: "Pending Appraisals", path: "/admin/pending-appraisals", icon: <FaClipboardList /> },
			{
				name: "Onboard",
				icon: <FaUserPlus />,
				dropdown: [
					{ name: "Add Employee", path: "/add-employee", icon: <FaUserPlus /> },
					{ name: "Employee List", path: "/admin/employee-list", icon: <FaListAlt /> },
					{ name: "Face Enrollment", path: "/admin/face-enrollment", icon: <FaUser /> },
					{ name: "Employee Credentials", path: "/admin/employee-credentials", icon: <FaKey /> },
				]
			},
			{
				name: "Shifts",
				icon: <FaCalendarCheck />,
				dropdown: [
					{ name: "Shift Scheduler", path: "/admin/shift-scheduler", icon: <FaCalendarCheck /> },
					{ name: "Shift Management", path: "/admin/shift-management", icon: <FaClock /> },
				]
			},
			{
				name: "Payroll",
				icon: <FaWallet />,
				dropdown: [
					{ name: "Monthly Payroll", path: "/admin/monthly-payroll", icon: <FaFileAlt /> },
					{ name: "Commissions & Incentives", path: "/admin/commission-incentives", icon: <FaChartLine /> },
					{ name: "Deductions & Fine", path: "/admin/deduction-fines", icon: <FaFileAlt /> },
					{ name: "Claims", path: "/admin/claims", icon: <FaNotesMedical /> },
					{ name: "Loan & Advance", path: "/admin/financial-requests", icon: <FaClipboardList /> },
				]
			},
			{
				name: "Reports",
				icon: <FaChartBar />,
				dropdown: [
					{ name: "Loan and Advance", path: "/admin/reports/loan-advance", icon: <FaClipboardList /> },
				]
			},
			{ name: "Events", path: "/admin/events", icon: <FaCalendarAlt /> },
			{ name: "Departments", path: "/admin/departments", icon: <FaBuilding /> },
			{ name: "Login Carousel", path: "/admin/login-carousel", icon: <FaImages /> },
			{ name: "System Control", path: "/admin/system-control", icon: <FaCog /> },
		],
	},
	{
		group: "Personal",
		links: [
			{ name: "My Info", path: "/my-info", icon: <FaUser /> },
			{ name: "Performance", path: "/performance", icon: <FaChartBar /> },
		],
	},
];

function filterSidebarGroups(groups: SidebarGroup[], rawQuery: string): SidebarGroup[] {
	const q = rawQuery.trim();
	if (!q) return groups;
	return groups
		.map((group) => ({
			...group,
			links: group.links.flatMap((link): SidebarLink[] => {
				if (link.dropdown) {
					const parentMatch = matchesTabQuery(link.name, q);
					const children = parentMatch
						? link.dropdown
						: link.dropdown.filter((sub) => matchesTabQuery(sub.name, q));
					if (!parentMatch && children.length === 0) return [];
					return [{ ...link, dropdown: children }];
				}
				return matchesTabQuery(link.name, q) ? [link] : [];
			}),
		}))
		.filter((group) => group.links.length > 0);
}

const ADMIN_PREFETCH_PATHS = [
	"/dashboard",
	"/admin/employee-list",
	"/admin/tickets",
	"/admin/monthly-attendance",
	"/admin/monthly-payroll",
	"/admin/manage-leaves",
	"/admin/manage-attendance",
	"/admin/shift-management",
	"/admin/employee-files",
	"/admin/employee-document-checklist",
	"/admin/formats-library",
	"/admin/system-control",
	"/summaries",
	"/add-employee",
];

function runWhenIdle(cb: () => void, timeout = 3500) {
	if (typeof window === "undefined") return () => {};
	const idle =
		"requestIdleCallback" in window
			? (
					window as Window & {
						requestIdleCallback: (
							fn: () => void,
							opts?: { timeout: number },
						) => number;
						cancelIdleCallback?: (id: number) => void;
					}
				)
			: null;
	const id = idle
		? idle.requestIdleCallback(cb, { timeout })
		: window.setTimeout(cb, Math.min(timeout, 1200));
	return () => {
		if (idle) idle.cancelIdleCallback?.(id);
		else window.clearTimeout(id as number);
	};
}

export default function LayoutDashboard({ children }: { children: React.ReactNode }) {
	const [attendanceDropdownOpen, setAttendanceDropdownOpen] = React.useState(false);
	const [onboardDropdownOpen, setOnboardDropdownOpen] = React.useState(false);
	const [ptoDropdownOpen, setPtoDropdownOpen] = React.useState(false);
	const [shiftsDropdownOpen, setShiftsDropdownOpen] = React.useState(false);
	const [payrollDropdownOpen, setPayrollDropdownOpen] = React.useState(false);
	const [reportsDropdownOpen, setReportsDropdownOpen] = React.useState(false);
	const [sidebarOpen, setSidebarOpen] = React.useState(false);
	const [navPeek, setNavPeek] = React.useState(false);
	const [sidebarLocked, setSidebarLocked] = React.useState(false);
	const [isDesktopNav, setIsDesktopNav] = React.useState(true);
	const sidebarDockRef = React.useRef<HTMLDivElement | null>(null);
	const [companyLogo, setCompanyLogo] = React.useState<string | null>(null);
	const [adminAvatar, setAdminAvatar] = React.useState<string | null>(null);
	const navGroups: SidebarGroup[] = sidebarLinks;
	const [tabQuery, setTabQuery] = React.useState("");
	const searchingTabs = Boolean(tabQuery.trim());
	const visibleNavGroups = React.useMemo(
		() => filterSidebarGroups(navGroups, tabQuery),
		[navGroups, tabQuery],
	);
	const [accessRestricted, setAccessRestricted] = React.useState(false);
	const [inboxOwner, setInboxOwner] = React.useState("");
	const router = useRouter();
	const pathname = usePathname();
	const isTimePage = pathname === "/time";
	// Only omit admin chrome when this page is nested under the employee layout route.
	const embedInEmployeeShell = Boolean(pathname?.startsWith("/employee-dashboard"));
	const sidebarVisible = isDesktopNav ? sidebarLocked || navPeek : sidebarOpen;
	const contentPushed = isDesktopNav && (sidebarLocked || navPeek);

	React.useEffect(() => {
		if (typeof window === "undefined") return;
		try {
			setSidebarLocked(window.localStorage.getItem(SIDEBAR_LOCK_KEY) === "1");
		} catch {
			/* ignore */
		}
	}, []);

	React.useEffect(() => {
		if (typeof window === "undefined") return;
		const mq = window.matchMedia("(min-width: 1025px)");
		const sync = () => setIsDesktopNav(mq.matches);
		sync();
		mq.addEventListener("change", sync);
		return () => mq.removeEventListener("change", sync);
	}, []);

	React.useEffect(() => {
		setSidebarOpen(false);
		if (!sidebarLocked) setNavPeek(false);
		// pathname only — do not clear peek on unlock (that snaps closed under the cursor)
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [pathname]);

	const toggleSidebarLock = React.useCallback(() => {
		setSidebarLocked((prev) => {
			const next = !prev;
			try {
				window.localStorage.setItem(SIDEBAR_LOCK_KEY, next ? "1" : "0");
			} catch {
				/* ignore */
			}
			if (next) {
				setNavPeek(true);
			} else {
				// Unlock while pointer is still over the dock: keep peek so slide-out
				// waits for mouseleave (no jerk). Blur so :focus-within does not pin open.
				const overDock = Boolean(sidebarDockRef.current?.matches(":hover"));
				setNavPeek(overDock);
				requestAnimationFrame(() => {
					const active = document.activeElement as HTMLElement | null;
					if (active && sidebarDockRef.current?.contains(active)) {
						active.blur();
					}
				});
			}
			return next;
		});
	}, []);

	// Prefetch common admin routes after first paint — same pattern as employee dashboard.
	React.useEffect(() => {
		if (embedInEmployeeShell) return;
		return runWhenIdle(() => {
			for (const path of ADMIN_PREFETCH_PATHS) {
				try {
					router.prefetch(path);
				} catch {
					/* ignore */
				}
			}
		}, 5000);
	}, [router, embedInEmployeeShell]);

	React.useEffect(() => {
		return runWhenIdle(() => {
			void fetchShellBranding()
				.then((branding) => {
					setCompanyLogo(branding.companyLogo);
					setAdminAvatar(branding.adminAvatar);
				})
				.catch(() => {
					/* keep placeholders */
				});
		}, 2000);
	}, []);

	// Heal leftover employee keys when admin is logged in (restores full sidebar).
	React.useEffect(() => {
		if (typeof window === "undefined") return;
		if (pathname?.startsWith("/employee-dashboard")) return;
		if (isAdminBrowserSession()) {
			markAdminPortal();
			setAccessRestricted(false);
			setInboxOwner(ADMIN_INBOX_ID);
		} else {
			setInboxOwner("");
		}
	}, [pathname]);

	// Employee portal on an admin URL → send them back to employee-dashboard equivalents.
	// Admin portal always keeps the full admin sidebar (never stripped).
	React.useEffect(() => {
		if (typeof window === "undefined") return;
		if (pathname?.startsWith("/employee-dashboard")) return;
		if (!isEmployeeBrowserSession()) {
			setAccessRestricted(false);
			return;
		}

		setAccessRestricted(true);
		const path = pathname || "";
		const mapped = ADMIN_PATH_TO_EMPLOYEE[path];
		if (mapped) {
			window.location.replace(mapped);
			return;
		}
		for (const [adminPath, empPath] of Object.entries(ADMIN_PATH_TO_EMPLOYEE)) {
			if (path === adminPath || path.startsWith(`${adminPath}/`)) {
				window.location.replace(empPath);
				return;
			}
		}
		if (
			path.startsWith("/admin") ||
			path.startsWith("/summaries") ||
			path === "/leave" ||
			path.startsWith("/attendance")
		) {
			window.location.replace("/employee-dashboard");
		}
	}, [pathname]);

	// Close the mobile drawer whenever the route changes (after a nav tap).
	React.useEffect(() => {
		setSidebarOpen(false);
	}, [pathname]);

	// Attendance dropdown should stay open if any of its links is active
	React.useEffect(() => {
		const attendanceLinks =
			navGroups.find((g) => g.group === "HR")?.links.find((l) => l.name === "Attendance")
				?.dropdown || [];
		if (attendanceLinks.some((l) => pathname === l.path)) {
			setAttendanceDropdownOpen(true);
		}
	}, [pathname, navGroups]);

	React.useEffect(() => {
		if (pathname?.startsWith("/admin/reports")) {
			setReportsDropdownOpen(true);
		}
	}, [pathname]);

	if (embedInEmployeeShell) {
		return <>{children}</>;
	}

	return (
		<>
			<div className={styles.topBar}>
				<div className={styles.topBarSidebarSlot}>
					<span
						className={styles.sidebarMenuIcon}
						role="button"
						tabIndex={0}
						aria-label="Toggle menu"
						onClick={() => setSidebarOpen((open) => !open)}
						onKeyDown={(e) => {
							if (e.key === "Enter" || e.key === " ") setSidebarOpen((open) => !open);
						}}
					>
						&#9776;
					</span>
					<div className={styles.topBarBrandGroup}>
						<ShellImageUpload
							variant="logo"
							image={companyLogo}
							title="Upload company logo"
							onImage={(dataUrl, file) => {
								if (accessRestricted) return;
								const prev = companyLogo;
								setCompanyLogo(dataUrl);
								void saveCompanyLogo(file).catch(() => {
									setCompanyLogo(prev);
									toastError("Could not save company logo.");
								});
							}}
							onRemove={() => {
								if (accessRestricted) return;
								const prev = companyLogo;
								setCompanyLogo(null);
								void removeCompanyLogo().catch(() => {
									setCompanyLogo(prev);
									toastError("Could not remove company logo.");
								});
							}}
						/>
					</div>
				</div>
				<div className={styles.topBarMain}>
				<div className={styles.topBarRight}>
					<NotificationBell employeeId={inboxOwner} />
					<div className={styles.topBarProfile}>
						<EmployeeAvatar
							name="Admin"
							initials="A"
							photo={adminAvatar}
							size="md"
						/>
						<span className={styles.topBarProfileName}>Admin</span>
						<AdminProfileMenu onAvatarUpdated={(dataUrl) => setAdminAvatar(dataUrl)} />
					</div>
				</div>
				</div>
			</div>
			<div className={styles.layout}>
				{sidebarOpen && (
					<div
						className={styles.sidebarOverlay}
						onClick={() => setSidebarOpen(false)}
						aria-hidden
					/>
				)}
				{/* Desktop: left-edge hover dock — slide in/out + content width reflow */}
				<div
					ref={sidebarDockRef}
					className={`${styles.sidebarDock}${sidebarVisible ? ` ${styles.sidebarDockOpen}` : ""}${sidebarLocked && isDesktopNav ? ` ${styles.sidebarDockLocked}` : ""}`}
					onMouseEnter={() => {
						if (isDesktopNav && !sidebarLocked) setNavPeek(true);
					}}
					onMouseLeave={() => {
						if (isDesktopNav && !sidebarLocked) setNavPeek(false);
					}}
				>
					<div className={styles.sidebarRail} aria-hidden title={sidebarLocked ? "Sidebar locked open" : "Hover to open menu"} />
					<aside
						className={`${styles.sidebar}${sidebarVisible ? ` ${styles.sidebarSlideIn}` : ""}${sidebarOpen && !isDesktopNav ? ` ${styles.sidebarOpen}` : ""}`}
					>
					<div className={styles.sidebarHeader}>
						<button
							type="button"
							className={`${styles.sidebarLockBtn}${sidebarLocked ? ` ${styles.sidebarLockBtnOn}` : ""}`}
							onClick={toggleSidebarLock}
							title={sidebarLocked ? "Unlock sidebar (slide in/out)" : "Lock sidebar open"}
							aria-pressed={sidebarLocked}
							aria-label={sidebarLocked ? "Unlock sidebar" : "Lock sidebar open"}
						>
							{sidebarLocked ? <FaLock aria-hidden /> : <FaUnlock aria-hidden />}
						</button>
						<InteractGlobeLogo className={styles.sidebarGlobe} />
						<div className={styles.sidebarBrandText}>
							<span className={styles.sidebarBrandName}>INTERACT</span>
							<span className={styles.sidebarBrandSub}>GLOBAL</span>
						</div>
					</div>
					<label className={styles.sidebarSearch}>
						<FaSearch className={styles.sidebarSearchIcon} aria-hidden />
						<input
							type="search"
							className={styles.sidebarSearchInput}
							placeholder="Search"
							value={tabQuery}
							onChange={(e) => setTabQuery(e.target.value)}
							aria-label="Search"
						/>
					</label>
					<nav className={styles.nav}>
						{visibleNavGroups.map((group, idx) => (
							<div key={group.group}>
								{group.group !== "Main" && (
									<div className={styles.navGroupLabel}>
										{group.group}
									</div>
								)}
								{group.links.map((link) => {
									// Payroll dropdown logic
									if (link.name === "Payroll" && link.dropdown) {
										const payrollOpen = searchingTabs || payrollDropdownOpen;
										const isPayrollSelected = payrollOpen || link.dropdown.some(subLink => pathname === subLink.path);
										return (
											<React.Fragment key={link.name}>
												<div key={link.name} style={{ position: "relative", zIndex: 2 }}>
													<div
														className={`${styles.navItem} ${(payrollOpen || link.dropdown.some(subLink => pathname === subLink.path)) ? styles.navItemOpen : ""}`}
														onClick={() => setPayrollDropdownOpen(open => !open)}
													>
														<span className={styles.navIcon}>{link.icon}</span>
														<span>{link.name}</span>
														<span className={styles.navChevron}>
															{payrollOpen ? <FiChevronDown /> : <FiChevronRight />}
														</span>
													</div>
												</div>
												<div
													style={{
														overflow: "hidden",
														maxHeight: payrollOpen ? sidebarDropdownMaxHeightPx(link.dropdown.length) : 0,
														opacity: payrollOpen ? 1 : 0,
														marginBottom: payrollOpen ? 2 : 0,
														transition: "max-height 0.38s cubic-bezier(0.4,0,0.2,1), opacity 0.25s, margin 0.3s",
													}}
												>
													<div
														className={`${styles.navDropdownPanel} ${payrollOpen ? styles.navDropdownPanelOpen : ""}`}
														style={{
															padding: payrollOpen ? "4px 0" : "0 0",
														}}
													>
														{link.dropdown.map((subLink) => {
															const isActive = pathname === subLink.path;
															return (
																<div
																	key={subLink.name}
																	onClick={() => {
																		router.push(subLink.path);
																		if (link.name === "Attendance") setAttendanceDropdownOpen(false);
																		if (link.name === "Payroll") setPayrollDropdownOpen(false);
																	}}
																	className={
																		isActive
																			? `${styles.navItem} ${styles.navSubItem} ${styles.navItemActive}`
																			: `${styles.navItem} ${styles.navSubItem}`
																	}
																>
																	<span className={styles.navIcon} style={{ fontSize: "1.02rem", minWidth: 22 }}>{subLink.icon}</span>
																	<span>{subLink.name}</span>
																</div>
															);
														})}
													</div>
												</div>
											</React.Fragment>
										);
									}
									// Reports dropdown logic
									if (link.name === "Reports" && link.dropdown) {
										const reportsOpen = searchingTabs || reportsDropdownOpen;
										return (
											<React.Fragment key={link.name}>
												<div key={link.name} style={{ position: "relative", zIndex: 2 }}>
													<div
														className={`${styles.navItem} ${(reportsOpen || link.dropdown.some(subLink => pathname === subLink.path)) ? styles.navItemOpen : ""}`}
														onClick={() => setReportsDropdownOpen(open => !open)}
													>
														<span className={styles.navIcon}>{link.icon}</span>
														<span>{link.name}</span>
														<span className={styles.navChevron}>
															{reportsOpen ? <FiChevronDown /> : <FiChevronRight />}
														</span>
													</div>
												</div>
												<div
													style={{
														overflow: "hidden",
														maxHeight: reportsOpen ? sidebarDropdownMaxHeightPx(link.dropdown.length) : 0,
														opacity: reportsOpen ? 1 : 0,
														marginBottom: reportsOpen ? 2 : 0,
														transition: "max-height 0.38s cubic-bezier(0.4,0,0.2,1), opacity 0.25s, margin 0.3s",
													}}
												>
													<div
														className={`${styles.navDropdownPanel} ${reportsOpen ? styles.navDropdownPanelOpen : ""}`}
														style={{
															padding: reportsOpen ? "4px 0" : "0 0",
														}}
													>
														{link.dropdown.map((subLink) => {
															const isActive = pathname === subLink.path;
															return (
																<div
																	key={subLink.name}
																	onClick={() => { router.push(subLink.path); }}
																	className={
																		isActive
																			? `${styles.navItem} ${styles.navSubItem} ${styles.navItemActive}`
																			: `${styles.navItem} ${styles.navSubItem}`
																	}
																>
																	<span className={styles.navIcon} style={{ fontSize: "1.02rem", minWidth: 22 }}>{subLink.icon}</span>
																	<span>{subLink.name}</span>
																</div>
															);
														})}
													</div>
												</div>
											</React.Fragment>
										);
									}
									// PTO dropdown logic
									if (link.name === "PTO" && link.dropdown) {
										const ptoOpen = searchingTabs || ptoDropdownOpen;
										const isPtoSelected = ptoOpen || link.dropdown.some(subLink => pathname === subLink.path);
										return (
											<React.Fragment key={link.name}>
												<div key={link.name} style={{ position: "relative", zIndex: 2 }}>
													<div
														className={`${styles.navItem} ${(ptoOpen || link.dropdown.some(subLink => pathname === subLink.path)) ? styles.navItemOpen : ""}`}
														onClick={() => setPtoDropdownOpen(open => !open)}
													>
														<span className={styles.navIcon}>{link.icon}</span>
														<span>{link.name}</span>
														<span className={styles.navChevron}>
															{ptoOpen ? <FiChevronDown /> : <FiChevronRight />}
														</span>
													</div>
												</div>
												<div
													style={{
														overflow: "hidden",
														maxHeight: ptoOpen ? sidebarDropdownMaxHeightPx(link.dropdown.length) : 0,
														opacity: ptoOpen ? 1 : 0,
														marginBottom: ptoOpen ? 2 : 0,
														transition: "max-height 0.38s cubic-bezier(0.4,0,0.2,1), opacity 0.25s, margin 0.3s",
													}}
												>
													<div
														className={`${styles.navDropdownPanel} ${ptoOpen ? styles.navDropdownPanelOpen : ""}`}
														style={{
															padding: ptoOpen ? "4px 0" : "0 0",
														}}
													>
														{link.dropdown.map((subLink) => {
															const isActive = pathname === subLink.path;
															return (
																<div
																	key={subLink.name}
																	onClick={() => { router.push(subLink.path); }}
																	className={
																		isActive
																			? `${styles.navItem} ${styles.navSubItem} ${styles.navItemActive}`
																			: `${styles.navItem} ${styles.navSubItem}`
																	}
																>
																	<span className={styles.navIcon} style={{ fontSize: "1.02rem", minWidth: 22 }}>{subLink.icon}</span>
																	<span>{subLink.name}</span>
																</div>
															);
														})}
													</div>
												</div>
											</React.Fragment>
										);
									}
									// Shifts dropdown logic
									if (link.name === "Shifts" && link.dropdown) {
										const shiftsOpen = searchingTabs || shiftsDropdownOpen;
										const isShiftsSelected = shiftsOpen || link.dropdown.some(subLink => pathname === subLink.path);
										return (
											<React.Fragment key={link.name}>
												<div key={link.name} style={{ position: "relative", zIndex: 2 }}>
													<div
														className={`${styles.navItem} ${(shiftsOpen || link.dropdown.some(subLink => pathname === subLink.path)) ? styles.navItemOpen : ""}`}
														onClick={() => setShiftsDropdownOpen(open => !open)}
													>
														<span className={styles.navIcon}>{link.icon}</span>
														<span>{link.name}</span>
														<span className={styles.navChevron}>
															{shiftsOpen ? <FiChevronDown /> : <FiChevronRight />}
														</span>
													</div>
												</div>
												<div
													style={{
														overflow: "hidden",
														maxHeight: shiftsOpen ? sidebarDropdownMaxHeightPx(link.dropdown.length) : 0,
														opacity: shiftsOpen ? 1 : 0,
														marginBottom: shiftsOpen ? 2 : 0,
														transition: "max-height 0.38s cubic-bezier(0.4,0,0.2,1), opacity 0.25s, margin 0.3s",
													}}
												>
													<div
														className={`${styles.navDropdownPanel} ${shiftsOpen ? styles.navDropdownPanelOpen : ""}`}
														style={{
															padding: shiftsOpen ? "4px 0" : "0 0",
														}}
													>
														{link.dropdown.map((subLink) => {
															const isActive = pathname === subLink.path;
															return (
																<div
																	key={subLink.name}
																	onClick={() => { router.push(subLink.path); }}
																	className={
																		isActive
																			? `${styles.navItem} ${styles.navSubItem} ${styles.navItemActive}`
																			: `${styles.navItem} ${styles.navSubItem}`
																	}
																>
																	<span className={styles.navIcon} style={{ fontSize: "1.02rem", minWidth: 22 }}>{subLink.icon}</span>
																	<span>{subLink.name}</span>
																</div>
															);
														})}
													</div>
												</div>
											</React.Fragment>
										);
									}
									// Attendance dropdown logic
									if (link.name === "Attendance" && link.dropdown) {
										// Attendance is selected if dropdown is open or any sublink is active
										const attendanceOpen = searchingTabs || attendanceDropdownOpen;
										const isAttendanceSelected = attendanceOpen || link.dropdown.some(subLink => pathname === subLink.path);
										return (
											<React.Fragment key={link.name}>
												<div key={link.name} style={{ position: "relative", zIndex: 2 }}>
													<div
														className={`${styles.navItem} ${(attendanceOpen || link.dropdown.some(subLink => pathname === subLink.path)) ? styles.navItemOpen : ""}`}
														onClick={() => setAttendanceDropdownOpen(open => !open)}
													>
														<span className={styles.navIcon}>{link.icon}</span>
														<span>{link.name}</span>
														<span className={styles.navChevron}>
															{attendanceOpen ? <FiChevronDown /> : <FiChevronRight />}
														</span>
													</div>
												</div>
												<div
													style={{
														overflow: "hidden",
														maxHeight: attendanceOpen ? sidebarDropdownMaxHeightPx(link.dropdown.length) : 0,
														opacity: attendanceOpen ? 1 : 0,
														marginBottom: attendanceOpen ? 2 : 0,
														transition: "max-height 0.38s cubic-bezier(0.4,0,0.2,1), opacity 0.25s, margin 0.3s",
													}}
												>
													<div
														className={`${styles.navDropdownPanel} ${attendanceOpen ? styles.navDropdownPanelOpen : ""}`}
														style={{
															padding: attendanceOpen ? "4px 0" : "0 0",
														}}
													>
														{link.dropdown.map((subLink) => {
															const isActive = pathname === subLink.path;
															return (
																<div
																	key={subLink.name}
																	onClick={() => { router.push(subLink.path); }}
																	className={
																		isActive
																			? `${styles.navItem} ${styles.navSubItem} ${styles.navItemActive}`
																			: `${styles.navItem} ${styles.navSubItem}`
																	}
																>
																	<span className={styles.navIcon} style={{ fontSize: "1.02rem", minWidth: 22 }}>{subLink.icon}</span>
																	<span>{subLink.name}</span>
																</div>
															);
														})}
													</div>
												</div>
											</React.Fragment>
										);
									}
									// Onboard dropdown logic
									if (link.name === "Onboard" && link.dropdown) {
										const onboardOpen = searchingTabs || onboardDropdownOpen;
										const isOnboardSelected = onboardOpen || link.dropdown.some(subLink => pathname === subLink.path);
										return (
											<React.Fragment key={link.name}>
												<div key={link.name} style={{ position: "relative", zIndex: 2 }}>
													<div
														className={`${styles.navItem} ${(onboardOpen || link.dropdown.some(subLink => pathname === subLink.path)) ? styles.navItemOpen : ""}`}
														onClick={() => setOnboardDropdownOpen(open => !open)}
													>
														<span className={styles.navIcon}>{link.icon}</span>
														<span>{link.name}</span>
														<span className={styles.navChevron}>
															{onboardOpen ? <FiChevronDown /> : <FiChevronRight />}
														</span>
													</div>
												</div>
												<div
													style={{
														overflow: "hidden",
														maxHeight: onboardOpen ? sidebarDropdownMaxHeightPx(link.dropdown.length) : 0,
														opacity: onboardOpen ? 1 : 0,
														marginBottom: onboardOpen ? 2 : 0,
														transition: "max-height 0.38s cubic-bezier(0.4,0,0.2,1), opacity 0.25s, margin 0.3s",
													}}
												>
													<div
														className={`${styles.navDropdownPanel} ${onboardOpen ? styles.navDropdownPanelOpen : ""}`}
														style={{
															padding: onboardOpen ? "4px 0" : "0 0",
														}}
													>
														{link.dropdown.map((subLink) => {
															const isActive = pathname === subLink.path;
															return (
																<div
																	key={subLink.name}
																	onClick={() => { router.push(subLink.path); }}
																	className={
																		isActive
																			? `${styles.navItem} ${styles.navSubItem} ${styles.navItemActive}`
																			: `${styles.navItem} ${styles.navSubItem}`
																	}
																>
																	<span className={styles.navIcon} style={{ fontSize: "1.02rem", minWidth: 22 }}>{subLink.icon}</span>
																	<span>{subLink.name}</span>
																</div>
															);
														})}
													</div>
												</div>
											</React.Fragment>
										);
									}
									// Normal links
									const isActive = pathname === link.path;
									return (
										<div
											key={link.name}
											onClick={() => { if (link.path) router.push(link.path); }}
											className={isActive ? `${styles.navItem} ${styles.navItemActive}` : styles.navItem}
										>
											<span className={styles.navIcon}>{link.icon}</span>
											<span>{link.name}</span>
										</div>
									);
								})}
							</div>
						))}
						{searchingTabs && visibleNavGroups.length === 0 ? (
							<p className={styles.sidebarSearchEmpty}>No tabs match “{tabQuery.trim()}”</p>
						) : null}
					</nav>
				</aside>
				</div>
				<div
					className={`${styles.contentArea}${isTimePage ? ` ${styles.contentAreaTimePage}` : ""}${contentPushed ? ` ${styles.contentPushed}` : ""}`}
				>
					{pathname && pathname !== "/dashboard" ? <ShellBackToDashboard href="/dashboard" /> : null}
					<main
						className={`${styles.main} ${isTimePage ? styles.mainTimePage : ""}`}
					>
						{children}
					</main>
				</div>
			</div>
			<InboxToastHost employeeId={inboxOwner} />
		</>
	);
}
