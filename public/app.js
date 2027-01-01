import { canUseFeature, features, personal, platformPath, portalPath, requiresBinding } from './platforms.js';
import { mountBatchPublisher, publicationStatus } from './batch-publish.js';
import { dateInTaipei, homepageEntries } from './homepage.js';
import { mountArchivedSemester, mountFamilySemester, mountSemesterEditor } from './semester-ui.js';
import { blankCalendar, legacyTerm, nextSchoolTerm, termButtons, termContext, termUrl } from './school-terms.js';

const personalFeatures = features.filter(([id]) => personal(id));
const portalFeatures = () => demoMode ? features.filter(([id]) => id !== 'semester') : features;
const roleNames = { guest: '訪客', parent: '家長', student: '學生', admin: '管理員' };
const statusNames = { pending: '待審核', approved: '已核准', rejected: '未通過', revoked: '已撤銷', archived: '已封存' };
const demoKey = 'class-accounts-demo-v2';
const classSize = 36;
const seatPattern = '[1-9]|[12][0-9]|3[0-6]';
const emptyPolicy = () => Object.fromEntries(['guest', 'parent', 'student'].map(role =>
  [role, Object.fromEntries(features.map(([id]) => [id, false]))]));
const previewPolicy = emptyPolicy();
previewPolicy.guest.contact = true;
previewPolicy.parent.contact = true;
previewPolicy.parent.messageboard = true;
previewPolicy.student.homework = true;
previewPolicy.student.messageboard = true;
const initialDemo = {
  applications: {},
  policy: previewPolicy,
  roster: Object.fromEntries(Array.from({length: classSize}, (_, index) => {
    const seat = String(index + 1);
    return ['seat-' + seat, {name: ['李小明', '陳小華'][index] || '', seat}];
  })),
  records: {
    'seat-1': {score: '國語小考：92 分', homework: '數學習作：已繳交', attendance: '本週全勤', award: '閱讀任務：1 點'},
    'seat-2': {score: '國語小考：86 分', homework: '數學習作：尚未繳交', attendance: '週一遲到', award: '小組合作：2 點'},
  },
  posts: [{text: '這是試用留言。你可以用已核准且開通留言板權限的示範身分發文。'}],
};
const $ = id => document.getElementById(id);
const html = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));
let demo;
try { demo = JSON.parse(localStorage.getItem(demoKey)) || structuredClone(initialDemo); }
catch { demo = structuredClone(initialDemo); }
demo.roster ??= structuredClone(initialDemo.roster);
demo.records ??= structuredClone(initialDemo.records);
for (const [id] of personalFeatures) demo.policy.guest[id] = false;
let demoMode = false;
let demoRole = 'guest';
let live = { user: null, admin: false, ready: false, policy: emptyPolicy(), applications: {}, roster: {} };
let backend;
let closeSubscriptions = () => {};
let activeFeature;
let activeStudent;
let featureSubscription;
let semesterAccess;
let recordLoad = 0;
let editingApplication;
let policyReady = false;
const params = new URLSearchParams(location.search);
const pagePlatform = params.get('platform');
const requestedTerm = params.get('term');
let schoolCalendar = blankCalendar;
let calendarReady = false;
const activeSchoolTerm = () => termContext(schoolCalendar);
const selectedSchoolTerm = () => termContext(schoolCalendar, requestedTerm);
const usesSidebar = document.body.dataset.classNav === 'home';
const rosterPage = pagePlatform === 'roster';
if (!pagePlatform && location.hash === '#student-roster') location.replace(portalPath('roster'));
if (rosterPage) document.title = '學生名單｜班級權限中心';
const main = document.querySelector('main');
main.toggleAttribute('data-roster-page', rosterPage);
$('roster-page').hidden = !rosterPage;
let requestedPlatform = pagePlatform;
let routeNotice = false;
let homeScope;
const homeWatches = new Map();
const seenRecords = new Map();
const unavailable = Symbol('failed-home-read');
const demoPublishedAt = Date.now();
const eventTime = value => typeof value?.toMillis === 'function' ? value.toMillis() : Number(value || 0);
const dateLabel = value => value ? new Date(eventTime(value)).toLocaleString('zh-TW', {timeZone: 'Asia/Taipei'}) : '';
const seatNumbers = Array.from({length: classSize}, (_, index) => String(index + 1));
const studentAt = (roster, seat) => Object.entries(roster).find(([, student]) => student.name && student.seat === seat) || ['', undefined];
const seatCutoff = (state, seat) => eventTime(state.slots?.[seat]?.claimAfter || state.roster['seat-' + seat]?.resetAt);

function saveDemo() {
  try { localStorage.setItem(demoKey, JSON.stringify(demo)); }
  catch { notice('瀏覽器無法儲存示範操作。重新整理後會重置。'); }
}

function current() {
  if (demoMode) {
    return { ready: true, admin: demoRole === 'admin', policy: demo.policy, applications: demo.applications, roster: demo.roster,
      archives: demo.archives || [], reviews: demo.reviews || [], rosterEvents: demo.rosterEvents || [], slots: demo.slots || {},
      user: ['parent', 'student'].includes(demoRole) ? { uid: demoRole, email: 'demo@example.invalid' } : null };
  }
  return live;
}

function identity(state) {
  if (state.admin) return 'admin';
  return state.applications[state.user?.uid]?.role || (demoMode ? demoRole : 'guest');
}

function access(id, state = current()) {
  if (demoMode && id === 'semester') return false;
  return canUseFeature(id, {...state, application: state.applications[state.user?.uid]});
}

function notice(message) {
  $('notice').textContent = message;
  $('notice').hidden = !message;
}

function perform(button, action) {
  button.disabled = true;
  notice('');
  Promise.resolve().then(action).catch(error => {
    console.error(error.code || error.message);
    const messages = {
      'student-account-limit': '這位學生的該身分名額已滿。若要更換帳號，請先撤銷原帳號。',
      'seat-changed': '座號資料已更新，請重新選取學生後再操作。',
    };
    notice(messages[error.message] || '這個操作未完成，請重新整理後再試一次。');
  }).finally(() => { button.disabled = false; });
}

function updateRoleFields() {
  const parent = $('role-choice').value === 'parent';
  $('child-name-field').hidden = !parent;
  $('child-name').required = parent;
  $('child-name').disabled = !parent;
  $('seat-label').textContent = parent ? '孩子的座號' : '你的座號';
}

function renderApplication(state) {
  const section = $('application');
  const application = state.applications[state.user?.uid];
  section.hidden = !state.user || state.admin || !state.ready ||
    (application?.status === 'approved' && Boolean(application.studentId));
  if (section.hidden) { section.replaceChildren(); return; }
  if (application && editingApplication !== state.user.uid) {
    section.innerHTML = '<h2>申請狀態</h2><p>' + html(application.name) + ' · ' +
      roleNames[application.role] + (application.seat ? ' · 申請座號 ' + html(application.seat) + ' 號' : '') +
      ' · <strong>' + statusNames[application.status] + '</strong></p>' +
      (application.status === 'pending' ? '<p>管理員核准後，即可使用這個身分已開放的功能。</p>' :
        application.status === 'approved' && !application.studentId ? '<p>管理員確認並綁定學生後，即可查看個人紀錄。</p>' : '') +
      (application.status !== 'approved' ? '<button class="button secondary" id="resubmit">重新填寫申請</button>' : '');
    if ($('resubmit')) $('resubmit').onclick = () => { editingApplication = state.user.uid; render(); };
    return;
  }
  if ($('apply-form')?.dataset.uid === state.user.uid) return;
  section.innerHTML = '<h2>申請班級權限</h2><p>系統會依座號將申請送交管理員核對。核准後才能查看個人紀錄。</p>' +
    '<form id="apply-form" class="fields"><label>姓名<input name="name" required maxlength="60" placeholder="' +
    (demoMode ? '請輸入虛構姓名' : '請輸入姓名') + '"></label>' +
    '<label>身分<select id="role-choice" name="role" required><option value="">請選擇</option><option value="parent">家長</option><option value="student">學生</option></select></label>' +
    '<label id="child-name-field" hidden>孩子姓名<input id="child-name" name="childName" maxlength="60"></label>' +
    '<label><span id="seat-label">你的座號</span><input name="seat" inputmode="numeric" pattern="' + seatPattern +
    '" placeholder="1–36" maxlength="2" required></label>' +
    '<button class="button primary" type="submit">送出申請</button></form>';
  const form = $('apply-form');
  form.dataset.uid = state.user.uid;
  if (demoMode) $('role-choice').value = demoRole;
  $('role-choice').onchange = updateRoleFields;
  updateRoleFields();
  form.onsubmit = event => {
    event.preventDefault();
    const data = new FormData(form);
    const role = data.get('role');
    const name = data.get('name').trim();
    const childName = (data.get('childName') || '').trim();
    if (!name || (role === 'parent' && !childName)) { notice('請填寫姓名。'); return; }
    const application = { name, role, childName, seat: data.get('seat'), email: state.user.email, status: 'pending' };
    perform(event.submitter, async () => {
      if (demoMode) {
        application.createdAt = Date.now();
        demo.applications[state.user.uid] = application;
        saveDemo();
      } else {
        await backend.apply(state.user.uid, application, editingApplication === state.user.uid);
      }
      editingApplication = undefined;
      render();
      notice('已送出申請，等待管理員審核。');
    });
  };
}

function rosterOptions(roster) {
  return Object.entries(roster).filter(([, student]) => student.name)
    .sort(([, a], [, b]) => Number(a.seat) - Number(b.seat)).map(([id, student]) =>
      '<option value="' + html(id) + '">' + html(student.seat) + ' 號 · ' + html(student.name) + '</option>').join('');
}

function reviewMarkup(application, uid, roster, occupancy) {
  const child = application.role === 'parent' ? ' · 孩子 ' + html(application.childName) : '';
  const claimedName = application.role === 'parent' ? application.childName : application.name;
  const [candidateId, candidate] = studentAt(roster, application.seat);
  const student = roster[application.studentId];
  const resetTime = Math.max(seatCutoff(current(), application.seat), eventTime(student?.resetAt));
  const stale = application.status !== 'approved' && resetTime > 0 && eventTime(application.createdAt) <= resetTime;
  let match = '';
  if (application.seat) {
    match = '申請座號 ' + html(application.seat) + ' 號';
    if (candidate?.name) {
      match += ' · 名冊 ' + html(candidate.name);
      if (candidate.name !== claimedName) match += ' · 姓名不同，請核對';
    } else {
      match += ' · 請先在名冊登錄這個座號的姓名';
    }
  }
  const binding = student && application.status === 'approved' ? ' · 已綁定 ' + html(student.seat) + ' 號 ' + html(student.name) : '';
  const seats = occupancy[application.studentId || candidateId] || {student: 0, parent: 0};
  const closed = application.status === 'archived' || stale;
  const actions = application.status === 'approved' ? [['approved', '更新綁定'], ['revoked', '撤銷權限']] :
    application.status === 'pending' ? [['approved', '核准'], ['rejected', '不核准']] : [['approved', '核准']];
  return '<li><strong>' + html(application.name) + ' · ' + roleNames[application.role] + '</strong>' +
    '<small>' + html(application.email) + child + ' · ' + statusNames[application.status] + binding + '</small>' +
    (closed ? '<p class="claim-details">此申請所屬的學生已封存，請由申請人重新送出。</p>' :
      (match ? '<p class="claim-details">' + match + ' · 學生 ' + seats.student + '/1、家長 ' + seats.parent + '/2</p>' : '')) +
    (closed ? '' : '<label class="binding">綁定學生<select data-binding><option value="">請選擇已核對的學生</option>' +
    rosterOptions(roster) + '</select></label>' +
    '<div class="review-actions">' + actions.map(([status, label]) =>
      '<button class="button secondary" data-uid="' + html(uid) + '" data-status="' + status + '">' + label + '</button>').join('') +
    '</div>') + '</li>';
}

function renderManagement(state) {
  const section = $('management');
  section.hidden = !state.admin || !state.ready || (!demoMode && !calendarReady);
  if (section.hidden) { section.replaceChildren(); return; }
  if (!$('permission-form')) {
    section.innerHTML = '<h2 id="review-heading" tabindex="-1">申請審核</h2><p>系統依座號帶入名冊。請確認申請人和學生的關係後再核准。每位學生限 1 個學生帳號、2 個家長帳號。</p>' +
      '<div class="fields review-filters"><label>搜尋申請<input id="review-search" type="search" placeholder="姓名、座號或 Google 帳號"></label>' +
      '<label>審核狀態<select id="review-status"><option value="">所有狀態</option>' +
      Object.entries(statusNames).map(([key, label]) => '<option value="' + key + '">' + label + '</option>').join('') +
      '</select></label></div><p id="review-count" role="status"></p><ul class="review-list" id="reviews"></ul>' +
      '<h2>各身分的觀看權限</h2><p>勾選後儲存。個人紀錄與學期總結只對核准且已綁定的家長與學生開放。</p>' +
      '<form id="permission-form"><div class="table-wrap"><table><thead><tr><th scope="col">功能</th>' +
      ['guest', 'parent', 'student'].map(role => '<th scope="col">' + roleNames[role] + '</th>').join('') +
      '</tr></thead><tbody>' + portalFeatures().map(([id, label]) => '<tr><th scope="row">' + label + '</th>' +
        ['guest', 'parent', 'student'].map(role => '<td><input type="checkbox" name="' + role + '-' + id +
          '" aria-label="' + roleNames[role] + '可以查看' + label + '"' +
          (role === 'guest' && (requiresBinding(id) || id === 'messageboard') ? ' disabled' : '') + '></td>').join('') + '</tr>').join('') +
      '</tbody></table></div><button class="button primary" type="submit">儲存權限</button></form>';
    const form = $('permission-form');
    form.onchange = () => { form.dataset.dirty = 'true'; };
    form.onsubmit = event => {
      event.preventDefault();
      const policy = emptyPolicy();
      for (const [role, rules] of Object.entries(policy)) {
        for (const id of Object.keys(rules)) {
          const field = form.elements[role + '-' + id];
          rules[id] = Boolean(field && !field.disabled && field.checked);
        }
      }
      perform(event.submitter, async () => {
        if (demoMode) {
          demo.policy = policy;
          saveDemo();
        } else await backend.savePolicy(policy);
        delete form.dataset.dirty;
        render();
        notice('已儲存觀看權限。');
      });
    };
    $('review-search').oninput = $('review-status').onchange = render;
  }
  const query = $('review-search').value.trim().normalize('NFKC').toLowerCase().replace(/\s*號$/, '');
  const statusFilter = $('review-status').value;
  const occupancy = {};
  for (const application of Object.values(state.applications)) {
    if (application.status === 'approved' && application.studentId) {
      (occupancy[application.studentId] ??= {student: 0, parent: 0})[application.role]++;
    }
  }
  const reviews = Object.entries(state.applications).filter(([, application]) => {
    const {name, email, childName, seat, status, studentId} = application;
    return (!statusFilter || status === statusFilter) && (!query ||
      [name, email, childName, state.roster[studentId]?.name].some(value => value?.normalize('NFKC').toLowerCase().includes(query)) ||
      [seat, state.roster[studentId]?.seat].includes(query));
  }).sort(([, a], [, b]) => Number(b.status === 'pending') - Number(a.status === 'pending'));
  $('review-count').textContent = '顯示 ' + reviews.length + ' 筆申請';
  const reviewList = $('reviews');
  const selections = Object.fromEntries([...reviewList.querySelectorAll('li:has([data-binding])')].map(item =>
    [item.querySelector('[data-uid]').dataset.uid, item.querySelector('[data-binding]').value]));
  reviewList.innerHTML = reviews.length ? reviews.map(([uid, application]) =>
    reviewMarkup(application, uid, state.roster, occupancy)).join('') : '<li>沒有符合的申請。</li>';
  for (const item of reviewList.querySelectorAll('li:has([data-binding])')) {
    const uid = item.querySelector('[data-uid]').dataset.uid;
    const application = state.applications[uid];
    const [candidateId] = studentAt(state.roster, application.seat);
    item.querySelector('[data-binding]').value = selections[uid] || application.studentId ||
      (state.roster[candidateId]?.name ? candidateId : '');
  }
  $('reviews').onclick = event => {
    const button = event.target.closest('button[data-uid]');
    if (!button) return;
    const {uid, status} = button.dataset;
    const fields = {status};
    if (status === 'approved') {
      fields.studentId = button.closest('li').querySelector('[data-binding]').value;
      if (!fields.studentId) { notice('請先選擇要綁定的學生。'); return; }
    }
    perform(button, async () => {
      if (demoMode) {
        const application = demo.applications[uid];
        const used = Object.entries(demo.applications).filter(([id, entry]) =>
          id !== uid && entry.role === application.role && entry.status === 'approved' &&
          entry.studentId === fields.studentId).length;
        if (fields.studentId && used >= (application.role === 'student' ? 1 : 2)) throw new Error('student-account-limit');
        (demo.reviews ??= []).unshift({name: application.name, before: application.status, after: status,
          previousStudent: application.studentId, studentId: fields.studentId || application.studentId, at: Date.now(), actor: '示範管理員'});
        Object.assign(demo.applications[uid], fields);
        saveDemo();
        render();
      } else await backend.review(uid, fields);
      notice('已更新審核結果。');
    });
  };
  const form = $('permission-form');
  if (!form.dataset.dirty) {
    for (const [role, rules] of Object.entries(state.policy)) {
      for (const [id] of portalFeatures()) {
        const field = form.elements[role + '-' + id];
        field.checked = !field.disabled && rules[id] === true;
      }
    }
  }
  if (demoMode) renderRoster(state, section);
  else if (!pagePlatform) renderSchoolTermManager(section);
  renderRecords(state);
  if (!demoMode && (!usesSidebar || pagePlatform === 'semester') && !$('semester-tools')) {
    mountSemesterEditor(section, backend.semesters, current, dateLabel);
  }
  if (demoMode) renderArchives(state, section);
  renderHistory(state, section, 'review');
}

function renderSchoolTermManager(section) {
  if ($('open-term-form')) return;
  const term = activeSchoolTerm();
  section.insertAdjacentHTML('afterbegin',
    '<section id="school-term-manager" aria-labelledby="school-term-title"><h2 id="school-term-title">學期管理</h2>' +
    '<p>目前學期：' + html(term.label) + (term.start ? '（' + term.start + ' 至 ' + term.end + '）' : '') + '</p>' +
    '<details><summary>開啟新學期</summary><p>保留名冊、帳號和綁定。作業、成績、出缺席與獎勵從新的學期開始，舊學期仍可查閱。</p>' +
    '<form id="open-term-form" class="fields"><label class="wide-field">新學期名稱<input name="label" maxlength="60" required></label>' +
    '<label>開始日期<input type="date" name="start" required></label><label>結束日期<input type="date" name="end" required></label>' +
    '<button class="button primary" type="submit">確認開啟新學期</button><p id="school-term-status" role="status"></p></form></details></section>');
  const form = $('open-term-form');
  form.elements.start.value = dateInTaipei();
  form.onsubmit = event => {
    event.preventDefault();
    const values = new FormData(form);
    const status = $('school-term-status');
    let next;
    try { next = nextSchoolTerm(values, schoolCalendar); }
    catch (error) { status.textContent = error.message; return; }
    if (!window.confirm('確定開啟「' + next.label + '」？目前學期將轉為歷史學期。')) return;
    const button = event.submitter;
    button.disabled = true;
    status.textContent = '正在開啟新學期…';
    backend.schoolTerms.open(values, schoolCalendar.active).then(() => location.assign('/')).catch(error => {
      status.textContent = error.code ? '無法開啟新學期，請重新整理後再試。' : error.message;
      button.disabled = false;
    });
  };
}

function demoPlatformDraft(studentId, feature) {
  const example = initialDemo.records[studentId]?.[feature];
  return example ? example + '\n示範更新' : '';
}

function renderRosterPage(state) {
  const content = $('roster-content');
  const status = $('roster-access');
  const editor = $('roster-editor');
  const rows = $('roster-rows');
  const history = $('roster-history');
  const canEdit = state.ready && state.admin && state.rosterLoaded;
  content.hidden = !canEdit;
  status.hidden = canEdit;
  if (!canEdit) {
    status.textContent = !state.ready || state.admin ? '正在載入學生名單…' :
      state.user ? '學生名單僅供管理員使用。' : '請使用管理員的 Google 帳號登入。';
    editor.replaceChildren();
    updateMarkup(rows, '');
    history.replaceChildren();
    return;
  }
  renderRoster(state, editor);
  updateMarkup(rows, seatNumbers.map(seat => {
    const [, student] = studentAt(state.roster, seat);
    const action = student ? '編輯' : '新增';
    return '<tr><th scope="row">' + seat + '</th><td>' + html(student?.name || '空位') +
      '</td><td><button type="button" class="button secondary" data-edit-seat="' + seat +
      '" aria-label="' + action + ' ' + seat + ' 號">' + action + '</button></td></tr>';
  }).join(''));
  rows.onclick = event => {
    const button = event.target.closest('button[data-edit-seat]');
    if (!button) return;
    const form = $('roster-form');
    form.elements.seat.value = button.dataset.editSeat;
    form.elements.seat.onchange();
    form.elements.name.focus();
  };
  renderArchives(state, history);
  renderHistory(state, history, 'roster');
}

function renderRoster(state, section) {
  if (!$('roster-form')) {
    section.insertAdjacentHTML('beforeend',
      '<h2>編輯名冊</h2><p id="roster-progress"></p>' +
      '<p>同一位學生的姓名可直接更正。換人或換班時，請先封存原學生，再為該座號登錄新姓名。</p>' +
      '<form id="roster-form" class="fields"><label>座號<select name="seat" required></select></label>' +
      '<label>學生姓名<input name="name" required maxlength="60"></label>' +
      '<div class="review-actions"><button class="button primary" type="submit">儲存姓名</button>' +
      '<button class="button secondary" id="archive-student" type="button" hidden>封存學生並清空座號</button></div></form>' +
      '<form id="move-form" class="fields" hidden><label>移到座號<select name="target" required></select></label>' +
      '<button class="button secondary" type="submit">更換座號</button></form>');
    const rosterForm = $('roster-form');
    rosterForm.elements.seat.onchange = () => {
      delete rosterForm.dataset.seatRevision;
      renderRoster(current(), section);
    };
    rosterForm.onsubmit = event => {
      event.preventDefault();
      const fields = new FormData(rosterForm);
      const name = fields.get('name').trim();
      const seat = fields.get('seat');
      const [id, expected] = studentAt(current().roster, seat);
      if (!name || !seat) { notice('請選擇座號並填寫學生姓名。'); return; }
      perform(event.submitter, async () => {
        if (demoMode) {
          if (expected && expected.name !== name) {
            (demo.rosterEvents ??= []).unshift({studentId: id, before: expected.name, after: name, actor: '示範管理員', at: Date.now()});
          }
          demo.roster[id || 'student-' + crypto.randomUUID()] = {...expected, name, seat};
          saveDemo();
          render();
        } else await backend.nameStudent(seat, name, id, expected);
        notice('已儲存 ' + seat + ' 號的姓名。');
      });
    };
    $('archive-student').onclick = event => {
      const [id, expected] = studentAt(current().roster, rosterForm.elements.seat.value);
      if (!expected?.name || !window.confirm('封存 ' + expected.seat + ' 號 ' + expected.name +
        '？個人紀錄、目前綁定和職務會移出現行班級，座號將清空。')) return;
      perform(event.currentTarget, async () => {
        if (demoMode) {
          const archiveId = crypto.randomUUID();
          const archives = demo.archives ??= [];
          const applications = Object.fromEntries(Object.entries(demo.applications)
            .filter(([, entry]) => (!expected.resetAt || eventTime(entry.createdAt) > eventTime(expected.resetAt)) &&
              (entry.studentId ? entry.studentId === id : entry.seat === expected.seat)));
          archives.unshift({id: archiveId, studentId: id, seat: expected.seat, name: expected.name,
            records: Object.fromEntries(Object.entries(demo.records[id] || {}).map(([feature, text]) => [feature, {text}])),
            applications: structuredClone(applications), assignments: {}, actor: '示範管理員', at: Date.now()});
          for (const entry of Object.values(applications)) {
            if (entry.status === 'approved') Object.assign(entry, {status: 'archived', archiveId});
          }
          delete demo.records[id];
          demo.roster[id] = {...expected, name: '', archiveId, resetAt: archives[0].at};
          (demo.slots ??= {})[expected.seat] = {claimAfter: archives[0].at};
          saveDemo();
          render();
        } else await backend.archiveStudent(id, expected, personalFeatures.map(([key]) => key));
        notice('已封存學生並清空 ' + expected.seat + ' 號。');
      });
    };
    $('move-form').onsubmit = event => {
      event.preventDefault();
      const state = current();
      const from = rosterForm.elements.seat.value;
      const to = event.currentTarget.elements.target.value;
      const [id, source] = studentAt(state.roster, from);
      const [other, destination] = studentAt(state.roster, to);
      if (!id || !to || from === to) return;
      if (!window.confirm(destination ? '交換 ' + source.name + ' 與 ' + destination.name + ' 的座號？' :
        '將 ' + source.name + ' 移到 ' + to + ' 號？')) return;
      perform(event.submitter, async () => {
        if (demoMode) {
          demo.roster[id].seat = to;
          if (other) demo.roster[other].seat = from;
          const slots = demo.slots ??= {};
          slots[from] = slots[to] = {claimAfter: Date.now()};
          (demo.rosterEvents ??= []).unshift({kind: 'move', studentId: id, before: from, after: to, actor: '示範管理員', at: Date.now()});
          saveDemo();
          render();
        } else await backend.moveStudent(id, from, to, other);
        notice('已更換座號。學生帳號及資料沿用。');
      });
    };
  }
  const rosterForm = $('roster-form');
  const seats = rosterForm.elements.seat;
  const previousSeat = seats.value;
  const seatOptions = skip => seatNumbers.filter(seat => seat !== skip).map(seat =>
    '<option value="' + seat + '">' + seat + ' 號 · ' + html(studentAt(state.roster, seat)[1]?.name || '空位') + '</option>').join('');
  seats.innerHTML = '<option value="">選擇座號</option>' + seatOptions('');
  if (seatNumbers.includes(previousSeat)) seats.value = previousSeat;
  const [id, student] = studentAt(state.roster, seats.value);
  const revision = JSON.stringify([seats.value, id, student?.name]);
  if (rosterForm.dataset.seatRevision !== revision) {
    rosterForm.dataset.seatRevision = revision;
    rosterForm.elements.name.value = student?.name || '';
  }
  $('archive-student').hidden = !student?.name;
  const move = $('move-form');
  move.hidden = !student;
  const target = move.elements.target.value;
  move.elements.target.innerHTML = '<option value="">選擇新座號</option>' + seatOptions(seats.value);
  if (target !== seats.value) move.elements.target.value = target;
  const named = Object.values(state.roster).filter(student => student.name).length;
  $('roster-progress').textContent = '已登錄 ' + named + ' / ' + classSize + ' 位學生的姓名。';
}

function renderRecords(state) {
  if (!$('record-form')) {
    $('management').insertAdjacentHTML('beforeend',
      '<h2 class="section-title" id="record-heading">發布個人紀錄</h2><p>這裡儲存的紀錄會提供給已核准、已綁定且有該功能權限的帳號。</p>' +
      '<form id="record-form" class="fields"><label>學生<select name="student" id="record-student" required></select></label>' +
      '<label>功能<select name="feature">' + personalFeatures.map(([id, label]) =>
        '<option value="' + id + '">' + label + '</option>').join('') + '</select></label>' +
      '<label class="wide-field">紀錄內容<textarea name="text" rows="5" maxlength="6000" required disabled></textarea></label>' +
      '<div class="review-actions"><button class="button primary" name="save" type="submit" disabled>儲存紀錄</button>' +
      '<button class="button secondary" name="draft" type="button" hidden>從平台帶入草稿</button>' +
      '<button class="button secondary" name="remove" type="button" hidden>撤下紀錄</button></div>' +
      '<div id="record-status" role="status"></div></form>');
    const form = $('record-form');
    const {student, feature, text, save, remove, draft} = form.elements;
    const status = $('record-status');
    let publishedText = '';
    let platformDraft = '';

    function showPublicationStatus() {
      const edited = text.value.trim() !== publishedText.trim() ? text.value : '';
      status.textContent = publicationStatus(edited || platformDraft, publishedText).label;
    }

    async function loadRecord() {
      const request = ++recordLoad;
      const id = student.value;
      const key = feature.value;
      const source = current().roster[id];
      publishedText = platformDraft = '';
      form.dataset.archive = current().roster[id]?.archiveId || '';
      text.value = '';
      text.disabled = save.disabled = true;
      remove.hidden = true;
      draft.hidden = true;
      status.textContent = id ? '載入紀錄中…' : '';
      if (!id) return;
      try {
        const value = demoMode ? demo.records[id]?.[key] || '' : await backend.readRecord(id, key, schoolCalendar.active);
        if (request !== recordLoad || !form.isConnected) return;
        publishedText = text.value = value;
        text.disabled = save.disabled = false;
        remove.hidden = !value;
        draft.hidden = demoMode;
        showPublicationStatus();
      } catch {
        if (request === recordLoad && form.isConnected) status.textContent = '無法載入，請重新選擇學生。';
        return;
      }
      if (key !== 'attendance' || !source) return;
      try {
        const value = demoMode ? demoPlatformDraft(id, key) : await backend.readDraft(key, {...source, id}, activeSchoolTerm());
        if (request !== recordLoad || !form.isConnected) return;
        platformDraft = value || '';
        showPublicationStatus();
      } catch {
        if (request === recordLoad && form.isConnected && text.value === publishedText) {
          status.textContent = '無法比對平台草稿，請重新選擇學生。';
        }
      }
    }
    student.onchange = feature.onchange = loadRecord;
    text.oninput = showPublicationStatus;
    draft.onclick = () => {
      const request = recordLoad;
      const source = current().roster[student.value];
      if (!source) return;
      perform(draft, async () => {
        const value = await backend.readDraft(feature.value, {...source, id: student.value}, activeSchoolTerm());
        if (request !== recordLoad || !form.isConnected) return;
        if (!value) { status.textContent = '平台沒有可帶入的個人資料。'; return; }
        if (text.value && !window.confirm('以平台草稿取代目前編輯欄內容？已發布紀錄會保留到你按下儲存。')) return;
        platformDraft = text.value = value;
        showPublicationStatus();
      });
    };
    form.onsubmit = event => {
      event.preventDefault();
      const [id, key, value] = [student.value, feature.value, text.value.trim()];
      if (!id || !value) { status.textContent = '請填寫紀錄內容。'; return; }
      perform(save, async () => {
        if (demoMode) {
          (demo.records[id] ??= {})[key] = value;
          saveDemo();
        } else await backend.changeRecord(id, key, form.dataset.archive, value, undefined, schoolCalendar.active);
        if (student.value === id && feature.value === key) await loadRecord();
        notice('已發布個人紀錄。');
      });
    };
    remove.onclick = () => {
      const [id, key] = [student.value, feature.value];
      if (!id || !window.confirm('確定撤下這項個人紀錄？')) return;
      perform(remove, async () => {
        if (demoMode) {
          delete demo.records[id]?.[key];
          saveDemo();
        } else await backend.changeRecord(id, key, form.dataset.archive, undefined, undefined, schoolCalendar.active);
        if (student.value === id && feature.value === key) await loadRecord();
        notice('已撤下個人紀錄。');
      });
    };
    mountBatchPublisher($('management'), personalFeatures, async feature => {
      const students = Object.entries(current().roster).filter(([, student]) => student.name)
        .map(([id, student]) => ({...student, id})).sort((a, b) => Number(a.seat) - Number(b.seat));
      if (!demoMode) return backend.previewBatch(feature, students, activeSchoolTerm());
      return students.map(student => {
        const text = demo.records[student.id]?.[feature];
        return {student, draft: demoPlatformDraft(student.id, feature),
          published: text ? {text, updatedAt: demo.publishedAt?.[student.id]?.[feature]} : null};
      });
    }, async (feature, rows) => {
      if (!demoMode) return backend.publishBatch(feature, rows, schoolCalendar.active);
      const results = rows.map(({student, draft, published}) => {
        if (!demo.roster[student.id]?.name || (demo.records[student.id]?.[feature] || '') !== (published?.text || '')) {
          return {id: student.id, error: 'record-changed'};
        }
        (demo.records[student.id] ??= {})[feature] = draft;
        ((demo.publishedAt ??= {})[student.id] ??= {})[feature] = Date.now();
        return {id: student.id};
      });
      saveDemo();
      return results;
    }, dateLabel, (key, id, value) => {
      if (student.value !== id || feature.value !== key || text.disabled) return;
      if (text.value === publishedText) text.value = value;
      publishedText = platformDraft = value;
      remove.hidden = false;
      showPublicationStatus();
    });
  }
  const select = $('record-student');
  const selected = select.value;
  select.innerHTML = '<option value="">請選擇學生</option>' + rosterOptions(state.roster);
  select.value = state.roster[selected]?.name ? selected : '';
  if (selected && (!select.value || ($('record-form').dataset.archive || '') !== (state.roster[selected]?.archiveId || ''))) {
    select.onchange();
  }
}

function renderList(id, items, rows, empty) {
  const list = $(id);
  const open = new Set([...list.querySelectorAll('details[open]')].map(item => item.dataset.id));
  list.innerHTML = items.length ? items.map(item => rows(item, open)).join('') : '<li>' + empty + '</li>';
}

function renderArchives(state, section) {
  if (!$('archives')) {
    section.insertAdjacentHTML('beforeend',
      '<h2 class="section-title">學生封存</h2><ul id="archives" class="review-list"></ul>');
  }
  const list = $('archives');
  if (list.archiveEntries === state.archives && list.childElementCount) return;
  list.archiveEntries = state.archives;
  const archives = state.archives || [];
  renderList('archives', archives, (entry, open) => {
    const accounts = Object.values(entry.applications).map(app => '<li>' + html(app.name) + ' · ' +
      roleNames[app.role] + ' · ' + html(app.email) + ' · ' + statusNames[app.status] + '</li>').join('');
    const records = personalFeatures.map(([id, label]) => entry.records[id] ?
      '<h3>' + label + '</h3><p class="record-content">' + html(entry.records[id].text) + '</p>' : '').join('');
    const roles = Object.values(entry.assignments);
    return '<li><details data-id="' + html(entry.id) + '"' + (open.has(entry.id) ? ' open' : '') + '><summary>' +
      html(entry.seat) + ' 號 · ' + html(entry.name) + ' · ' + html(dateLabel(entry.at)) + '</summary>' +
      '<p>封存人員 ' + html(entry.actor) + '</p>' + (records || '<p>無個人紀錄</p>') +
      '<h3>相關申請帳號</h3>' + (accounts ? '<ul>' + accounts + '</ul>' : '<p>無</p>') +
      '<h3>原職務</h3><p>' + (roles.length ? html(roles.join('、')) : '無') + '</p>' +
      (!demoMode && entry.studentId ? '<div data-archived-semester></div>' : '') + '</details></li>';
  }, '沒有封存紀錄。');
  for (const [index, row] of [...list.children].entries()) {
    const host = row.querySelector('[data-archived-semester]');
    if (host) mountArchivedSemester(host, backend.semesters, archives[index].studentId, dateLabel);
  }
}

function renderHistory(state, section, scope) {
  if (!$('history')) {
    section.insertAdjacentHTML('beforeend',
      '<h2 class="section-title">近期操作紀錄</h2><ul id="history" class="review-list"></ul>');
  }
  const reviews = (state.reviews || []).map(entry => ({...entry, kind: 'review'}));
  const rosterEvents = [
    ...(state.rosterEvents || []).map(entry => ({...entry, kind: 'name'})),
    ...(state.archives || []).map(entry => ({...entry, kind: 'archive'})),
  ];
  const history = (scope === 'roster' ? rosterEvents : demoMode ? [...reviews, ...rosterEvents] : reviews)
    .sort((a, b) => eventTime(b.at) - eventTime(a.at)).slice(0, 50);
  renderList('history', history, entry => {
    let message = entry.kind === 'archive' ? '封存 ' + entry.seat + ' 號 ' + entry.name :
      entry.kind === 'review' ? entry.name + ' · ' + statusNames[entry.before] + ' → ' + statusNames[entry.after] :
        (entry.kind === 'move' ? entry.before + ' 號 → ' + entry.after + ' 號' :
          entry.before + ' → ' + entry.after);
    if (entry.kind === 'review' && entry.previousStudent !== entry.studentId && entry.studentId) {
      const student = state.roster[entry.studentId];
      if (student?.name) message += ' · 綁定 ' + student.name;
    }
    return '<li>' + html(message) + '<small>' + html(dateLabel(entry.at)) + ' · ' + html(entry.actor) + '</small></li>';
  }, '沒有操作紀錄。');
}

function showRecord(value) {
  const content = $('feature-content');
  content.classList.add('record-content');
  content.textContent = value || '管理員尚未發布這項個人紀錄。';
}

function syncFamilySemester(state) {
  const allowed = personalFeatures.map(([id]) => id).filter(id => access(id, state));
  const signature = allowed.join(',');
  if (signature === semesterAccess) return;
  featureSubscription?.();
  semesterAccess = signature;
  featureSubscription = mountFamilySemester($('feature-content'), backend.semesters, activeStudent,
    id => allowed.includes(id), dateLabel);
}

function openFeature(id) {
  if (!access(id) || (!demoMode && personal(id) && !calendarReady)) return;
  $('feature-content').classList.remove('record-content');
  const state = current();
  const destination = platformPath(id, state.admin);
  const inlinePage = usesSidebar && !demoMode && !destination;
  if (inlinePage && id !== pagePlatform) {
    location.assign(portalPath(id));
    return;
  }
  if (state.admin && id === 'semester') {
    if (inlinePage) {
      activeFeature = id;
      main.dataset.featurePage = 'semester-admin';
      $('semester-tools').focus({preventScroll: true});
    } else {
      $('semester-tools').focus();
      $('semester-tools').scrollIntoView();
    }
    return;
  }
  if (destination && !demoMode) {
    window.location.assign(destination);
    return;
  }
  if (state.admin && personal(id)) {
    $('record-form').elements.feature.value = id;
    $('record-form').elements.feature.onchange();
    $('record-student').focus();
    return;
  }
  activeFeature = id;
  const [, label,, example] = features.find(([key]) => key === id);
  $('feature-title').textContent = label;
  if (id === 'semester') {
    activeStudent = state.applications[state.user.uid].studentId;
    syncFamilySemester(state);
  } else if (personal(id)) {
    activeStudent = state.applications[state.user.uid].studentId;
    if (demoMode) {
      const value = demo.records[activeStudent]?.[id];
      showRecord(value);
      if (value) setRecordSeen(state.user.uid, activeStudent, id, demo.publishedAt?.[activeStudent]?.[id] || demoPublishedAt);
      renderHome(state);
    }
    else {
      $('feature-content').textContent = '載入個人紀錄中…';
      const studentId = activeStudent;
      const term = selectedSchoolTerm();
      termButtons($('record-term-picker'), schoolCalendar, term, termId => termUrl(portalPath(id), termId));
      featureSubscription = backend.watchRecord(studentId, id, (value, updatedAt) => {
        if (activeFeature !== id || activeStudent !== studentId || current() !== state || !access(id)) return;
        showRecord(value);
        if (updatedAt) {
          setRecordSeen(state.user.uid, studentId, id, eventTime(updatedAt), term.id);
          renderHome(state);
        }
      }, reportReadError, term.id);
    }
  } else if (!demoMode) {
    $('feature-content').textContent = '載入班級內容…';
    featureSubscription = backend.watchShared(id, content => renderShared(id, content), reportReadError);
  } else if (id !== 'messageboard') {
    $('feature-content').textContent = '示範資料｜' + example;
  } else {
    $('feature-content').innerHTML = '<ul id="post-list" class="posts" aria-live="polite"></ul>' +
      '<form id="post-form" class="post-form"><label>留言<textarea name="text" rows="3" maxlength="400" required></textarea></label>' +
      '<button class="button primary" type="submit">發表留言</button><p id="post-status" role="status"></p></form>';
    $('post-form').onsubmit = event => {
      event.preventDefault();
      const form = event.currentTarget;
      const value = form.elements.text.value.trim();
      if (!value || !access('messageboard')) return;
      perform(event.submitter, async () => {
        if (demoMode) {
          demo.posts.unshift({text: value});
          saveDemo();
          renderPosts(demo.posts);
        } else await backend.addPost(value);
        form.reset();
        if ($('post-status')) $('post-status').textContent = '留言已發表。';
      });
    };
    if (demoMode) renderPosts(demo.posts);
    else {
      $('post-list').textContent = '載入留言中…';
      featureSubscription = backend.watchPosts(renderPosts, reportReadError);
    }
  }
  if (inlinePage) {
    main.dataset.featurePage = id;
    $('feature-dialog').show();
    $('feature-title').tabIndex = -1;
    $('feature-title').focus();
  } else $('feature-dialog').showModal();
}

function renderShared(id, content) {
  const panel = $('feature-content');
  if (id === 'contact') {
    const entries = content.sort((a, b) => String(a.eventDate || '').localeCompare(String(b.eventDate || '')));
    panel.innerHTML = entries.length ? '<ul class="posts">' + entries.map(entry =>
      '<li><strong>' + html(entry.title) + '</strong>' + (entry.eventDate ? ' · ' + html(entry.eventDate) : '') +
      (entry.detail ? '<div>' + html(entry.detail) + '</div>' : '') + '</li>').join('') + '</ul>' : '<p>目前沒有聯絡事項。</p>';
    return;
  }
  if (!content?.seats?.length) {
    panel.textContent = '管理員尚未發布座位表。';
    return;
  }
  const columns = content.columns;
  panel.innerHTML = '<p>講台</p><div class="table-wrap"><table aria-label="班級座位表"><tbody>' +
    Array.from({length: Math.ceil(content.seats.length / columns)}, (_, row) => '<tr>' +
      content.seats.slice(row * columns, (row + 1) * columns).map(seat =>
        '<td>' + (seat === null ? '空位' : html(seat) + ' 號') + '</td>').join('') + '</tr>').join('') +
    '</tbody></table></div>';
}

function renderPosts(posts) {
  const list = $('post-list');
  if (!list) return;
  list.replaceChildren(...(posts.length ? posts : [{text: '目前沒有留言。'}]).map(post => {
    const item = document.createElement('li');
    item.textContent = post.text;
    return item;
  }));
}

function recordSeenKey(uid, studentId, feature, term = legacyTerm) {
  return 'class-accounts-seen:' + JSON.stringify(term === legacyTerm ? [uid, studentId, feature] : [uid, studentId, feature, term]);
}

function recordSeen(uid, studentId, feature, term) {
  const key = recordSeenKey(uid, studentId, feature, term);
  if (!seenRecords.has(key)) {
    try { seenRecords.set(key, Number(localStorage.getItem(key)) || 0); }
    catch { return 0; }
  }
  return seenRecords.get(key);
}

function setRecordSeen(uid, studentId, feature, time, term) {
  if (time <= recordSeen(uid, studentId, feature, term)) return;
  const key = recordSeenKey(uid, studentId, feature, term);
  seenRecords.set(key, time);
  try { localStorage.setItem(key, String(time)); }
  catch { /* The current tab still tracks the last read time. */ }
}

function syncHomeWatches(state, me) {
  const id = me?.status === 'approved' ? me.studentId : '';
  const scope = [demoMode, state.ready, state.user?.uid, state.admin, id, schoolCalendar.active].join(':');
  const sources = new Map();
  if (backend && !demoMode && state.ready) {
    if (policyReady && access('contact', state)) {
      sources.set('contact', (next, fail) => backend.watchShared('contact', next, fail));
    }
    if (id && !state.admin) {
      sources.set('student', (next, fail) => backend.watchBoundStudent(id, next, fail));
      for (const [feature] of personalFeatures) {
        if (policyReady && calendarReady && access(feature, state)) {
          sources.set(feature, (next, fail) => backend.watchRecordTime(id, feature, next, fail, schoolCalendar.active));
        }
      }
    }
  }
  for (const [key, watch] of homeWatches) {
    if (scope !== homeScope || !sources.has(key)) {
      homeWatches.delete(key);
      watch.stop();
    }
  }
  homeScope = scope;
  for (const [key, subscribe] of sources) {
    if (homeWatches.has(key)) continue;
    const watch = {};
    homeWatches.set(key, watch);
    const receive = value => {
      if (homeWatches.get(key) !== watch) return;
      watch.value = value;
      renderHome(current());
    };
    watch.stop = subscribe(receive, () => receive(unavailable));
  }
}

function renderToday(state) {
  const panel = $('today-panel');
  panel.hidden = !state.ready || !access('contact', state);
  const target = $('today-content');
  if (panel.hidden) {
    updateMarkup(target, '');
    return;
  }
  const today = dateInTaipei();
  const entries = demoMode ? [
    {category: 'other', title: '週五請帶閱讀紀錄本（示範）', entryDate: today},
    {category: 'materials', title: '繳交校外教學回條（示範）', eventDate: today},
    {category: 'homework', title: '數學習作（示範）', eventDate: today},
  ] : homeWatches.get('contact')?.value;
  if (!entries || entries === unavailable) {
    updateMarkup(target, entries === unavailable ? '目前無法讀取聯絡簿。' : '正在讀取班級消息…');
    return;
  }
  const {upcoming, notices} = homepageEntries(entries, today, id => access(id, state));
  const markup = [
    ['未來一週', upcoming, '未來一週沒有已發布的到期事項。'],
    ['近期通知', notices, '這一週沒有新通知。'],
  ].map(([label, items, empty]) => '<section><h3>' + label + '</h3>' + (items.length ?
    '<ul>' + items.map(item => '<li><time datetime="' + html(item.date) + '">' +
      (item.date === today ? '今天' : html(item.date.slice(5).replace('-', '/'))) + '</time><span><small>' +
      item.label + '</small>' + html(item.title) + '</span></li>').join('') + '</ul>' : '<p>' + empty + '</p>') +
    '</section>').join('');
  updateMarkup(target, markup);
}

function updateMarkup(target, markup) {
  if (target.homeMarkup === markup) return;
  target.innerHTML = markup;
  target.homeMarkup = markup;
}

function updateText(target, text) {
  if (target.textContent !== text) target.textContent = text;
}

function renderHome(state) {
  const me = state.applications[state.user?.uid];
  updateText($('welcome'), !state.ready ? '正在確認帳號與觀看權限…' : state.admin ? '從這裡前往各項班級功能與管理工作。' :
    !state.user ? '可直接查看公開功能。使用 Google 登入、填寫身分申請，通過審核後即可使用開放的功能。' :
    me?.status === 'approved' ? '可使用下方已開放的班級功能。' :
    me?.status === 'pending' ? '申請已送出，等待管理員審核。' :
    me ? '請查看下方的申請狀態。' : '已登入 Google，請填寫下方的身分申請。');
  const studentId = me?.status === 'approved' && !state.admin ? me.studentId : '';
  const student = studentId && (demoMode ? state.roster[studentId] : homeWatches.get('student')?.value);
  const bound = $('bound-student');
  bound.hidden = !studentId;
  updateText(bound, !studentId ? '' : student?.name ? '目前查看：' + student.name + '（' + student.seat + ' 號）' :
    student === unavailable ? '目前無法確認綁定的學生。' : '正在確認綁定的學生…');
  $('admin-shortcuts').hidden = !state.admin || !state.ready || (!demoMode && !calendarReady);
  $('term-shortcut').hidden = demoMode;
  const pending = Object.values(state.applications).filter(application => application.status === 'pending').length;
  $('pending-applications').textContent = '待審核申請' + (state.admin && state.ready ? '（' + pending + '）' : '');
  renderToday(state);

  const available = portalFeatures().filter(([id]) => state.ready && access(id, state));
  $('jump-to-features').hidden = !available.length || $('today-panel').hidden;
  const empty = $('feature-empty');
  empty.hidden = available.length > 0;
  empty.textContent = !state.ready || (!demoMode && !policyReady && !state.admin) ? '正在確認可使用的功能…' :
    me?.status === 'pending' ? '審核通過後，開放的功能會顯示在這裡。' : '目前沒有開放給你使用的班級功能。';
  const grid = $('feature-grid');
  updateMarkup(grid, available.map(([id, label, description]) => {
    const hasFreshness = studentId && personal(id);
    if (usesSidebar) {
      return '<button class="feature-link" type="button" data-feature="' + id + '" aria-labelledby="label-' + id + '"' +
        (hasFreshness ? ' aria-describedby="freshness-' + id + '"' : '') + '>' +
        '<span id="label-' + id + '">' + label + '</span>' +
        (hasFreshness ? '<span class="record-freshness" id="freshness-' + id + '"></span>' : '') + '</button>';
    }
    const action = state.admin && requiresBinding(id) ? '管理' : '查看';
    return '<article class="feature card"><h3>' + label + '</h3><p class="feature-description">' + description + '</p>' +
      (hasFreshness ? '<div class="record-freshness" id="freshness-' + id + '"></div>' : '') +
      '<button class="button secondary" data-feature="' + id + '">' + action + label + '</button></article>';
  }).join(''));
  if (studentId) {
    for (const [id] of available) {
      const badge = $('freshness-' + id);
      if (!badge) continue;
      const timestamp = demoMode ? (demo.records[studentId]?.[id] ? demo.publishedAt?.[studentId]?.[id] || demoPublishedAt : null) :
        homeWatches.get(id)?.value;
      const time = timestamp && timestamp !== unavailable ? eventTime(timestamp) : 0;
      const isNew = time && recordSeen(state.user.uid, studentId, id, demoMode ? legacyTerm : schoolCalendar.active) < time;
      updateMarkup(badge, time ? (isNew ? '<span class="publication-badge">有新紀錄</span>' : '') +
        '<time datetime="' + new Date(time).toISOString() + '">發布於 ' + html(dateLabel(time)) + '</time>' :
        timestamp === unavailable ? '暫時無法確認發布狀態' : timestamp === null ? '尚未發布' : '正在確認發布狀態…');
    }
  }
  const locked = portalFeatures().filter(([id]) => !access(id, state));
  $('permission-details').hidden = !state.ready || (!demoMode && !policyReady) || !locked.length;
  updateMarkup($('unavailable-features'), locked.map(([, label]) => '<li>' + label + '</li>').join(''));
}

function render() {
  const state = current();
  if (activeFeature && (!access(activeFeature, state) ||
    (activeStudent && activeStudent !== state.applications[state.user?.uid]?.studentId))) closeFeature();
  if (activeFeature === 'semester' && !state.admin) syncFamilySemester(state);
  const me = state.applications[state.user?.uid];
  $('identity').textContent = roleNames[identity(state)] + (me ? ' · ' + statusNames[me.status] : '');
  $('account').hidden = demoMode || !backend;
  $('account').textContent = state.user ? '登出 Google' : '使用 Google 登入';
  $('account').classList.toggle('primary', !state.user);
  $('account').classList.toggle('secondary', Boolean(state.user));
  $('account').disabled = !state.ready;
  $('demo-controls').hidden = !demoMode;
  $('switch-mode').textContent = demoMode ? '返回 Google 登入試用' : '開啟免登入示範';
  for (const button of $('demo-controls').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.demo === demoRole));
  }
  if (rosterPage) {
    renderRosterPage(state);
    return;
  }
  renderApplication(state);
  renderManagement(state);
  syncHomeWatches(state, me);
  renderHome(state);
  if (requestedPlatform && !demoMode && state.ready && policyReady && calendarReady) {
    const id = requestedPlatform;
    const feature = features.find(([key]) => key === id);
    if (feature && access(id, state)) {
      requestedPlatform = undefined;
      openFeature(id);
    } else if (feature && !routeNotice) {
      routeNotice = true;
      notice(state.user ? feature[1] + '目前未對你的帳號開放。' :
        '請使用 Google 登入，查看是否有權限使用' + feature[1] + '。');
    }
  }
}

function closeFeature() {
  delete main.dataset.featurePage;
  activeFeature = undefined;
  activeStudent = undefined;
  semesterAccess = undefined;
  featureSubscription?.();
  featureSubscription = undefined;
  $('feature-content').replaceChildren();
  $('record-term-picker').replaceChildren();
  if ($('feature-dialog').open) $('feature-dialog').close();
}

function reportReadError(error) {
  console.error(error.code || error.message);
  closeFeature();
  if (!demoMode) notice('暫時無法讀取試用資料，請重新整理後再試一次。');
}

$('feature-dialog').addEventListener('close', () => {
  if (!$('feature-dialog').open) closeFeature();
});
$('feature-dialog').querySelector('.dialog-close').addEventListener('submit', event => {
  if (!main.dataset.featurePage) return;
  event.preventDefault();
  location.assign('/');
});
$('feature-grid').onclick = event => {
  const button = event.target.closest('button[data-feature]');
  if (button) openFeature(button.dataset.feature);
};
$('open-contact').onclick = () => openFeature('contact');
$('pending-applications').onclick = () => {
  $('review-search').value = '';
  $('review-status').value = 'pending';
  renderManagement(current());
};
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !rosterPage) renderHome(current());
});
$('account').onclick = event => perform(event.currentTarget, () =>
  live.user ? backend.signOut() : backend.signIn());
$('switch-mode').onclick = () => {
  closeFeature();
  editingApplication = undefined;
  demoMode = !demoMode;
  if (usesSidebar) document.body.toggleAttribute('data-sidebar-demo', demoMode);
  $('management').replaceChildren();
  $('application').replaceChildren();
  notice(demoMode ? '示範操作只儲存在這個瀏覽器。' : '');
  render();
};
$('demo-controls').onclick = event => {
  const role = event.target.closest('button[data-demo]')?.dataset.demo;
  if (!role || demoRole === role) return;
  closeFeature();
  editingApplication = undefined;
  demoRole = role;
  $('management').replaceChildren();
  $('application').replaceChildren();
  notice('');
  render();
};

render();
try {
  const { connect } = await import('./firebase-preview.js');
  backend = await connect();
  backend.schoolTerms.watch(calendar => {
    if (calendarReady && calendar.active !== schoolCalendar.active && !demoMode) {
      location.reload();
      return;
    }
    schoolCalendar = calendar;
    calendarReady = true;
    if (!demoMode) render();
  }, error => {
    reportReadError(error);
    notice('無法確認目前學期，請重新整理。');
  });
  backend.watchPolicy(policy => {
    policyReady = true;
    live.policy = policy || emptyPolicy();
    if (!demoMode) render();
  }, reportReadError);
  backend.watchUser(async user => {
    closeSubscriptions();
    editingApplication = undefined;
    if (!demoMode) {
      closeFeature();
      $('application').replaceChildren();
      $('management').replaceChildren();
    }
    live = { user, admin: false, ready: !user, policy: live.policy, applications: {}, roster: {} };
    const session = live;
    if (!demoMode) render();
    if (!user) return;
    try {
      session.admin = await backend.isAdmin(user.email);
      if (live !== session) return;
      const onApplications = applications => {
        session.applications = applications;
        session.ready = true;
        if (!demoMode) render();
      };
      if (session.admin) {
        const receive = key => value => {
          session[key] = value;
          if (!demoMode) render();
        };
        const stops = [
          backend.watchApplications(onApplications, reportReadError),
          backend.watchRoster(roster => {
            session.rosterLoaded = true;
            receive('roster')(roster);
          }, reportReadError),
          backend.watchSlots(receive('slots'), reportReadError),
          backend.watchArchives(receive('archives'), reportReadError),
          backend.watchReviews(receive('reviews'), reportReadError),
          backend.watchRosterEvents(receive('rosterEvents'), reportReadError),
        ];
        closeSubscriptions = () => stops.forEach(stop => stop());
      } else {
        closeSubscriptions = backend.watchApplication(user.uid, onApplications, reportReadError);
      }
    } catch (error) { reportReadError(error); }
  });
  render();
} catch (error) {
  console.error(error.code || error.message);
  if (!demoMode) notice('Google 登入暫時無法使用。仍可開啟免登入示範。');
}
