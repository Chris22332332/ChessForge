const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

export function localDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function dayNumber(key) {
  if (typeof key !== 'string' || !DATE_KEY.test(key)) return NaN;
  const [year, month, day] = key.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return NaN;
  return Math.floor(date.getTime() / 86400000);
}

export function summarizeDailyActivity(dayCounts = {}, today = localDateKey()) {
  const activeDays = Object.entries(dayCounts || {})
    .filter(([key, count]) => Number.isFinite(dayNumber(key)) && Number(count) > 0)
    .map(([key]) => ({ key, day: dayNumber(key) }))
    .sort((a, b) => a.day - b.day);

  if (!activeDays.length) return { currentStreak: 0, bestStreak: 0, lastActiveDate: '' };

  let bestStreak = 1;
  let run = 1;
  for (let i = 1; i < activeDays.length; i++) {
    run = activeDays[i].day - activeDays[i - 1].day === 1 ? run + 1 : 1;
    bestStreak = Math.max(bestStreak, run);
  }

  const latest = activeDays.at(-1);
  const todayNumber = dayNumber(today);
  let currentStreak = 0;
  if (Number.isFinite(todayNumber) && todayNumber - latest.day >= 0 && todayNumber - latest.day <= 1) {
    currentStreak = 1;
    for (let i = activeDays.length - 1; i > 0; i--) {
      if (activeDays[i].day - activeDays[i - 1].day !== 1) break;
      currentStreak++;
    }
  }
  return { currentStreak, bestStreak, lastActiveDate: latest.key };
}

export function recordDailyActivity(dayCounts = {}, today = localDateKey()) {
  const nextCounts = { ...(dayCounts || {}) };
  nextCounts[today] = Math.max(0, Number(nextCounts[today]) || 0) + 1;
  return { dayCounts: nextCounts, ...summarizeDailyActivity(nextCounts, today) };
}

export function getDailyPuzzleIndex(count, dateKey = localDateKey()) {
  const total = Math.floor(Number(count));
  const day = dayNumber(dateKey);
  if (!Number.isFinite(total) || total < 1 || !Number.isFinite(day)) return 0;
  return ((day % total) + total) % total;
}
