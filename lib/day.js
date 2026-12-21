const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

export function shanghaiDate(date = new Date()) {
  const shifted = new Date(date.getTime() + SHANGHAI_OFFSET_MS);
  return shifted.toISOString().slice(0, 10);
}

export function dayBounds(dateString) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(dateString)
    ? dateString
    : shanghaiDate();
  return {
    date,
    start: new Date(`${date}T00:00:00+08:00`),
    end: new Date(new Date(`${date}T00:00:00+08:00`).getTime() + 24 * 60 * 60 * 1000)
  };
}

function shiftDateString(dateString, days) {
  const noon = new Date(`${dateString}T12:00:00+08:00`);
  noon.setUTCDate(noon.getUTCDate() + days);
  return noon.toISOString().slice(0, 10);
}

export function weekBounds(dateString) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(dateString) ? dateString : shanghaiDate();
  const noon = new Date(`${date}T12:00:00+08:00`);
  // Convert Sunday=0 to Monday=0.
  const mondayOffset = (noon.getUTCDay() + 6) % 7;
  const startDate = shiftDateString(date, -mondayOffset);
  const endDateExclusive = shiftDateString(startDate, 7);
  const endDateInclusive = shiftDateString(startDate, 6);
  return {
    period: 'week',
    date: startDate,
    startDate,
    endDate: endDateInclusive,
    start: new Date(`${startDate}T00:00:00+08:00`),
    end: new Date(`${endDateExclusive}T00:00:00+08:00`)
  };
}

export function monthBounds(dateString) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(dateString) ? dateString : shanghaiDate();
  const [year, month] = date.split('-').map(Number);
  const startDate = `${year}-${String(month).padStart(2, '0')}-01`;
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const endExclusiveDate = `${nextYear}-${String(nextMonth).padStart(2, '0')}-01`;
  const endDateInclusive = shiftDateString(endExclusiveDate, -1);
  return {
    period: 'month',
    date: startDate,
    startDate,
    endDate: endDateInclusive,
    start: new Date(`${startDate}T00:00:00+08:00`),
    end: new Date(`${endExclusiveDate}T00:00:00+08:00`)
  };
}

export function periodBounds(period, dateString) {
  if (period === 'week') return weekBounds(dateString);
  if (period === 'month') return monthBounds(dateString);
  return { period: 'day', ...dayBounds(dateString), endDate: dayBounds(dateString).date };
}

export function formatMinutes(minutes) {
  const total = Math.max(0, Math.round(Number(minutes) || 0));
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (hours && rest) return `${hours} 小时 ${rest} 分`;
  if (hours) return `${hours} 小时`;
  return `${rest} 分钟`;
}

export function parseDateParam(value) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return shanghaiDate();
}
