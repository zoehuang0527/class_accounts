import { dateInTaipei } from './homepage.js';

export const legacyTerm = 'legacy';
export const blankCalendar = {active: legacyTerm, terms: []};

export function termContext(calendar, requested) {
  const active = calendar.active;
  const id = requested === legacyTerm || calendar.terms.some(term => term.id === requested) ? requested : active;
  const first = calendar.terms[0];
  return {
    ...(calendar.terms.find(term => term.id === id) || {id: legacyTerm, label: '切換前的資料', before: first?.start}),
    writable: id === active,
  };
}

export function termPath(term, ...parts) {
  return !term || term === legacyTerm ? parts : ['schoolTerms', term, ...parts];
}

export function dateInTerm(date, term) {
  return Boolean(date && (!term?.start || date >= term.start) &&
    (!term?.end || date <= term.end) && (!term?.before || date < term.before));
}

export function termButtons(host, calendar, current, linkFor) {
  host.replaceChildren();
  if (!calendar.terms.length) return;
  const label = document.createElement('label');
  const select = document.createElement('select');
  label.className = 'school-term-selector';
  label.append('學期 ', select);
  const terms = [...calendar.terms].reverse().concat(termContext(calendar, legacyTerm));
  select.replaceChildren(...terms.map(term =>
    new Option(term.label + (term.id === calendar.active ? '（目前學期）' : ''), term.id)));
  select.value = current.id;
  select.onchange = () => location.assign(linkFor(select.value));
  host.append(label);
  if (!current.writable) {
    const status = document.createElement('span');
    status.textContent = '歷史學期 · 僅供查閱';
    status.className = 'school-term-history';
    host.append(status);
  }
}

export let platformTerm = termContext(blankCalendar);

export function configurePlatformTerm(term) {
  platformTerm = term;
}

export function nextSchoolTerm(values, calendar, today = dateInTaipei()) {
  const label = String(values.get('label') || '').trim();
  const start = String(values.get('start') || '');
  const end = String(values.get('end') || '');
  const validDate = date => /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
  if (!label || label.length > 60 || !validDate(start) || !validDate(end) || start > end ||
      today < start || today > end || (calendar.terms.at(-1)?.end || '') >= start) {
    throw new Error('請輸入包含今天的有效學期期間，且不得與前一學期重疊。');
  }
  return {id: start + '_' + end, label, start, end};
}

export function termUrl(path, term) {
  const url = new URL(path, location.origin);
  if (term) url.searchParams.set('term', term);
  else url.searchParams.delete('term');
  return url.pathname + url.search;
}
