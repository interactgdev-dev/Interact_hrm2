import { NextRequest, NextResponse } from "next/server";
import { enforceBiometricOrRespond } from "@/lib/require-biometric";
import { getDbDriver, pool } from "@/lib/db";
import { getDateStringInTimeZone, SERVER_TIMEZONE } from "@/lib/timezone";
import {
  serverEventDateKey,
  serverEventDbUtc,
  serverEventInstant,
  serverEventIso,
} from "@/lib/server-event-time";
import { getActiveShiftAssignment } from "@/lib/get-active-shift";
import { ensureLegacyEmployeeRow } from "@/lib/ensure-legacy-employee-row";
import { resolveEmployeeDbId } from "@/lib/resolve-employee-id";
import type { SessionBreakConfig } from "@/lib/session-break-config";
import { logServerEmployeeActivity } from "@/lib/admin-activity-log";
import { sqlAnyOpenBreakLabel } from "@/lib/employee-break-guard";
import {
  mongoDeleteSessionBreak,
  mongoEndSessionBreak,
  mongoListSessionBreaks,
  mongoStartSessionBreak,
  mongoUpdateSessionBreak,
} from "@/lib/mongo-breaks";

const ATTENDANCE_TABLE = "employee_attendance";

async function ensureAttendanceTable(conn: any) {
  const createSql = `
    CREATE TABLE IF NOT EXISTS ${ATTENDANCE_TABLE} (
      id INT AUTO_INCREMENT PRIMARY KEY,
      employee_id VARCHAR(50) NOT NULL,
      employee_name VARCHAR(150) NULL,
      date DATE NOT NULL,
      clock_in DATETIME NULL,
      clock_out DATETIME NULL,
      total_hours DECIMAL(5,2) NULL,
      INDEX (employee_id),
      INDEX (date)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `;
  await conn.execute(createSql);
}

export function createSessionBreakRouteHandlers(config: SessionBreakConfig) {
  const table = config.kind === "refreshment" ? "refreshment_breaks" : "meeting_breaks";
  const startCol = config.startField;
  const endCol = config.endField;
  const durationCol = config.durationField;

  async function GET(req: NextRequest) {
    let conn;
    try {
      const { searchParams } = new URL(req.url);
      const employeeId = searchParams.get("employeeId");
      const date = searchParams.get("date");
      const fromDate = searchParams.get("fromDate");
      const toDate = searchParams.get("toDate");
      const openOnly = searchParams.get("openOnly") === "1";

      // Mongo: complex JOIN+subquery GET fails via SQL adapter — use native helpers.
      if (getDbDriver() === "mongo") {
        const rows = await mongoListSessionBreaks(config, {
          employeeId,
          date,
          fromDate,
          toDate,
          openOnly,
        });
        return NextResponse.json({ success: true, [config.responseKey]: rows });
      }

      conn = await pool.getConnection();
      if (!conn) throw new Error("Failed to get database connection from pool");
      await ensureAttendanceTable(conn);

      let query = `SELECT pb.*, e.pseudonym, d.name AS department_name,
      ec.email_work, ec.email_other,
      sa.shift_name, sa.start_time, sa.end_time, sa.assigned_date,
      ea_sess.id AS attendance_session_id,
      ea_sess.clock_in AS session_clock_in
      FROM ${table} pb
      LEFT JOIN hrm_employees e ON pb.employee_id = e.id
      LEFT JOIN employee_contacts ec ON e.id = ec.employee_id
      LEFT JOIN employee_jobs j ON e.id = j.employee_id
      LEFT JOIN departments d ON j.department_id = d.id
      LEFT JOIN shift_assignments sa ON pb.shift_assignment_id = sa.id
      LEFT JOIN ${ATTENDANCE_TABLE} ea_sess ON ea_sess.id = (
        SELECT ea.id
        FROM ${ATTENDANCE_TABLE} ea
        WHERE ea.employee_id = pb.employee_id
          AND ea.clock_in IS NOT NULL
          AND pb.${startCol} >= ea.clock_in
          AND (ea.clock_out IS NULL OR pb.${startCol} <= ea.clock_out)
        ORDER BY ea.clock_in DESC, ea.id DESC
        LIMIT 1
      )
      WHERE 1=1`;
      const params: (string | number)[] = [];
      if (employeeId) {
        query += " AND pb.employee_id = ?";
        params.push(Number(employeeId));
      }
      if (openOnly) {
        query += ` AND pb.${endCol} IS NULL`;
      } else if (date) {
        query += ` AND pb.${startCol} >= ? AND pb.${startCol} < DATE_ADD(?, INTERVAL 1 DAY)`;
        params.push(date, date);
      } else if (fromDate && toDate) {
        query += ` AND pb.${startCol} >= ? AND pb.${startCol} < DATE_ADD(?, INTERVAL 1 DAY)`;
        params.push(fromDate, toDate);
      } else if (fromDate) {
        query += ` AND pb.${startCol} >= ?`;
        params.push(fromDate);
      } else if (toDate) {
        query += ` AND pb.${startCol} < DATE_ADD(?, INTERVAL 1 DAY)`;
        params.push(toDate);
      }
      query += ` ORDER BY pb.${startCol} DESC`;
      const [rows] = await conn.execute(query, params);
      const formattedRows = (rows as any[]).map((row) => ({
        ...row,
        employee_name: row.employee_name || "",
        pseudonym: row.pseudonym || "",
        email: row.email_work || row.email_other || "",
        attendance_session_id: row.attendance_session_id ? Number(row.attendance_session_id) : null,
        session_clock_in: row.session_clock_in ? new Date(row.session_clock_in + "Z").toISOString() : null,
        [startCol]: row[startCol] ? new Date(row[startCol] + "Z").toISOString() : null,
        [endCol]: row[endCol] ? new Date(row[endCol] + "Z").toISOString() : null,
        [durationCol]: row[durationCol] ? Number(row[durationCol]) : null,
      }));
      return NextResponse.json({ success: true, [config.responseKey]: formattedRows });
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      console.error(`GET ${table} error:`, error);
      return NextResponse.json({ success: false, error: errMsg }, { status: 500 });
    } finally {
      if (conn) conn.release();
    }
  }

  async function POST(req: NextRequest) {
    let conn;
    let lockName: string | null = null;
    try {
      const data = await req.json();
      const {
        employee_id,
        employee_name,
        date,
        biometric_token,
        trust_client_time,
        [startCol]: breakStart,
        [endCol]: breakEnd,
      } = data || {};
      if (!employee_id) {
        return NextResponse.json({ success: false, error: "Missing required fields" }, { status: 400 });
      }

      const useClientTime = trust_client_time === true;
      const eventAt = useClientTime
        ? new Date(
            typeof (breakStart ?? breakEnd) === "string" || typeof (breakStart ?? breakEnd) === "number"
              ? (breakStart ?? breakEnd)
              : date ?? Date.now(),
          )
        : serverEventInstant();
      if (Number.isNaN(eventAt.getTime())) {
        return NextResponse.json({ success: false, error: "Invalid timestamp" }, { status: 400 });
      }
      const eventIso = useClientTime ? eventAt.toISOString() : serverEventIso(eventAt);
      const eventDb = useClientTime
        ? eventIso.slice(0, 19).replace("T", " ")
        : serverEventDbUtc(eventAt);
      const formattedDate = useClientTime
        ? date
          ? String(date).slice(0, 10)
          : getDateStringInTimeZone(eventAt, SERVER_TIMEZONE)
        : serverEventDateKey(eventAt);
      if (!formattedDate) {
        return NextResponse.json({ success: false, error: "Missing required fields" }, { status: 400 });
      }

      // Admin Manage Breaks may send start+end together (trust_client_time).
      const adminEndIso =
        useClientTime &&
        breakStart &&
        (typeof breakEnd === "string" || typeof breakEnd === "number")
          ? new Date(breakEnd).toISOString()
          : null;
      const adminEndDb = adminEndIso ? adminEndIso.slice(0, 19).replace("T", " ") : null;
      const adminDuration =
        adminEndIso != null
          ? Math.floor((new Date(adminEndIso).getTime() - eventAt.getTime()) / 1000)
          : null;

      if (getDbDriver() === "mongo") {
        const resolved = await resolveEmployeeDbId(String(employee_id));
        const canonicalEmployeeId = resolved || String(employee_id);

        if (breakStart) {
          const bioBlock = await enforceBiometricOrRespond(
            biometric_token,
            String(employee_id),
            config.startAction,
            employee_name
          );
          if (bioBlock) return bioBlock;

          const result = await mongoStartSessionBreak(config, {
            employeeId: canonicalEmployeeId,
            employeeName: employee_name,
            date: formattedDate,
            breakStart: eventIso,
            breakEnd: adminEndIso,
          });
          if (!result.ok) {
            return NextResponse.json({ success: false, error: result.error }, { status: 400 });
          }
          void logServerEmployeeActivity(req, {
            type: config.startAction,
            employeeId: canonicalEmployeeId,
            employeeName: employee_name,
            detail: `Started ${config.label}`,
            page: "/employee-dashboard",
            method: "POST",
            url: config.apiPath,
          });
          return NextResponse.json({
            success: true,
            date: formattedDate,
            [startCol]: eventIso,
            ...(adminEndIso ? { [endCol]: adminEndIso } : {}),
            timezone: SERVER_TIMEZONE,
          });
        }

        if (breakEnd) {
          const bioBlock = await enforceBiometricOrRespond(
            biometric_token,
            String(employee_id),
            config.endAction,
            employee_name
          );
          if (bioBlock) return bioBlock;

          const result = await mongoEndSessionBreak(config, {
            employeeId: canonicalEmployeeId,
            breakEnd: eventIso,
          });
          if (!result.ok) {
            return NextResponse.json({ success: false, error: result.error }, { status: 400 });
          }
          void logServerEmployeeActivity(req, {
            type: config.endAction,
            employeeId: canonicalEmployeeId,
            employeeName: employee_name,
            detail: `Ended ${config.label}`,
            page: "/employee-dashboard",
            method: "POST",
            url: config.apiPath,
          });
          return NextResponse.json({
            success: true,
            date: formattedDate,
            [endCol]: eventIso,
            timezone: SERVER_TIMEZONE,
          });
        }

        return NextResponse.json({ success: false, error: "Invalid action." }, { status: 400 });
      }

      conn = await pool.getConnection();
      const canonicalEmployeeId = await ensureLegacyEmployeeRow(conn, String(employee_id), employee_name);

      if (breakStart) {
        const bioBlock = await enforceBiometricOrRespond(
          biometric_token,
          String(employee_id),
          config.startAction,
          employee_name
        );
        if (bioBlock) return bioBlock;

        lockName = `${config.lockPrefix}${canonicalEmployeeId}`;
        const [lockRows] = await conn.execute("SELECT GET_LOCK(?, 5) AS got_lock", [lockName]);
        const gotLock = Number((lockRows as any[])[0]?.got_lock || 0);
        if (gotLock !== 1) {
          return NextResponse.json(
            { success: false, error: `Could not acquire ${config.shortLabel.toLowerCase()} lock. Please try again.` },
            { status: 409 }
          );
        }

        const shiftAssignmentId = await getActiveShiftAssignment(employee_id, eventIso);
        if (!adminEndDb) {
          const openLabel = await sqlAnyOpenBreakLabel(conn, canonicalEmployeeId);
          if (openLabel) {
            return NextResponse.json(
              { success: false, error: `End your ${openLabel} first. Only one break can run at a time.` },
              { status: 400 }
            );
          }
        } else {
          const [ongoingRows] = await conn.execute(
            `SELECT id FROM ${table} WHERE employee_id = ? AND ${endCol} IS NULL ORDER BY ${startCol} DESC LIMIT 1`,
            [canonicalEmployeeId]
          );
          if ((ongoingRows as any[]).length > 0) {
            return NextResponse.json(
              { success: false, error: `An ongoing ${config.shortLabel.toLowerCase()} already exists for this employee.` },
              { status: 400 }
            );
          }
        }
        await conn.execute(
          `INSERT INTO ${table} (employee_id, employee_name, shift_assignment_id, date, ${startCol}, ${endCol}, ${durationCol}) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            canonicalEmployeeId,
            employee_name || "",
            shiftAssignmentId,
            formattedDate,
            eventDb,
            adminEndDb,
            adminDuration,
          ]
        );
      } else if (breakEnd) {
        const bioBlock = await enforceBiometricOrRespond(
          biometric_token,
          String(employee_id),
          config.endAction,
          employee_name
        );
        if (bioBlock) return bioBlock;

        const [openRows] = await conn.execute(
          `SELECT id, ${startCol} FROM ${table} WHERE employee_id = ? AND ${endCol} IS NULL ORDER BY ${startCol} DESC`,
          [canonicalEmployeeId]
        );
        const openSessionRows = openRows as Array<Record<string, string | number>>;
        if (!openSessionRows.length) {
          return NextResponse.json(
            { success: false, error: `No ongoing ${config.shortLabel.toLowerCase()} found for this employee.` },
            { status: 400 }
          );
        }
        const endTime = eventAt.getTime();
        for (const openRow of openSessionRows) {
          const startTime = new Date(String(openRow[startCol]) + "Z").getTime();
          const durationInSeconds = (endTime - startTime) / 1000;
          await conn.execute(
            `UPDATE ${table} SET ${endCol} = ?, ${durationCol} = ? WHERE id = ?`,
            [eventDb, durationInSeconds, openRow.id]
          );
        }
      } else {
        return NextResponse.json({ success: false, error: "Invalid action." }, { status: 400 });
      }
      void logServerEmployeeActivity(req, {
        type: breakStart ? config.startAction : config.endAction,
        employeeId: canonicalEmployeeId,
        employeeName: employee_name,
        detail: breakStart
          ? `Started ${config.label}`
          : `Ended ${config.label}`,
        page: "/employee-dashboard",
        method: "POST",
        url: config.apiPath,
      });
      return NextResponse.json({
        success: true,
        date: formattedDate,
        ...(breakStart
          ? {
              [startCol]: eventIso,
              ...(adminEndIso ? { [endCol]: adminEndIso } : {}),
            }
          : { [endCol]: eventIso }),
        timezone: SERVER_TIMEZONE,
      });
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      console.error(`POST ${table} error:`, error);
      return NextResponse.json({ success: false, error: errMsg }, { status: 500 });
    } finally {
      if (conn && lockName) {
        try {
          await conn.execute("SELECT RELEASE_LOCK(?)", [lockName]);
        } catch (_) {
          // ignore
        }
      }
      if (conn) conn.release();
    }
  }

  async function PUT(req: NextRequest) {
    let conn;
    try {
      const data = await req.json();
      const { id, employee_id, employee_name, date, [startCol]: breakStart, [endCol]: breakEnd } = data || {};
      if (!id || !employee_id) {
        return NextResponse.json({ success: false, error: "Missing required fields: id or employee_id" }, { status: 400 });
      }
      const formattedDate = date
        ? /^\d{4}-\d{2}-\d{2}$/.test(String(date))
          ? String(date)
          : getDateStringInTimeZone(date, SERVER_TIMEZONE)
        : null;
      const formattedStart = breakStart ? new Date(breakStart).toISOString().slice(0, 19).replace("T", " ") : null;
      const formattedEnd = breakEnd ? new Date(breakEnd).toISOString().slice(0, 19).replace("T", " ") : null;
      let duration = null;
      if (formattedStart && formattedEnd) {
        duration = Math.floor((new Date(breakEnd).getTime() - new Date(breakStart).getTime()) / 1000);
      }

      if (getDbDriver() === "mongo") {
        await mongoUpdateSessionBreak(config, {
          id,
          employeeName: employee_name,
          date: formattedDate,
          breakStart: formattedStart,
          breakEnd: formattedEnd,
          duration,
        });
        return NextResponse.json({ success: true, message: `${config.label} updated successfully` });
      }

      conn = await pool.getConnection();
      await conn.execute(
        `UPDATE ${table}
         SET employee_name = ?, date = ?, ${startCol} = ?, ${endCol} = ?, ${durationCol} = ?
         WHERE id = ?`,
        [employee_name || "", formattedDate, formattedStart, formattedEnd, duration, id]
      );
      return NextResponse.json({ success: true, message: `${config.label} updated successfully` });
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      console.error(`PUT ${table} error:`, error);
      return NextResponse.json({ success: false, error: errMsg }, { status: 500 });
    } finally {
      if (conn) conn.release();
    }
  }

  async function DELETE(req: NextRequest) {
    let conn;
    try {
      const data = await req.json();
      const { id } = data || {};
      if (!id) {
        return NextResponse.json({ success: false, error: "Missing required field: id" }, { status: 400 });
      }
      if (getDbDriver() === "mongo") {
        await mongoDeleteSessionBreak(config.kind, id);
        return NextResponse.json({ success: true, message: `${config.label} deleted successfully` });
      }
      conn = await pool.getConnection();
      await conn.execute(`DELETE FROM ${table} WHERE id = ?`, [id]);
      return NextResponse.json({ success: true, message: `${config.label} deleted successfully` });
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      console.error(`DELETE ${table} error:`, error);
      return NextResponse.json({ success: false, error: errMsg }, { status: 500 });
    } finally {
      if (conn) conn.release();
    }
  }

  return { GET, POST, PUT, DELETE };
}
