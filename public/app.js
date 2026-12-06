const features = [
  ['contact', '聯絡簿', '查看班級通知與聯絡事項。', '週五請帶閱讀紀錄本。'],
  ['score', '成績查詢', '查閱個人評量結果。', '國語小考：已完成。'],
  ['homework', '作業查詢', '查閱個人的作業繳交進度。'],
  ['messageboard', '留言板', '登入並獲准後查看與發表留言。'],
  ['attendance', '出缺席', '查看個人出缺席紀錄。', '本週出席紀錄：全勤。'],
  ['award', '班級獎勵', '查看個人獎勵紀錄。', '閱讀任務：獲得 1 點。'],
  ['chart', '座位表', '查看班級座位配置。', '範例座位：靠窗第一排。'],
  ['role', '班級職務', '查看班級分工與職務。', '本週圖書股長負責整理書架。'],
];
const personalFeatures = features.filter(([id]) => ['score', 'homework', 'attendance', 'award'].includes(id));
const personal = id => personalFeatures.some(([key]) => key === id);
const roleNames = { guest: '訪客', parent: '家長', student: '學生', admin: '管理員' };
const statusNames = { pending: '待審核', approved: '已核准', rejected: '未通過', revoked: '已撤銷' };
const demoKey = 'class-accounts-demo-v1';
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
  roster: {
    exampleA: {name: '李小明', seat: '1'},
    exampleB: {name: '陳小華', seat: '2'},
  },
  records: {
    exampleA: {score: '國語小考：92 分', homework: '數學習作：已繳交', attendance: '本週全勤', award: '閱讀任務：1 點'},
    exampleB: {score: '國語小考：86 分', homework: '數學習作：尚未繳交', attendance: '週一遲到', award: '小組合作：2 點'},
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
let recordLoad = 0;

function saveDemo() {
  try { localStorage.setItem(demoKey, JSON.stringify(demo)); }
  catch { notice('瀏覽器無法儲存示範操作。重新整理後會重置。'); }
}

function current() {
  if (demoMode) {
    return { ready: true, admin: demoRole === 'admin', policy: demo.policy, applications: demo.applications, roster: demo.roster,
      user: ['parent', 'student'].includes(demoRole) ? { uid: demoRole, email: 'demo@example.invalid' } : null };
  }
  return live;
}

function identity(state) {
  if (state.admin) return 'admin';
  return state.applications[state.user?.uid]?.role || (demoMode ? demoRole : 'guest');
}

function access(id, state = current()) {
  if (state.admin) return true;
  if (!state.user) return id !== 'messageboard' && !personal(id) && state.policy.guest[id] === true;
  const application = state.applications[state.user.uid];
  return application?.status === 'approved' && state.policy[application.role]?.[id] === true &&
    (!personal(id) || Boolean(application.studentId));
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
    notice('這個操作未完成，請重新整理後再試一次。');
  }).finally(() => { button.disabled = false; });
}

function updateRoleFields() {
  const parent = $('role-choice').value === 'parent';
  $('child-fields').hidden = !parent;
  $('child-name').required = parent;
  $('child-seat').required = parent;
  $('child-name').disabled = !parent;
  $('child-seat').disabled = !parent;
}

function renderApplication(state) {
  const section = $('application');
  section.hidden = !state.user || state.admin || !state.ready;
  if (section.hidden) { section.replaceChildren(); return; }
  const application = state.applications[state.user.uid];
  if (application) {
    section.innerHTML = '<h2>申請狀態</h2><p>' + html(application.name) + ' · ' +
      roleNames[application.role] + ' · <strong>' + statusNames[application.status] + '</strong></p>' +
      (application.status === 'pending' ? '<p>管理員核准後，即可使用這個身分已開放的功能。</p>' :
        application.status === 'approved' && !application.studentId ? '<p>管理員確認並綁定學生後，即可查看個人紀錄。</p>' : '');
    return;
  }
  if ($('apply-form')?.dataset.uid === state.user.uid) return;
  section.innerHTML = '<h2>申請班級權限</h2><p>送出後由管理員確認申請資料。</p>' +
    '<form id="apply-form" class="fields"><label>姓名<input name="name" required maxlength="60" placeholder="' +
    (demoMode ? '請輸入虛構姓名' : '請輸入姓名') + '"></label>' +
    '<label>身分<select id="role-choice" name="role" required><option value="">請選擇</option><option value="parent">家長</option><option value="student">學生</option></select></label>' +
    '<div id="child-fields" hidden><label>孩子姓名<input id="child-name" name="childName" maxlength="60"></label>' +
    '<label>孩子座號<input id="child-seat" name="seat" inputmode="numeric" pattern="[1-9][0-9]{0,2}" maxlength="3"></label></div>' +
    '<button class="button" type="submit">送出申請</button></form>';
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
    const application = { name, role, childName, seat: data.get('seat') || '', email: state.user.email, status: 'pending' };
    perform(event.submitter, async () => {
      if (demoMode) {
        demo.applications[state.user.uid] = application;
        saveDemo();
        render();
      } else {
        await backend.apply(state.user.uid, application);
      }
      notice('已送出申請，等待管理員審核。');
    });
  };
}

function rosterOptions(roster) {
  return Object.entries(roster).sort(([, a], [, b]) => Number(a.seat) - Number(b.seat)).map(([id, student]) =>
    '<option value="' + html(id) + '">' + html(student.seat) + ' 號 · ' + html(student.name) + '</option>').join('');
}

function reviewMarkup(application, uid, roster) {
  const child = application.role === 'parent' ? ' · 孩子 ' + html(application.childName) +
    ' · ' + html(application.seat) + ' 號' : '';
  const student = roster[application.studentId];
  const binding = student ? ' · 已綁定 ' + html(student.seat) + ' 號 ' + html(student.name) : '';
  const actions = application.status === 'approved' ? [['approved', '更新綁定'], ['revoked', '撤銷權限']] :
    application.status === 'pending' ? [['approved', '核准'], ['rejected', '不核准']] : [['approved', '核准']];
  return '<li><strong>' + html(application.name) + ' · ' + roleNames[application.role] + '</strong>' +
    '<small>' + html(application.email) + child + ' · ' + statusNames[application.status] + binding + '</small>' +
    '<label class="binding">綁定學生<select data-binding><option value="">請選擇已核對的學生</option>' +
    rosterOptions(roster) + '</select></label>' +
    '<div class="review-actions">' + actions.map(([status, label]) =>
      '<button class="button secondary" data-uid="' + html(uid) + '" data-status="' + status + '">' + label + '</button>').join('') +
    '</div></li>';
}

function renderManagement(state) {
  const section = $('management');
  section.hidden = !state.admin || !state.ready;
  if (section.hidden) { section.replaceChildren(); return; }
  const reviews = Object.entries(state.applications).sort(([, a], [, b]) =>
    Number(b.status === 'pending') - Number(a.status === 'pending'));
  if (!$('permission-form')) {
    section.innerHTML = '<h2>申請審核</h2><p>請先新增名冊，再核對申請人與學生的關係。核准時請選擇學生。</p>' +
      '<ul class="review-list" id="reviews"></ul>' +
      '<h2>各身分的觀看權限</h2><p>勾選後儲存。四項個人紀錄只對核准且已綁定的家長與學生開放。</p>' +
      '<form id="permission-form"><div class="table-wrap"><table><thead><tr><th scope="col">功能</th>' +
      ['guest', 'parent', 'student'].map(role => '<th scope="col">' + roleNames[role] + '</th>').join('') +
      '</tr></thead><tbody>' + features.map(([id, label]) => '<tr><th scope="row">' + label + '</th>' +
        ['guest', 'parent', 'student'].map(role => '<td><input type="checkbox" name="' + role + '-' + id +
          '" aria-label="' + roleNames[role] + '可以查看' + label + '"' +
          (role === 'guest' && (personal(id) || id === 'messageboard') ? ' disabled' : '') + '></td>').join('') + '</tr>').join('') +
      '</tbody></table></div><button class="button" type="submit">儲存權限</button></form>';
    const form = $('permission-form');
    form.onchange = () => { form.dataset.dirty = 'true'; };
    form.onsubmit = event => {
      event.preventDefault();
      const policy = emptyPolicy();
      for (const [role, rules] of Object.entries(policy)) {
        for (const id of Object.keys(rules)) {
          const field = form.elements[role + '-' + id];
          rules[id] = !field.disabled && field.checked;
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
  }
  const reviewList = $('reviews');
  const selections = Object.fromEntries([...reviewList.querySelectorAll('li:has([data-binding])')].map(item =>
    [item.querySelector('[data-uid]').dataset.uid, item.querySelector('[data-binding]').value]));
  reviewList.innerHTML = reviews.length ? reviews.map(([uid, application]) =>
    reviewMarkup(application, uid, state.roster)).join('') : '<li>目前沒有申請。</li>';
  for (const item of reviewList.querySelectorAll('li:has([data-binding])')) {
    const uid = item.querySelector('[data-uid]').dataset.uid;
    item.querySelector('[data-binding]').value = selections[uid] ?? state.applications[uid].studentId ?? '';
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
      for (const [id] of features) {
        const field = form.elements[role + '-' + id];
        field.checked = !field.disabled && rules[id] === true;
      }
    }
  }
  renderRecords(state);
}

function renderRecords(state) {
  if (!$('record-form')) {
    $('management').insertAdjacentHTML('beforeend',
      '<h2 class="section-title">學生名冊</h2>' +
      '<form id="roster-form" class="fields"><label>學生姓名<input name="name" required maxlength="60"></label>' +
      '<label>座號<input name="seat" required inputmode="numeric" maxlength="3" pattern="[1-9][0-9]{0,2}"></label>' +
      '<button class="button" type="submit">新增學生</button></form>' +
      '<h2 class="section-title" id="record-heading">發布個人紀錄</h2><p>這裡儲存的紀錄會提供給已核准、已綁定且有該功能權限的帳號。</p>' +
      '<form id="record-form" class="fields"><label>學生<select name="student" id="record-student" required></select></label>' +
      '<label>功能<select name="feature">' + personalFeatures.map(([id, label]) =>
        '<option value="' + id + '">' + label + '</option>').join('') + '</select></label>' +
      '<label class="wide-field">紀錄內容<textarea name="text" rows="5" maxlength="6000" required disabled></textarea></label>' +
      '<div class="review-actions"><button class="button" name="save" type="submit" disabled>儲存紀錄</button>' +
      '<button class="button secondary" name="remove" type="button" hidden>撤下紀錄</button></div>' +
      '<div id="record-status" role="status"></div></form>');
    const rosterForm = $('roster-form');
    rosterForm.onsubmit = event => {
      event.preventDefault();
      const fields = new FormData(rosterForm);
      const name = fields.get('name').trim();
      const seat = fields.get('seat');
      if (!name) { notice('請填寫學生姓名。'); return; }
      if (Object.values(current().roster).some(student => student.seat === seat)) {
        notice('名冊已有這個座號。請使用既有學生以保留申請綁定。');
        return;
      }
      perform(event.submitter, async () => {
        if (demoMode) {
          demo.roster['seat-' + seat] = {name, seat};
          saveDemo();
          render();
        } else await backend.addStudent({name, seat});
        rosterForm.reset();
        notice('已新增學生。');
      });
    };
    const form = $('record-form');
    const {student, feature, text, save, remove} = form.elements;
    const status = $('record-status');
    async function loadRecord() {
      const request = ++recordLoad;
      const id = student.value;
      text.value = '';
      text.disabled = save.disabled = true;
      remove.hidden = true;
      status.textContent = id ? '載入紀錄中…' : '';
      if (!id) return;
      try {
        const value = demoMode ? demo.records[id]?.[feature.value] || '' : await backend.readRecord(id, feature.value);
        if (request !== recordLoad || !form.isConnected) return;
        text.value = value;
        status.textContent = value ? '已發布' : '尚未發布';
        text.disabled = save.disabled = false;
        remove.hidden = !value;
      } catch (error) {
        if (request === recordLoad && form.isConnected) status.textContent = '無法載入，請重新選擇學生。';
      }
    }
    student.onchange = feature.onchange = loadRecord;
    form.onsubmit = event => {
      event.preventDefault();
      const [id, key, value] = [student.value, feature.value, text.value.trim()];
      if (!id || !value) { status.textContent = '請填寫紀錄內容。'; return; }
      perform(save, async () => {
        if (demoMode) {
          (demo.records[id] ??= {})[key] = value;
          saveDemo();
        } else await backend.saveRecord(id, key, value);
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
        } else await backend.removeRecord(id, key);
        if (student.value === id && feature.value === key) await loadRecord();
        notice('已撤下個人紀錄。');
      });
    };
  }
  const select = $('record-student');
  const selected = select.value;
  select.innerHTML = '<option value="">請選擇學生</option>' + rosterOptions(state.roster);
  select.value = selected;
}

function showRecord(value) {
  const content = $('feature-content');
  content.classList.add('record-content');
  content.textContent = value || '管理員尚未發布這項個人紀錄。';
}

function openFeature(id) {
  if (!access(id)) return;
  $('feature-content').classList.remove('record-content');
  const state = current();
  if (state.admin && personal(id)) {
    $('record-form').elements.feature.value = id;
    $('record-form').elements.feature.onchange();
    $('record-student').focus();
    return;
  }
  activeFeature = id;
  const [, label,, example] = features.find(([key]) => key === id);
  $('feature-title').textContent = label;
  if (personal(id)) {
    activeStudent = state.applications[state.user.uid].studentId;
    if (demoMode) showRecord(demo.records[activeStudent]?.[id]);
    else {
      $('feature-content').textContent = '載入個人紀錄中…';
      featureSubscription = backend.watchRecord(activeStudent, id, showRecord, reportReadError);
    }
  } else if (id !== 'messageboard') {
    $('feature-content').textContent = '示範資料｜' + example;
  } else {
    $('feature-content').innerHTML = '<ul id="post-list" class="posts" aria-live="polite"></ul>' +
      '<form id="post-form" class="post-form"><label>留言<textarea name="text" rows="3" maxlength="400" required></textarea></label>' +
      '<button class="button" type="submit">發表留言</button><p id="post-status" role="status"></p></form>';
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
  $('feature-dialog').showModal();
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

function render() {
  const state = current();
  if (activeFeature && (!access(activeFeature, state) ||
    (activeStudent && activeStudent !== state.applications[state.user?.uid]?.studentId))) closeFeature();
  const me = state.applications[state.user?.uid];
  $('identity').textContent = roleNames[identity(state)] + (me ? ' · ' + statusNames[me.status] : '');
  $('account').hidden = demoMode || !backend;
  $('account').textContent = state.user ? '登出 Google' : '使用 Google 登入';
  $('account').disabled = !state.ready;
  $('demo-controls').hidden = !demoMode;
  $('switch-mode').textContent = demoMode ? '返回 Google 登入試用' : '開啟免登入示範';
  for (const button of $('demo-controls').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.demo === demoRole));
  }
  renderApplication(state);
  renderManagement(state);
  $('feature-grid').innerHTML = features.map(([id, label, description]) => {
    const allowed = access(id, state);
    const restricted = personal(id) || id === 'messageboard';
    const status = allowed ? '已開放' : restricted && !state.user ? '須登入並通過審核' : '未開放';
    const action = state.admin && personal(id) ? '管理' : '查看';
    return '<article class="feature"><h3>' + label + '</h3><p>' + description +
      '</p><span class="feature-tag">' + status + '</span>' +
      (allowed ? '<button class="button secondary" data-feature="' + id + '">' + action + label + '</button>' : '') + '</article>';
  }).join('');
}

function closeFeature() {
  activeFeature = undefined;
  activeStudent = undefined;
  featureSubscription?.();
  featureSubscription = undefined;
  $('feature-content').replaceChildren();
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
$('feature-grid').onclick = event => {
  const button = event.target.closest('button[data-feature]');
  if (button) openFeature(button.dataset.feature);
};
$('account').onclick = event => perform(event.currentTarget, () =>
  live.user ? backend.signOut() : backend.signIn());
$('switch-mode').onclick = () => {
  closeFeature();
  demoMode = !demoMode;
  $('management').replaceChildren();
  $('application').replaceChildren();
  notice(demoMode ? '示範操作只儲存在這個瀏覽器。' : '');
  render();
};
$('demo-controls').onclick = event => {
  const role = event.target.closest('button[data-demo]')?.dataset.demo;
  if (!role || demoRole === role) return;
  closeFeature();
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
  backend.watchPolicy(policy => {
    live.policy = policy || emptyPolicy();
    if (!demoMode) render();
  }, reportReadError);
  backend.watchUser(async user => {
    closeSubscriptions();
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
        const stopApplications = backend.watchApplications(onApplications, reportReadError);
        const stopRoster = backend.watchRoster(roster => {
          session.roster = roster;
          if (!demoMode) render();
        }, reportReadError);
        closeSubscriptions = () => { stopApplications(); stopRoster(); };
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
