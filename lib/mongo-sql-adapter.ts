/**
 * Minimal SQL → MongoDB adapter so existing pool.execute/query call sites
 * can run against Mongo collections (1 table = 1 collection, row shape preserved).
 *
 * Supports common HRM patterns: SELECT/INSERT/UPDATE/DELETE, simple WHERE,
 * LEFT JOIN (in-memory), ORDER BY / LIMIT / OFFSET, COUNT(*).
 * DDL (CREATE/ALTER/SHOW) is mostly no-op on Mongo.
 */
import type { Db, Document, Filter } from "mongodb";
import { getDateStringInTimeZone, SERVER_TIMEZONE } from "./timezone";

type SqlParams = any[] | undefined;

function stripComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\n]*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function unquoteIdent(name: string): string {
  return name.replace(/^[`"\[]|[`"\]]$/g, "").trim();
}

function splitTopLevel(list: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (let i = 0; i < list.length; i++) {
    const ch = list[i];
    if (ch === "(") depth++;
    if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch === sep && depth === 0) {
      out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Index of top-level keyword (depth 0), or -1. */
function indexOfTopLevelKeyword(sql: string, keyword: string): number {
  const re = new RegExp(`\\b${keyword}\\b`, "ig");
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql))) {
    let depth = 0;
    for (let i = 0; i < m.index; i++) {
      if (sql[i] === "(") depth++;
      else if (sql[i] === ")") depth = Math.max(0, depth - 1);
    }
    if (depth === 0) return m.index;
  }
  return -1;
}

function toDateKey(v: any): string | null {
  if (v == null) return null;
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    return getDateStringInTimeZone(v, SERVER_TIMEZONE) || v.toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    return getDateStringInTimeZone(s, SERVER_TIMEZONE) || s.slice(0, 10);
  }
  return getDateStringInTimeZone(s, SERVER_TIMEZONE) || null;
}

function dateKeysCompatible(a: any, b: any): boolean {
  const ka = toDateKey(a);
  const kb = toDateKey(b);
  if (ka && kb) return ka === kb;
  return String(a) === String(b);
}

/**
 * Parse SELECT into clauses using paren-aware keyword search so subquery
 * WHERE/ORDER BY do not steal the main clause.
 */
function parseSelectSql(raw: string): {
  selectSql: string;
  fromChunk: string;
  whereSql: string | null;
  orderSql: string | null;
  limit?: number;
  offsetN: number;
} | null {
  if (!/^SELECT\b/i.test(raw)) return null;
  const fromAt = indexOfTopLevelKeyword(raw, "FROM");
  if (fromAt < 0) return null;
  const selectSql = raw.slice("SELECT".length, fromAt).trim();
  let rest = raw.slice(fromAt + "FROM".length).trim();

  const whereAt = indexOfTopLevelKeyword(rest, "WHERE");
  const orderAt = indexOfTopLevelKeyword(rest, "ORDER");
  const limitAt = indexOfTopLevelKeyword(rest, "LIMIT");
  const offsetAt = indexOfTopLevelKeyword(rest, "OFFSET");

  const cuts = [whereAt, orderAt, limitAt, offsetAt].filter((i) => i >= 0);
  const firstCut = cuts.length ? Math.min(...cuts) : rest.length;
  const fromChunk = rest.slice(0, firstCut).trim();

  let whereSql: string | null = null;
  let orderSql: string | null = null;
  let limit: number | undefined;
  let offsetN = 0;

  if (whereAt >= 0) {
    const endCandidates = [orderAt, limitAt, offsetAt].filter((i) => i > whereAt);
    const end = endCandidates.length ? Math.min(...endCandidates) : rest.length;
    whereSql = rest.slice(whereAt + "WHERE".length, end).trim();
  }
  if (orderAt >= 0) {
    const relRest = rest.slice(orderAt);
    const limRel = indexOfTopLevelKeyword(relRest, "LIMIT");
    const offRel = indexOfTopLevelKeyword(relRest, "OFFSET");
    const endRel = [limRel, offRel].filter((i) => i >= 0);
    const end = endRel.length ? Math.min(...endRel) : relRest.length;
    orderSql = relRest
      .slice(0, end)
      .replace(/^\s*ORDER\s+BY\s+/i, "")
      .trim();
  }
  if (limitAt >= 0) {
    const limChunk = rest.slice(limitAt).match(/^\s*LIMIT\s+(\d+)/i);
    if (limChunk) limit = Number(limChunk[1]);
  }
  if (offsetAt >= 0) {
    const offChunk = rest.slice(offsetAt).match(/^\s*OFFSET\s+(\d+)/i);
    if (offChunk) offsetN = Number(offChunk[1]);
  }

  return { selectSql, fromChunk, whereSql, orderSql, limit, offsetN };
}

/** Pull correlated "latest shift as of date" JOIN out of FROM chunk. */
function extractLatestShiftJoin(fromChunk: string): {
  fromChunk: string;
  shiftAlias: string | null;
  dateField: string | null;
} {
  const re =
    /\bLEFT\s+JOIN\s+shift_assignments\s+(?:AS\s+)?(\w+)\s+ON\s+[\s\S]*?SELECT\s+MAX\s*\(\s*\w+\.assigned_date\s*\)[\s\S]*?assigned_date\s*<=\s*([\w.]+)\s*\)/i;
  const m = fromChunk.match(re);
  if (!m) return { fromChunk, shiftAlias: null, dateField: null };
  return {
    fromChunk: fromChunk.replace(m[0], " ").replace(/\s+/g, " ").trim(),
    shiftAlias: m[1],
    dateField: m[2].includes(".") ? m[2].split(".").pop()! : m[2],
  };
}

function attachLatestShift(
  rows: Document[],
  assignments: Document[],
  dateField: string,
): Document[] {
  const byEmp = new Map<string, Document[]>();
  for (const a of assignments) {
    const k = String(a.employee_id ?? "");
    if (!byEmp.has(k)) byEmp.set(k, []);
    byEmp.get(k)!.push(a);
  }
  for (const list of byEmp.values()) {
    list.sort((a, b) => {
      const da = toDateKey(a.assigned_date) || "";
      const db = toDateKey(b.assigned_date) || "";
      if (da < db) return -1;
      if (da > db) return 1;
      return Number(b.id || 0) - Number(a.id || 0);
    });
  }

  return rows.map((row) => {
    const empId = String(row.employee_id ?? "");
    const rowDate = toDateKey(row[dateField] ?? row.date);
    const list = byEmp.get(empId) || [];
    let best: Document | null = null;
    for (const a of list) {
      const ad = toDateKey(a.assigned_date);
      if (!ad || !rowDate) continue;
      if (ad <= rowDate) {
        if (
          !best ||
          ad > (toDateKey(best.assigned_date) || "") ||
          (ad === (toDateKey(best.assigned_date) || "") &&
            Number(a.id || 0) > Number(best.id || 0))
        ) {
          best = a;
        }
      }
    }
    // Mid-month assign: if no as-of-date row, still use latest known shift
    // so OT / status can use timing + allow_overtime for earlier days.
    if (!best && list.length) {
      best = list[list.length - 1];
    }
    if (!best) return row;
    return {
      ...row,
      shift_name: best.shift_name ?? row.shift_name,
      shift_start_time: best.start_time ?? null,
      shift_end_time: best.end_time ?? null,
      shift_assigned_date: best.assigned_date ?? null,
      start_time: best.start_time ?? row.start_time,
      end_time: best.end_time ?? row.end_time,
      assigned_date: best.assigned_date ?? row.assigned_date,
      allow_overtime:
        best.allow_overtime !== undefined && best.allow_overtime !== null
          ? best.allow_overtime
          : row.allow_overtime,
    };
  });
}

function coerceParam(v: any): any {
  if (v === undefined) return null;
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v)) {
    const d = new Date(v.includes("T") || v.includes(" ") ? v.replace(" ", "T") : `${v}T00:00:00`);
    if (!Number.isNaN(d.getTime()) && (v.includes(":") || v.length === 10)) {
      // Keep date-like strings as strings — MySQL dump used strings/Dates mixed.
      // Prefer original string for equality with exported EJSON $date fields after import.
    }
  }
  return v;
}

function normalizeDocDates(doc: Document): Document {
  const out: Document = { ...doc };
  for (const [k, v] of Object.entries(out)) {
    if (v && typeof v === "object" && !(v instanceof Date) && "$date" in (v as any)) {
      out[k] = new Date((v as any).$date);
    }
  }
  delete out._id;
  return out;
}

type JoinSpec = {
  type: "LEFT" | "INNER";
  table: string;
  alias: string;
  left: string; // alias.field
  right: string; // alias.field
};

type FromSpec = { table: string; alias: string };

function parseFromJoins(fromChunk: string): { from: FromSpec; joins: JoinSpec[] } {
  const joins: JoinSpec[] = [];
  const re =
    /\b((?:LEFT|RIGHT|INNER)\s+)?JOIN\s+([`\w.]+)\s+(?:AS\s+)?([`\w]+)?\s+ON\s+([`\w.]+)\s*=\s*([`\w.]+)/gi;
  let m: RegExpExecArray | null;
  const joinIndexes: number[] = [];
  while ((m = re.exec(fromChunk))) {
    joinIndexes.push(m.index);
    const type = (m[1] || "INNER").trim().toUpperCase().startsWith("LEFT")
      ? "LEFT"
      : "INNER";
    const table = unquoteIdent(m[2].split(".").pop()!);
    const alias = unquoteIdent(m[3] || table);
    joins.push({
      type,
      table,
      alias,
      left: m[4].replace(/`/g, ""),
      right: m[5].replace(/`/g, ""),
    });
  }
  const firstJoinAt = joinIndexes.length ? Math.min(...joinIndexes) : fromChunk.length;
  const base = fromChunk.slice(0, firstJoinAt).trim();
  const baseParts = base.split(/\s+/);
  const table = unquoteIdent(baseParts[0].split(".").pop()!);
  let alias = table;
  if (baseParts[1] && !/^(LEFT|RIGHT|INNER|JOIN)$/i.test(baseParts[1])) {
    alias = unquoteIdent(baseParts[1] === "AS" ? baseParts[2] : baseParts[1]);
  }
  return { from: { table, alias }, joins };
}

function fieldRef(expr: string): { alias?: string; field: string } {
  const clean = expr.replace(/`/g, "").trim();
  const cast = clean.match(/^CAST\s*\(\s*([\w.]+)\s+AS\s+\w+\s*\)$/i);
  const body = cast ? cast[1] : clean;
  if (body.includes(".")) {
    const [alias, field] = body.split(".");
    return { alias, field };
  }
  return { field: body };
}

function buildFilterFromWhere(
  whereSql: string | null,
  params: any[],
  paramOffset: { i: number },
  aliasMap: Record<string, string>,
): Filter<Document> {
  if (!whereSql) return {};

  const take = () => coerceParam(params[paramOffset.i++]);

  // Split OR at top level
  const orParts = splitTopLevel(whereSql, "|".length ? "\0" : "\0");
  // Manual OR split respecting parens
  const splitOr = (s: string): string[] => {
    const parts: string[] = [];
    let depth = 0;
    let cur = "";
    const tokens = s.split(/(\bOR\b)/i);
    for (const t of tokens) {
      if (/^\s*OR\s*$/i.test(t) && depth === 0) {
        parts.push(cur.trim());
        cur = "";
        continue;
      }
      for (const ch of t) {
        if (ch === "(") depth++;
        if (ch === ")") depth--;
      }
      cur += t;
    }
    if (cur.trim()) parts.push(cur.trim());
    return parts;
  };

  const splitAnd = (s: string): string[] => {
    const parts: string[] = [];
    let depth = 0;
    let cur = "";
    let pendingBetween = false;
    const tokens = s.split(/(\bAND\b|\bBETWEEN\b)/i);
    for (const t of tokens) {
      if (/^\s*BETWEEN\s*$/i.test(t) && depth === 0) {
        pendingBetween = true;
        cur += t;
        continue;
      }
      if (/^\s*AND\s*$/i.test(t) && depth === 0) {
        if (pendingBetween) {
          pendingBetween = false;
          cur += t;
          continue;
        }
        parts.push(cur.trim());
        cur = "";
        continue;
      }
      for (const ch of t) {
        if (ch === "(") depth++;
        if (ch === ")") depth--;
      }
      cur += t;
    }
    if (cur.trim()) parts.push(cur.trim());
    return parts;
  };

  const parseAtom = (raw: string): Filter<Document> => {
    let s = raw.trim();
    let m: RegExpMatchArray | null;
    if (s.startsWith("(") && s.endsWith(")")) {
      const inner = s.slice(1, -1).trim();
      return buildFilterFromWhere(inner, params, paramOffset, aliasMap);
    }

    // Tautologies used by dynamic SQL builders (e.g. WHERE 1=1 AND …)
    if (/^1\s*=\s*1$/.test(s) || /^true$/i.test(s)) {
      return {};
    }

    // col < DATE_ADD(?, INTERVAL n UNIT) — string split, not a fragile regex
    {
      const daAt = s.search(/DATE_ADD\s*\(/i);
      if (daAt >= 0) {
        const left = s.slice(0, daAt).trim();
        const opm = left.match(/^(?:[\w.]+\.)?([\w]+)\s*(>=|<=|>|<)$/);
        const im = s.slice(daAt).match(/^DATE_ADD\s*\(\s*\?\s*,\s*INTERVAL\s+(\d+)\s+(\w+)/i);
        if (opm && im) {
          const col = opm[1];
          const op = opm[2];
          const bound = addInterval(take(), Number(im[1]), im[2]);
          if (op === "<") return { [col]: { $lt: bound } };
          if (op === "<=") return { [col]: { $lte: bound } };
          if (op === ">") return { [col]: { $gt: bound } };
          if (op === ">=") return { [col]: { $gte: bound } };
        }
        console.warn("[mongo-sql] DATE_ADD skipped:", s);
        return {};
      }
    }

    // NOT IN (?, ?) — must be before IN (otherwise "NOT IN" never matches)
    m = s.match(/^([\w.`]+)\s+NOT\s+IN\s*\(([^)]*)\)\s*$/i);
    if (m) {
      const ref = fieldRef(m[1]);
      const qCount = (m[2].match(/\?/g) || []).length;
      const vals: any[] = [];
      if (qCount) {
        for (let i = 0; i < qCount; i++) {
          const v = take();
          vals.push(v);
          if (typeof v === "string" && /^\d+$/.test(v)) vals.push(Number(v));
          else if (typeof v === "number") vals.push(String(v));
        }
      } else {
        for (const part of m[2].split(",")) {
          const p = part.trim();
          if (!p) continue;
          const lit = /^\d+$/.test(p) ? Number(p) : p.replace(/^'|'$/g, "");
          vals.push(lit);
          if (typeof lit === "number") vals.push(String(lit));
          else if (typeof lit === "string" && /^\d+$/.test(lit)) vals.push(Number(lit));
        }
      }
      return { [ref.field]: { $nin: vals } };
    }

    // IN (?, ?)
    m = s.match(/^([\w.`]+)\s+IN\s*\(([^)]*)\)\s*$/i);
    if (m) {
      const ref = fieldRef(m[1]);
      const qCount = (m[2].match(/\?/g) || []).length;
      const vals: any[] = [];
      if (qCount) {
        for (let i = 0; i < qCount; i++) {
          const v = take();
          vals.push(v);
          // Flex id: "97" and 97 both match (same as `=` handler)
          if (typeof v === "string" && /^\d+$/.test(v)) vals.push(Number(v));
          else if (typeof v === "number") vals.push(String(v));
        }
      } else {
        for (const part of m[2].split(",")) {
          const p = part.trim();
          if (!p) continue;
          const lit = /^\d+$/.test(p) ? Number(p) : p.replace(/^'|'$/g, "");
          vals.push(lit);
          if (typeof lit === "number") vals.push(String(lit));
          else if (typeof lit === "string" && /^\d+$/.test(lit)) vals.push(Number(lit));
        }
      }
      return { [ref.field]: { $in: vals } };
    }

    m = s.match(/^([\w.`]+)\s+IS\s+NULL\s*$/i);
    if (m) {
      const ref = fieldRef(m[1]);
      return {
        $or: [
          { [ref.field]: null },
          { [ref.field]: { $exists: false } },
          { [ref.field]: "" },
        ],
      };
    }
    m = s.match(/^([\w.`]+)\s+IS\s+NOT\s+NULL\s*$/i);
    if (m) {
      const ref = fieldRef(m[1]);
      return {
        [ref.field]: { $ne: null, $exists: true },
      };
    }

    m = s.match(/^([\w.`]+)\s+LIKE\s+\?\s*$/i);
    if (m) {
      const ref = fieldRef(m[1]);
      const pattern = String(take());
      // Use [\s\S] not `.` — leave reasons often contain newlines; `.` does not
      // cross them, so LIKE '%[ticket:N]%' failed and sync kept INSERTing clones.
      const escaped = pattern
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        .replace(/%/g, "[\\s\\S]*")
        .replace(/_/g, "[\\s\\S]");
      return { [ref.field]: { $regex: `^${escaped}$`, $options: "i" } };
    }

    // LOWER(TRIM(col)) = ?  /  LOWER(col) = ?  /  TRIM(col) = ?
    // Needed for employee login (case-insensitive username/email).
    m = s.match(
      /^(?:LOWER\s*\(\s*(?:TRIM\s*\(\s*([\w.`]+)\s*\)|([\w.`]+))\s*\)|TRIM\s*\(\s*([\w.`]+)\s*\))\s*=\s*\?\s*$/i,
    );
    if (m) {
      const ref = fieldRef(m[1] || m[2] || m[3]);
      const val = String(take() ?? "").trim();
      const escaped = val.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const caseInsensitive = /LOWER\s*\(/i.test(s);
      return {
        [ref.field]: {
          $regex: `^\\s*${escaped}\\s*$`,
          $options: caseInsensitive ? "i" : "",
        },
      };
    }

    // CAST(id AS CHAR) = ?
    m = s.match(/^CAST\s*\(\s*([\w.`]+)\s+AS\s+\w+\s*\)\s*(=|!=|<>|>=|<=|>|<)\s*\?\s*$/i);
    if (m) {
      s = `${m[1]} ${m[2]} ?`;
    }

    // DATE(col) BETWEEN ? AND ?  /  col BETWEEN ? AND ?
    m = s.match(
      /^(?:DATE\s*\(\s*([\w.`]+)\s*\)|([\w.`]+))\s+BETWEEN\s+\?\s+AND\s+\?\s*$/i,
    );
    if (m) {
      const ref = fieldRef(m[1] || m[2]);
      const from = take();
      const to = take();
      return { [ref.field]: { $gte: from, $lte: to } };
    }

    // DATE(col) < CURDATE()
    m = s.match(
      /^DATE\s*\(\s*([\w.`]+)\s*\)\s*(<|>|<=|>=)\s*CURDATE\s*\(\s*\)\s*$/i,
    );
    if (m) {
      const ref = fieldRef(m[1]);
      const today = getDateStringInTimeZone(new Date(), SERVER_TIMEZONE);
      const op = m[2];
      if (op === "<") return { [ref.field]: { $lt: today } };
      if (op === "<=") return { [ref.field]: { $lte: today } };
      if (op === ">") return { [ref.field]: { $gt: today } };
      if (op === ">=") return { [ref.field]: { $gte: today } };
    }

    // col < DATE_ADD(?, INTERVAL n UNIT)
    m = s.match(
      /^([\w.`]+)\s*(<|>|<=|>=)\s*DATE_ADD\s*\(\s*\?\s*,\s*INTERVAL\s+(\d+)\s+([A-Za-z]+)\s*\)\s*$/i,
    );
    if (m) {
      const ref = fieldRef(m[1]);
      const op = m[2];
      const bound = addInterval(take(), Number(m[3]), m[4]);
      if (op === "<") return { [ref.field]: { $lt: bound } };
      if (op === "<=") return { [ref.field]: { $lte: bound } };
      if (op === ">") return { [ref.field]: { $gt: bound } };
      if (op === ">=") return { [ref.field]: { $gte: bound } };
    }

    // col = other.col (correlated — ignore for base filter)
    m = s.match(/^([\w.`]+)\s*(=|!=|<>|>=|<=|>|<)\s*([\w.`]+)\s*$/i);
    if (m && m[3] !== "?" && !/^[-'\d]/.test(m[3])) {
      return {};
    }

    m = s.match(/^([\w.`]+)\s*(=|!=|<>|>=|<=|>|<)\s*\?\s*$/i);
    if (m) {
      const ref = fieldRef(m[1]);
      const op = m[2];
      const val = take();
      // Flexible id match: number or string
      const flex = (v: any) => {
        if (typeof v === "string" && /^\d+$/.test(v)) return [v, Number(v)];
        if (typeof v === "number") return [v, String(v)];
        return [v];
      };
      if (op === "=") {
        const vals = flex(val);
        return vals.length > 1
          ? { [ref.field]: { $in: vals } }
          : { [ref.field]: vals[0] };
      }
      if (op === "!=" || op === "<>") return { [ref.field]: { $ne: val } };
      if (op === ">") return { [ref.field]: { $gt: val } };
      if (op === ">=") return { [ref.field]: { $gte: val } };
      if (op === "<") return { [ref.field]: { $lt: val } };
      if (op === "<=") return { [ref.field]: { $lte: val } };
    }

    // col = 'literal' or col = 123
    m = s.match(/^([\w.`]+)\s*=\s*'([^']*)'\s*$/i);
    if (m) {
      const ref = fieldRef(m[1]);
      return { [ref.field]: m[2] };
    }
    m = s.match(/^([\w.`]+)\s*=\s*(-?\d+(?:\.\d+)?)\s*$/i);
    if (m) {
      const ref = fieldRef(m[1]);
      return { [ref.field]: Number(m[2]) };
    }

    // Fallback: unsupported atom — match nothing rather than everything
    console.warn("[mongo-sql] unsupported WHERE atom:", s);
    return { __unsupported_where: true };
  };

  const orGroups = splitOr(whereSql);
  if (orGroups.length > 1) {
    return { $or: orGroups.map((g) => {
      const ands = splitAnd(g);
      if (ands.length === 1) return parseAtom(ands[0]);
      return { $and: ands.map(parseAtom) };
    }) };
  }
  const ands = splitAnd(whereSql);
  if (ands.length === 1) return parseAtom(ands[0]);
  // Drop empty tautologies ({}) so WHERE 1=1 AND status=… becomes a clean filter
  const parts = ands
    .map(parseAtom)
    .filter((p) => p && Object.keys(p).length > 0 && !(p as any).__unsupported_where);
  if (parts.length === 0) return {};
  if (parts.length === 1) return parts[0];
  return { $and: parts };
}

function parseSelectList(selectSql: string): { star: boolean; cols: { expr: string; as: string }[] } {
  if (/^\s*\*\s*$/.test(selectSql) || /^\s*[\w`]+\.\*\s*$/.test(selectSql)) {
    return { star: true, cols: [] };
  }
  const parts = splitTopLevel(selectSql, ",");
  const cols = parts.map((p) => {
    const asMatch = p.match(/^(.+?)\s+AS\s+([`\w]+)\s*$/i);
    if (asMatch) {
      return { expr: asMatch[1].trim(), as: unquoteIdent(asMatch[2]) };
    }
    const space = p.match(/^([\w.`]+)\s+([`\w]+)\s*$/);
    if (space && !space[1].includes("(")) {
      return { expr: space[1], as: unquoteIdent(space[2]) };
    }
    const ref = fieldRef(p);
    return { expr: p.trim(), as: ref.field };
  });
  return { star: false, cols };
}

/**
 * Attendance / MySQL datetimes are stored as UTC wall ("YYYY-MM-DD HH:mm:ss").
 * Never parse those with `new Date("...T...")` under Asia/Karachi — that treats
 * the wall as local and shifts −5h (broke auto clock-out + open-session checks).
 */
function parseUtcWallDateTime(v: any): Date | null {
  if (v == null || v === "") return null;
  if (v instanceof Date) {
    return Number.isNaN(v.getTime()) ? null : v;
  }
  const s = String(v).trim();
  if (!s || s === "null") return null;
  if (/[zZ]$|[+-]\d{2}:\d{2}$/.test(s)) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const d = new Date(`${s}T00:00:00Z`);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const iso = (s.includes("T") ? s : s.replace(" ", "T")).replace(/\.\d+$/, "");
    const d = new Date(`${iso}Z`);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function hoursBetween(clockIn: any, clockOut: any): number {
  const a = parseUtcWallDateTime(clockIn)?.getTime();
  const b = parseUtcWallDateTime(clockOut)?.getTime();
  if (a == null || b == null || !Number.isFinite(a) || !Number.isFinite(b) || b <= a) return 0;
  return Math.min(999.99, Math.round(((b - a) / 3600000) * 100) / 100);
}

function formatDateTimeSql(v: any): string | null {
  if (v == null || v === "") return null;
  const d = parseUtcWallDateTime(v);
  if (!d) return String(v);
  return d.toISOString().slice(0, 19);
}

function getByPath(row: Document, expr: string): any {
  const clean = expr.replace(/`/g, "").trim();
  const df = clean.match(/^DATE_FORMAT\s*\(\s*([\w.`]+)\s*,\s*'([^']*)'\s*\)/i);
  if (df) {
    const raw = getByPath(row, df[1]);
    const fmt = df[2] || "";
    // Date-only formats must stay YYYY-MM-DD (Monthly Attendance overrides keys).
    if (/^%Y-%m-%d$/.test(fmt) || fmt === "%Y-%m-%d") {
      return toDateKey(raw) || (typeof raw === "string" ? raw.slice(0, 10) : null);
    }
    return formatDateTimeSql(raw);
  }
  const dfLoose = clean.match(/^DATE_FORMAT\s*\(\s*([\w.`]+)\s*,/i);
  if (dfLoose) {
    const raw = getByPath(row, dfLoose[1]);
    return toDateKey(raw) || formatDateTimeSql(raw);
  }
  const dateOnly = clean.match(/^DATE\s*\(\s*(.+)\s*\)$/i);
  if (dateOnly) {
    return toDateKey(getByPath(row, dateOnly[1]));
  }
  if (clean.includes(".")) {
    const [alias, field] = clean.split(".");
    if (row[alias] && typeof row[alias] === "object") return (row[alias] as any)[field];
    return row[field];
  }
  return row[clean];
}

async function nextNumericId(db: Db, collection: string): Promise<number> {
  const col = db.collection(collection);
  const last = await col.find({ id: { $type: ["int", "long", "double", "decimal"] } })
    .sort({ id: -1 })
    .limit(1)
    .toArray();
  const max = last[0]?.id;
  return typeof max === "number" ? max + 1 : 1;
}

function sqlNow(): string {
  return new Date().toISOString().slice(0, 19).replace("T", " ");
}

function addInterval(base: any, amount: number, unit: string): string {
  const parsed = parseUtcWallDateTime(base);
  const d = parsed ? new Date(parsed.getTime()) : null;
  if (!d) {
    const today = new Date();
    const u = unit.toUpperCase();
    if (u.startsWith("DAY")) today.setUTCDate(today.getUTCDate() + amount);
    else if (u.startsWith("HOUR")) today.setUTCHours(today.getUTCHours() + amount);
    else if (u.startsWith("MINUTE")) today.setUTCMinutes(today.getUTCMinutes() + amount);
    return sqlNow();
  }
  const u = unit.toUpperCase();
  if (u.startsWith("DAY")) d.setUTCDate(d.getUTCDate() + amount);
  else if (u.startsWith("HOUR")) d.setUTCHours(d.getUTCHours() + amount);
  else if (u.startsWith("MINUTE")) d.setUTCMinutes(d.getUTCMinutes() + amount);
  return d.toISOString().slice(0, 19).replace("T", " ");
}

const UPSERT_KEYS: Record<string, string[]> = {
  hrm_profile_pictures: ["subject_type", "subject_id"],
  hrm_org_chart_photos: ["subject_type", "subject_id"],
  hrm_login_carousel_settings: ["setting_key"],
  hrm_admin_settings: ["setting_key"],
  hrm_saved_logins: ["device_key", "login_id"],
  hrm_tardy_notes: ["attendance_id"],
  monthly_payroll_adjustments: ["employee_id", "month"],
  salary_disbursements: ["employee_id", "month"],
  monthly_payroll_final_salaries: ["employee_id", "month"],
  monthly_attendance_status_overrides: ["employee_id", "attendance_date"],
  employee_leave_allowances: ["employee_id"],
  company_calendar_days: ["date"],
  loan_records: ["employee_id", "month"],
  employee_commissions: ["employee_id", "year", "month_number"],
  commission_incentive_batches: ["payroll_month", "department_name"],
  commission_incentive_rows: ["batch_id", "employee_id"],
  deduction_fine_batches: ["payroll_month", "department_name"],
  deduction_fine_rows: ["batch_id", "employee_id"],
  payroll_loan_advance_processed: ["payroll_month", "employee_id", "item_type"],
  // Must be machine_id only — inferred keys included first_seen_at and spawned a new row every heartbeat
  presence_agents: ["machine_id"],
};

function uniqueKeyFields(table: string, insertCols: string[], updateFields: string[]): string[] {
  if (UPSERT_KEYS[table]) return UPSERT_KEYS[table];
  const updated = new Set(updateFields.map((f) => f.toLowerCase()));
  const keys = insertCols.filter((c) => !updated.has(c.toLowerCase()));
  return keys.length ? keys : insertCols;
}

function parseValueToken(token: string, take: () => any): any {
  const t = token.trim();
  if (t === "?") return take();
  if (/^null$/i.test(t)) return null;
  if (/^(NOW\s*\(\s*\)|CURRENT_TIMESTAMP)$/i.test(t)) return sqlNow();
  if (/^'.*'$/.test(t)) return t.slice(1, -1);
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  return take();
}

function parseInsertSql(raw: string): {
  table: string;
  cols: string[];
  valueTokens: string[];
  dupUpdate: string | null;
} | null {
  const head = raw.match(
    /^INSERT\s+(?:IGNORE\s+)?INTO\s+([`\w.]+)\s*\(([^)]*)\)\s*VALUES\s*/i,
  );
  if (!head) return null;
  const rest = raw.slice(head[0].length).trim();
  if (!rest.startsWith("(")) return null;
  let depth = 0;
  let i = 0;
  for (; i < rest.length; i++) {
    if (rest[i] === "(") depth++;
    else if (rest[i] === ")") {
      depth--;
      if (depth === 0) {
        i++;
        break;
      }
    }
  }
  const inner = rest.slice(1, i - 1);
  const after = rest.slice(i).trim();
  const dup = after.match(/^ON DUPLICATE KEY UPDATE\s+(.+)\s*$/i);
  return {
    table: unquoteIdent(head[1].split(".").pop()!),
    cols: splitTopLevel(head[2], ",").map((c) => unquoteIdent(c)),
    valueTokens: splitTopLevel(inner, ","),
    dupUpdate: dup ? dup[1].trim() : after ? null : null,
  };
}

function flexIdFilter(field: string, val: any): Filter<Document> {
  if (typeof val === "string" && /^\d+$/.test(val)) {
    return { [field]: { $in: [val, Number(val)] } };
  }
  if (typeof val === "number") {
    return { [field]: { $in: [val, String(val)] } };
  }
  return { [field]: val };
}

function resultHeader(affectedRows: number, insertId: number | null = null) {
  return {
    affectedRows,
    insertId: insertId ?? 0,
    changedRows: affectedRows,
    warningStatus: 0,
  };
}

export async function mongoExecute(
  db: Db,
  sql: string,
  params: SqlParams = [],
): Promise<[any, any]> {
  const sqlText = typeof sql === "string" ? sql : String(sql ?? "");
  if (/\bGET_LOCK\b/i.test(sqlText)) {
    return [[{ got_lock: 1 }], []];
  }
  if (/\bRELEASE_LOCK\b/i.test(sqlText)) {
    return [[{}], []];
  }

  const raw = stripComments(sqlText).replace(/;\s*$/, "");
  const p = Array.isArray(params) ? [...params] : [];

  // DDL / introspection — no-op friendly for Mongo
  if (/^(CREATE|ALTER|DROP|TRUNCATE|SHOW|DESCRIBE|DESC|USE)\b/i.test(raw)) {
    if (/^SHOW\s+COLUMNS/i.test(raw)) return [[], []];
    if (/INFORMATION_SCHEMA/i.test(raw)) return [[], []];
    return [resultHeader(0), undefined];
  }

  // INSERT / UPSERT
  const parsedInsert = parseInsertSql(raw);
  if (parsedInsert) {
    const { table, cols, valueTokens, dupUpdate } = parsedInsert;
    const take = () => coerceParam(p.shift());
    const doc: Document = {};
    for (let i = 0; i < cols.length; i++) {
      doc[cols[i]] = parseValueToken(valueTokens[i] || "?", take);
    }

    const col = db.collection(table);
    if (dupUpdate) {
      const dupParts = splitTopLevel(dupUpdate, ",");
      const updateFields: string[] = [];
      const $set: Document = {};
      for (const part of dupParts) {
        const um = part.match(/^([`\w]+)\s*=\s*(.+)$/);
        if (!um) continue;
        const field = unquoteIdent(um[1]);
        const rhs = um[2].trim();
        updateFields.push(field);
        const valuesOf = rhs.match(/^VALUES\s*\(\s*([`\w]+)\s*\)\s*$/i);
        if (valuesOf) {
          const src = unquoteIdent(valuesOf[1]);
          $set[field] = doc[src] ?? doc[field];
        } else if (/^(NOW\s*\(\s*\)|CURRENT_TIMESTAMP)$/i.test(rhs)) {
          $set[field] = sqlNow();
        } else if (rhs === "?") {
          $set[field] = take();
        }
      }
      const keys = uniqueKeyFields(table, cols, updateFields);
      const filterParts = keys
        .filter((k) => doc[k] !== undefined)
        .map((k) => flexIdFilter(k, doc[k]));
      const filter: Filter<Document> =
        filterParts.length === 1 ? filterParts[0] : { $and: filterParts };
      const existing = filterParts.length ? await col.findOne(filter) : null;
      if (existing) {
        await col.updateOne({ _id: existing._id }, { $set });
        return [resultHeader(1, Number(existing.id) || 0), undefined];
      }
    }

    if (doc.id == null || doc.id === "") {
      doc.id = await nextNumericId(db, table);
    }
    await col.insertOne(doc);
    return [resultHeader(1, Number(doc.id) || 0), undefined];
  }

  // UPDATE
  const updateMatch = raw.match(
    /^UPDATE\s+([`\w.]+)\s+SET\s+(.+?)(?:\s+WHERE\s+(.+))?$/i,
  );
  if (updateMatch) {
    const table = unquoteIdent(updateMatch[1].split(".").pop()!);
    const setSql = updateMatch[2];
    const whereSql = updateMatch[3] || null;
    const setParts = splitTopLevel(setSql, ",");
    const $set: Document = {};
    let hoursFromClockOut: any = undefined;
    let pi = 0;
    for (const part of setParts) {
      const m = part.match(/^([`\w]+)\s*=\s*(.+)$/);
      if (!m) continue;
      const field = unquoteIdent(m[1]);
      const rhs = m[2].trim();
      if (rhs === "?") $set[field] = coerceParam(p[pi++]);
      else if (/^null$/i.test(rhs)) $set[field] = null;
      else if (/^'.*'$/.test(rhs)) $set[field] = rhs.slice(1, -1);
      else if (/^-?\d+(\.\d+)?$/.test(rhs)) $set[field] = Number(rhs);
      else if (/^(NOW\s*\(\s*\)|CURRENT_TIMESTAMP)$/i.test(rhs)) $set[field] = sqlNow();
      else if (/TIMESTAMPDIFF\s*\(\s*MINUTE\s*,\s*clock_in\s*,\s*\?\s*\)/i.test(rhs)) {
        hoursFromClockOut = coerceParam(p[pi++]);
      } else if (/^DATE_ADD\s*\(\s*clock_in\s*,\s*INTERVAL\s+(\d+)\s+(\w+)\s*\)$/i.test(rhs)) {
        const amt = Number(RegExp.$1);
        const unit = RegExp.$2;
        $set.__dateAddClockIn = `${amt}|${unit}`;
      } else if (/^COALESCE\s*\(\s*[\w.`]+\s*,\s*\?\s*\)\s*$/i.test(rhs)) {
        const fallback = coerceParam(p[pi++]);
        if (fallback != null && fallback !== "") $set[field] = fallback;
      } else if (/\?/.test(rhs)) {
        const n = (rhs.match(/\?/g) || []).length;
        for (let i = 0; i < n; i++) pi++;
        console.warn("[mongo-sql] skipped complex SET expr:", part);
      } else {
        $set[field] = rhs;
      }
    }
    const offset = { i: pi };
    const filter = buildFilterFromWhere(whereSql, p, offset, {});
    if ((filter as any).__unsupported_where) {
      throw new Error(`Mongo adapter unsupported UPDATE WHERE: ${whereSql}`);
    }
    const col = db.collection(table);
    const dateAdd = $set.__dateAddClockIn as string | undefined;
    delete $set.__dateAddClockIn;
    if (hoursFromClockOut !== undefined || dateAdd) {
      const docs = await col.find(filter).toArray();
      let modified = 0;
      for (const doc of docs) {
        const next: Document = { ...$set };
        if (dateAdd) {
          const [amt, unit] = dateAdd.split("|");
          next.clock_out = addInterval(doc.clock_in, Number(amt), unit);
          if (next.total_hours == null) next.total_hours = Number(amt) || 8;
        }
        if (hoursFromClockOut !== undefined) {
          next.total_hours = hoursBetween(doc.clock_in, next.clock_out ?? hoursFromClockOut);
        }
        const res = await col.updateOne({ _id: doc._id }, { $set: next });
        modified += res.modifiedCount;
      }
      return [resultHeader(modified || docs.length), undefined];
    }
    const res = await col.updateMany(filter, { $set });
    return [resultHeader(res.modifiedCount || res.matchedCount), undefined];
  }

  // DELETE
  const deleteMatch = raw.match(
    /^DELETE\s+FROM\s+([`\w.]+)(?:\s+WHERE\s+(.+))?$/i,
  );
  if (deleteMatch) {
    const table = unquoteIdent(deleteMatch[1].split(".").pop()!);
    const whereSql = deleteMatch[2] || null;
    const offset = { i: 0 };
    const filter = whereSql
      ? buildFilterFromWhere(whereSql, p, offset, {})
      : {};
    if ((filter as any).__unsupported_where) {
      throw new Error(`Mongo adapter unsupported DELETE WHERE: ${whereSql}`);
    }
    const res = await db.collection(table).deleteMany(filter);
    return [resultHeader(res.deletedCount || 0), undefined];
  }

  // SELECT (paren-aware — subquery WHERE must not win)
  const parsedSelect = parseSelectSql(raw);
  if (parsedSelect) {
    let { selectSql, fromChunk, whereSql, orderSql, limit, offsetN } =
      parsedSelect;

    const shiftExtract = extractLatestShiftJoin(fromChunk);
    fromChunk = shiftExtract.fromChunk;
    const shiftDateField = shiftExtract.dateField;

    // COUNT(*)
    if (/^\s*COUNT\s*\(\s*\*\s*\)\s*(?:AS\s+[`\w]+)?\s*$/i.test(selectSql) && !/\bJOIN\b/i.test(fromChunk)) {
      const { from } = parseFromJoins(fromChunk);
      const offset = { i: 0 };
      const filter = buildFilterFromWhere(whereSql, p, offset, {});
      const n = await db.collection(from.table).countDocuments(filter);
      const alias =
        selectSql.match(/AS\s+([`\w]+)/i)?.[1]?.replace(/`/g, "") || "n";
      return [[{ [alias]: n, n, count: n }], []];
    }

    const { from, joins } = parseFromJoins(fromChunk);
    const select = parseSelectList(selectSql);
    const offset = { i: 0 };

    const filter = buildFilterFromWhere(whereSql, p, offset, {
      [from.alias]: from.table,
    });

    let baseFilter: Filter<Document> = filter;
    const whereUsesOtherAlias =
      whereSql &&
      joins.some((j) => new RegExp(`\\b${j.alias}\\.`, "i").test(whereSql));

    // Date BETWEEN / mixed Date|string storage: filter in memory after load
    const hasDateRange =
      whereSql &&
      /\bBETWEEN\b/i.test(whereSql) &&
      /\bdate\b/i.test(whereSql);

    if (
      whereUsesOtherAlias ||
      (filter as any).__unsupported_where ||
      hasDateRange ||
      shiftDateField
    ) {
      // Keep simple equality on primary table fields when possible
      const safe: Filter<Document> = {};
      const walk = (f: Filter<Document>) => {
        if (!f || typeof f !== "object") return;
        if ((f as any).$and) {
          for (const part of (f as any).$and) walk(part);
          return;
        }
        if ((f as any).$or || (f as any).__unsupported_where) return;
        for (const [k, v] of Object.entries(f)) {
          if (k.startsWith("$")) continue;
          if (k === "date" || k === "__unsupported_where") continue;
          if (v && typeof v === "object" && ("$gte" in (v as any) || "$lte" in (v as any))) {
            continue;
          }
          (safe as any)[k] = v;
        }
      };
      walk(filter);
      baseFilter = Object.keys(safe).length ? safe : {};
    }

    const sort: Record<string, 1 | -1> = {};
    if (orderSql) {
      for (const part of splitTopLevel(orderSql, ",")) {
        const m = part.trim().match(/^([\w.`]+)(?:\s+(ASC|DESC))?$/i);
        if (!m) continue;
        const ref = fieldRef(m[1]);
        sort[ref.field] = /DESC/i.test(m[2] || "") ? -1 : 1;
      }
    }

    const needsJoinWork = joins.length > 0 || !!shiftDateField;
    let cursor = db.collection(from.table).find(baseFilter);
    if (Object.keys(sort).length && !needsJoinWork) cursor = cursor.sort(sort);
    if (!needsJoinWork && offsetN) cursor = cursor.skip(offsetN);
    if (!needsJoinWork && limit != null) cursor = cursor.limit(limit);

    let rows = (await cursor.toArray()).map(normalizeDocDates);

    // In-memory joins
    for (const join of joins) {
      const rightRows = (await db.collection(join.table).find({}).toArray()).map(
        normalizeDocDates,
      );
      // ON clause sides may be written either way (t.id = a.template_id OR a.template_id = t.id).
      // Map each side to the joined table vs the current left/base rows.
      const sideA = fieldRef(join.left);
      const sideB = fieldRef(join.right);
      const sideAIsJoined =
        sideA.alias === join.alias ||
        (!sideA.alias && sideB.alias === from.alias) ||
        (sideA.alias !== from.alias && sideB.alias === from.alias);
      const joinedField = sideAIsJoined ? sideA.field : sideB.field;
      const baseField = sideAIsJoined ? sideB.field : sideA.field;
      const index = new Map<string, Document[]>();
      for (const r of rightRows) {
        const k = String(r[joinedField] ?? "");
        if (!index.has(k)) index.set(k, []);
        index.get(k)!.push(r);
        // Also index numeric/string twin so "96" matches 96
        if (k && /^\d+$/.test(k)) {
          const n = String(Number(k));
          if (n !== k) {
            if (!index.has(n)) index.set(n, []);
            index.get(n)!.push(r);
          }
        }
      }
      const joined: Document[] = [];
      for (const left of rows) {
        const rawLk = left[baseField];
        const lk = String(rawLk ?? "");
        const matches =
          index.get(lk) ||
          (lk && /^\d+$/.test(lk) ? index.get(String(Number(lk))) : undefined) ||
          [];
        if (!matches.length) {
          if (join.type === "LEFT") {
            joined.push({ ...left });
          }
          continue;
        }
        for (const right of matches) {
          const merged: Document = { ...left };
          for (const [k, v] of Object.entries(right)) {
            if (k === "_id") continue;
            if (merged[k] === undefined) merged[k] = v;
            else merged[`${join.alias}_${k}`] = v;
            if (join.table === "departments" && k === "name") {
              merged.department_name = v;
            }
            if (join.table === "hrm_employees") {
              if (k === "first_name" || k === "last_name" || k === "pseudonym" || k === "gender") {
                merged[k] = v;
              }
            }
            if (join.table === "hrm_form_templates") {
              if (k === "title") merged.template_title = v;
              if (k === "category") merged.template_category = v;
              if (k === "form_schema") merged.form_schema = v;
            }
          }
          joined.push(merged);
        }
      }
      rows = joined;
    }

    if (shiftDateField) {
      const assignments = (
        await db.collection("shift_assignments").find({}).toArray()
      ).map(normalizeDocDates);
      rows = attachLatestShift(rows, assignments, shiftDateField);
    }

    // Post-filter with alias-stripped WHERE (params from start)
    if (whereSql) {
      try {
        const off = { i: 0 };
        const stripped = whereSql
          .replace(/\bDATE(?!_ADD)\s*\(\s*([\w.]+)\s*\)/gi, "$1")
          .replace(/\b(?!DATE_ADD\b)[A-Za-z_]\w*\./g, "");
        const f = buildFilterFromWhere(stripped, p, off, {});
        if (!(f as any).__unsupported_where && Object.keys(f).length) {
          rows = rows.filter((row) => matchFilter(row, f));
        }
      } catch {
        /* keep rows */
      }
    }

    if (needsJoinWork && Object.keys(sort).length) {
      const entries = Object.entries(sort);
      rows.sort((a, b) => {
        for (const [field, dir] of entries) {
          const av = a[field];
          const bv = b[field];
          if (av == null && bv == null) continue;
          if (av == null) return 1;
          if (bv == null) return -1;
          const am = parseUtcWallDateTime(av)?.getTime();
          const bm = parseUtcWallDateTime(bv)?.getTime();
          if (am != null && bm != null && am !== bm) {
            return (am < bm ? -1 : 1) * (dir as number);
          }
          if (av < bv) return -1 * (dir as number);
          if (av > bv) return 1 * (dir as number);
        }
        return 0;
      });
    }
    if (needsJoinWork && offsetN) rows = rows.slice(offsetN);
    if (needsJoinWork && limit != null) rows = rows.slice(0, limit);

    // Project columns
    if (!select.star) {
      rows = rows.map((row) => {
        const out: Document = {};
        for (const col of select.cols) {
          if (/^\*$/.test(col.expr) || /\.\*$/.test(col.expr)) {
            Object.assign(out, row);
            continue;
          }
          if (/COALESCE|CONCAT|NULLIF|TRIM/i.test(col.expr)) {
            if (col.as === "employee_name") {
              const built = [row.first_name, row.last_name]
                .filter((x) => x != null && String(x).trim() !== "")
                .join(" ")
                .trim();
              out[col.as] =
                built || row.employee_name || null;
            } else {
              out[col.as] = getByPath(row, col.expr) ?? row[col.as] ?? null;
            }
            continue;
          }
          out[col.as] = getByPath(row, col.expr);
          if (col.as === "department_name" && out[col.as] == null) {
            out[col.as] = row.department_name ?? null;
          }
          if (col.as === "shift_start_time" && out[col.as] == null) {
            out[col.as] = row.shift_start_time ?? row.start_time ?? null;
          }
          if (col.as === "shift_end_time" && out[col.as] == null) {
            out[col.as] = row.shift_end_time ?? row.end_time ?? null;
          }
          if (col.as === "shift_assigned_date" && out[col.as] == null) {
            out[col.as] = row.shift_assigned_date ?? row.assigned_date ?? null;
          }
          if (col.as === "shift_name" && out[col.as] == null) {
            out[col.as] = row.shift_name ?? null;
          }
        }
        return out;
      });
    }

    return [rows, []];
  }

  throw new Error(
    `Mongo SQL adapter cannot handle this query yet. Use DB_DRIVER=mysql or simplify SQL:\n${raw.slice(0, 300)}`,
  );
}

function matchFilter(row: Document, filter: Filter<Document>): boolean {
  if ((filter as any).$and) {
    return ((filter as any).$and as Filter<Document>[]).every((f) =>
      matchFilter(row, f),
    );
  }
  if ((filter as any).$or) {
    return ((filter as any).$or as Filter<Document>[]).some((f) =>
      matchFilter(row, f),
    );
  }
  for (const [k, v] of Object.entries(filter)) {
    if (k.startsWith("$")) continue;
    const hasKey = Object.prototype.hasOwnProperty.call(row, k);
    const rv = hasKey ? row[k] : undefined;
    if (v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date)) {
      const obj = v as any;
      if ("$exists" in obj) {
        if (Boolean(obj.$exists) !== hasKey) return false;
      }
      if ("$in" in obj) {
        if (!obj.$in.map(String).includes(String(rv))) return false;
        continue;
      }
      if ("$ne" in obj) {
        const ne = obj.$ne;
        const leftNull = rv === null || rv === undefined;
        const rightNull = ne === null || ne === undefined;
        if (leftNull && rightNull) return false;
        if (!leftNull && !rightNull && String(rv) === String(ne)) return false;
      }
      const cmp = (op: string, bound: any) => {
        const am = parseUtcWallDateTime(rv)?.getTime();
        const bm = parseUtcWallDateTime(bound)?.getTime();
        if (am != null && bm != null) {
          if (op === "gt") return am > bm;
          if (op === "gte") return am >= bm;
          if (op === "lt") return am < bm;
          if (op === "lte") return am <= bm;
        }
        const rk = toDateKey(rv);
        const bk = toDateKey(bound);
        if (rk && bk) {
          if (op === "gt") return rk > bk;
          if (op === "gte") return rk >= bk;
          if (op === "lt") return rk < bk;
          if (op === "lte") return rk <= bk;
        }
        if (op === "gt") return rv > bound;
        if (op === "gte") return rv >= bound;
        if (op === "lt") return rv < bound;
        if (op === "lte") return rv <= bound;
        return true;
      };
      if ("$gt" in obj && !cmp("gt", obj.$gt)) return false;
      if ("$gte" in obj && !cmp("gte", obj.$gte)) return false;
      if ("$lt" in obj && !cmp("lt", obj.$lt)) return false;
      if ("$lte" in obj && !cmp("lte", obj.$lte)) return false;
      if ("$regex" in obj) {
        const re = new RegExp(obj.$regex, obj.$options || "");
        if (!re.test(String(rv ?? ""))) return false;
      }
      continue;
    }
    if (v === null || v === undefined) {
      if (!(rv === null || rv === undefined)) return false;
      continue;
    }
    if (toDateKey(rv) && toDateKey(v)) {
      if (!dateKeysCompatible(rv, v)) return false;
      continue;
    }
    if (String(rv) !== String(v)) return false;
  }
  return true;
}
