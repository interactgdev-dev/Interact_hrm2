/** True when value is a real displayable pseudo name (not empty / NA / dash). */
export function hasDisplayPseudonym(value: unknown): boolean {
  const s = String(value ?? "").trim();
  if (!s) return false;
  const lower = s.toLowerCase();
  if (
    lower === "-" ||
    lower === "—" ||
    lower === "–" ||
    lower === "na" ||
    lower === "n/a" ||
    lower === "n.a." ||
    lower === "none" ||
    lower === "null" ||
    lower === "undefined"
  ) {
    return false;
  }
  return true;
}

/** Leaves tables: pseudo on top when present, else original only. */
export function leaveEmployeeDisplayNames(
  fullName: unknown,
  pseudonym: unknown,
): { primary: string; secondary: string | null; avatarName: string } {
  const full = String(fullName ?? "").trim();
  const pseudo = String(pseudonym ?? "").trim();
  if (hasDisplayPseudonym(pseudo)) {
    return {
      primary: pseudo,
      secondary: full || null,
      avatarName: full || pseudo,
    };
  }
  return {
    primary: full || "—",
    secondary: null,
    avatarName: full || "—",
  };
}
