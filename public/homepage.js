const taipeiDate = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Taipei', dateStyle: 'short'});
const categories = {materials: '攜帶與繳交', homework: '作業', exam: '考試', other: '通知'};
const requiredAccess = {homework: 'homework', exam: 'score'};

export function dateInTaipei(now = Date.now()) {
  return taipeiDate.format(now);
}

function shiftDate(date, days) {
  const shifted = new Date(date + 'T00:00:00Z');
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}

export function homepageEntries(entries, today, canView) {
  const end = shiftDate(today, 7);
  const start = shiftDate(today, -7);
  const upcoming = [];
  const notices = [];
  if (!canView('contact')) return {upcoming, notices};
  for (const {category, title, entryDate, eventDate} of entries) {
    if (!title || !Object.hasOwn(categories, category)) continue;
    const feature = requiredAccess[category];
    if (feature && !canView(feature)) continue;
    if (eventDate && eventDate >= today && eventDate <= end) {
      upcoming.push({title, label: categories[category], date: eventDate});
    } else if (!eventDate && category === 'other' && entryDate >= start && entryDate <= today) {
      notices.push({title, label: categories[category], date: entryDate});
    }
  }
  upcoming.sort((a, b) => a.date.localeCompare(b.date));
  notices.sort((a, b) => b.date.localeCompare(a.date));
  return {upcoming: upcoming.slice(0, 4), notices: notices.slice(0, 3)};
}
