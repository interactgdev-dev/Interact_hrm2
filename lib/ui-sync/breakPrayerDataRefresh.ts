export const BREAK_DATA_CHANGED = "hrm:break-data-changed";
export const PRAYER_DATA_CHANGED = "hrm:prayer-data-changed";
export const REFRESHMENT_DATA_CHANGED = "hrm:refreshment-data-changed";
export const MEETING_DATA_CHANGED = "hrm:meeting-data-changed";
export const ATTENDANCE_DATA_CHANGED = "hrm:attendance-data-changed";
/** Force-open employee self face capture (5 photos) — not HR enrollment. */
export const OPEN_FACE_SELF_ENROLL = "hrm:open-face-self-enroll";

export function notifyOpenFaceSelfEnroll() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(OPEN_FACE_SELF_ENROLL));
  }
}

export function notifyBreakDataChanged() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(BREAK_DATA_CHANGED));
  }
}

export function notifyPrayerDataChanged() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(PRAYER_DATA_CHANGED));
  }
}

export function notifyRefreshmentDataChanged() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(REFRESHMENT_DATA_CHANGED));
  }
}

export function notifyMeetingDataChanged() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(MEETING_DATA_CHANGED));
  }
}

export function notifyAttendanceDataChanged() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(ATTENDANCE_DATA_CHANGED));
  }
}
