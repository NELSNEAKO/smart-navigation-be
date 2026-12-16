// Campus time. The server (Render) runs in UTC, but "today" for visitors and admins means
// today in the Philippines, so never use setHours() or UTC dates for day boundaries.

export const CAMPUS_TIME_ZONE = 'Asia/Manila'

/** Calendar date ("YYYY-MM-DD") of a moment, in the campus time zone. */
export function campusDate(at = new Date()) {
  // en-CA formats dates as YYYY-MM-DD.
  return at.toLocaleDateString('en-CA', { timeZone: CAMPUS_TIME_ZONE })
}

/** Offset of the campus time zone from UTC at a moment, in milliseconds (+8 h for Manila). */
function offsetMs(at) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: CAMPUS_TIME_ZONE,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  )
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second)
  return asUtc - Math.floor(at.getTime() / 1000) * 1000
}

/** The moment today began (midnight) in the campus time zone. */
export function startOfCampusDay(at = new Date()) {
  const [y, m, d] = campusDate(at).split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d) - offsetMs(at))
}
