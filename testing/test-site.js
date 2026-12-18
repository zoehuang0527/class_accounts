import { projectId } from './project.js';
import { openTestReset } from './reset.js';

const banner = document.createElement('p');
banner.className = 'notice';
banner.textContent = '測試環境｜請使用測試帳號與虛構學生資料。';
document.querySelector('main').prepend(banner);

const response = await fetch('/__/firebase/init.json', {cache: 'no-store'});
const config = response.ok && await response.json();
if (config?.projectId === projectId) {
  const sdk = 'https://www.gstatic.com/firebasejs/12.6.0/';
  const [app, auth, store] = await Promise.all([
    import(sdk + 'firebase-app.js'), import(sdk + 'firebase-auth.js'), import('./firestore.js'),
  ]);
  const firebase = app.initializeApp(config);
  const db = store.getFirestore(firebase);
  let session = 0;
  let panel;
  auth.onAuthStateChanged(auth.getAuth(firebase), async user => {
    const current = ++session;
    panel?.remove();
    if (!user?.email) return;
    try {
      const admin = await store.getDocFromServer(store.doc(db, 'admins', user.email));
      if (session === current && admin.exists()) panel = mountReset(openTestReset(store, db, user));
    } catch (error) { console.error(error.code || error.message); }
  });
}

function mountReset(service) {
  const section = document.createElement('section');
  section.className = 'panel';
  section.innerHTML = '<h2>重設測試資料</h2>' +
    '<p>清除八個功能及測試申請的資料，恢復 36 位虛構學生和預設觀看權限。測試管理員與 Google 登入帳號會保留，家長和學生可重新申請。</p>' +
    '<button class="button secondary" type="button">預覽重設範圍</button>' +
    '<div data-preview hidden></div><form class="fields" hidden>' +
    '<label>輸入「重設測試資料」確認<input name="confirmation" required autocomplete="off"></label>' +
    '<button class="button primary" type="submit" disabled>確認重設</button></form><p role="status"></p>';
  document.getElementById('admin-shortcuts').after(section);
  const previewButton = section.querySelector('button');
  const table = section.querySelector('[data-preview]');
  const form = section.querySelector('form');
  const input = form.elements.confirmation;
  const confirm = form.querySelector('button');
  const status = section.querySelector('[role=status]');
  let plan;

  previewButton.onclick = async () => {
    previewButton.disabled = true;
    form.hidden = table.hidden = true;
    status.textContent = '正在讀取測試資料…';
    try {
      plan = await service.preview();
      const groups = Map.groupBy(plan, item => item.category);
      table.replaceChildren(...[...groups].map(([category, items]) => {
        const group = document.createElement('details');
        const heading = document.createElement('summary');
        const replaced = items.filter(item => item.restored).length;
        heading.textContent = category + '｜刪除 ' + (items.length - replaced) + ' 筆，恢復預設 ' + replaced + ' 筆';
        const list = document.createElement('ul');
        for (const item of items) {
          const li = document.createElement('li');
          li.textContent = (item.restored ? '恢復預設 · ' : '刪除 · ') + item.path;
          list.append(li);
        }
        group.append(heading, list);
        return group;
      }));
      const summary = document.createElement('p');
      summary.textContent = '將刪除 ' + plan.filter(item => !item.restored).length + ' 筆，並寫入 36 位測試學生與預設觀看權限。';
      table.prepend(summary);
      form.reset();
      confirm.disabled = true;
      form.hidden = table.hidden = false;
      status.textContent = '預覽完成。';
    } catch (error) {
      console.error(error.code || error.message);
      status.textContent = '暫時無法取得預覽，請稍後再試。';
    } finally { previewButton.disabled = false; }
  };

  input.oninput = () => { confirm.disabled = input.value !== '重設測試資料'; };
  form.onsubmit = async event => {
    event.preventDefault();
    if (confirm.disabled || input.value !== '重設測試資料') return;
    previewButton.disabled = confirm.disabled = input.disabled = true;
    status.textContent = '正在重設測試資料…';
    try {
      await service.reset(plan, (done, total) => { status.textContent = '已清除 ' + done + ' / ' + total + ' 筆測試資料…'; });
      status.textContent = '測試資料已重設，名冊與觀看權限已恢復預設值。';
    } catch (error) {
      console.error(error.code || error.message);
      status.textContent = error.code ? '重設未完成，請重新預覽剩餘資料後再試。' : error.message;
    } finally {
      previewButton.disabled = input.disabled = false;
      form.hidden = table.hidden = true;
    }
  };
  return section;
}
