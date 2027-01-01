import { commentKeys, draftComments, sectionLabels, sectionPermissions, semesterPeriod } from './semester-summary.js';

function element(tag, text) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}

function showSections(host, sections) {
  host.replaceChildren(...Object.entries(sectionLabels).flatMap(([key, label]) => {
    if (!sections[key]) return [];
    const block = element('section');
    block.append(element('h3', label), element('p', sections[key]));
    block.lastChild.className = 'record-content';
    return [block];
  }));
}

export function mountArchivedSemester(host, service, studentId, dateLabel) {
  const button = element('button', '查看舊學期總結與評語');
  button.type = 'button';
  button.className = 'button secondary';
  const status = element('p');
  status.setAttribute('role', 'status');
  host.append(button, status);
  button.onclick = async () => {
    button.disabled = true;
    status.textContent = '正在讀取舊學期資料…';
    try {
      const terms = await service.readArchivedTerms(studentId);
      if (!host.isConnected) return;
      status.textContent = terms.length ? '' : '這位學生沒有已發布的學期總結或已儲存的評語草稿。';
      for (const {id, published, sections, draft} of terms) {
        const [start, end] = id.split('_');
        const term = element('details');
        term.append(element('summary', (published ? published.label : '評語草稿') + ' · ' + start + ' 至 ' + end));
        if (published) {
          const content = element('div');
          content.className = 'semester-sections';
          showSections(content, sections);
          term.append(element('p', '已發布的總結與評語 · ' + dateLabel(published.updatedAt)), content);
        }
        if (draft) {
          const content = element('div');
          content.className = 'semester-sections';
          showSections(content, draft);
          if (!content.childElementCount) content.textContent = '草稿沒有評語內容。';
          term.append(element('p', '老師儲存的評語草稿 · ' + dateLabel(draft.updatedAt)), content);
        }
        host.append(term);
      }
      button.hidden = true;
    } catch {
      status.textContent = '暫時無法讀取舊學期資料，請再試一次。';
      button.disabled = false;
    }
  };
}

export function mountFamilySemester(host, service, student, canView, dateLabel) {
  const sectionKeys = Object.keys(sectionPermissions).filter(key => sectionPermissions[key].every(canView));
  if (!sectionKeys.length) {
    host.textContent = '目前沒有開放的學習摘要項目。';
    return () => {};
  }
  host.innerHTML = '<label>學期 <select data-term aria-label="學期" hidden></select></label>' +
    '<p role="status">正在讀取已發布的學期總結…</p><div class="semester-sections"></div>';
  const select = host.querySelector('[data-term]');
  const status = host.querySelector('[role=status]');
  const content = host.querySelector('.semester-sections');
  let terms = [];
  let sectionStops = [];
  let active = true;
  let generation = 0;

  function stopSections() {
    ++generation;
    for (const stop of sectionStops) stop();
    sectionStops = [];
    content.replaceChildren();
  }

  function choose() {
    stopSections();
    const selected = terms.find(term => term.id === select.value);
    if (!selected) {
      status.textContent = '老師尚未發布學期總結。';
      return;
    }
    const ticket = generation;
    const sections = {};
    status.textContent = `統計至 ${selected.through} · 發布於 ${dateLabel(selected.updatedAt)}`;
    sectionStops = sectionKeys.map(key => service.watchSection(student, selected.id, key, data => {
      if (!active || ticket !== generation) return;
      sections[key] = data?.text;
      showSections(content, sections);
    }, () => {
      if (!active || ticket !== generation) return;
      delete sections[key];
      showSections(content, sections);
    }));
  }

  select.onchange = choose;
  const stop = service.watchTerms(student, values => {
    if (!active) return;
    const previous = select.value;
    terms = [...values].sort((a, b) => b.end.localeCompare(a.end) || b.start.localeCompare(a.start));
    select.replaceChildren(...terms.map(term => new Option(`${term.label}（${term.start} 至 ${term.end}）`, term.id)));
    select.hidden = !terms.length;
    if (terms.some(term => term.id === previous)) select.value = previous;
    choose();
  }, () => {
    if (!active) return;
    stopSections();
    select.hidden = true;
    status.textContent = '暫時無法讀取學期總結。';
  });
  return () => { active = false; stopSections(); stop(); };
}

export function mountSemesterEditor(section, service, getState, dateLabel) {
  const panel = element('section');
  panel.id = 'semester-tools';
  panel.tabIndex = -1;
  panel.innerHTML = '<header class="semester-heading"><h2 class="section-title">學期總結與一鍵評語</h2>' +
    '<p>選擇統計期間。預覽包含出缺席、獎勵、繳交事項和評量。出缺席與獎勵採用目前登入教師的資料。</p></header>' +
    '<form class="fields" data-period><label class="wide-field">學期名稱<input name="label" maxlength="60" required placeholder="例如第一學期"></label>' +
    '<label>開始日期<input name="start" type="date" required></label><label>結束日期<input name="end" type="date" required></label>' +
    '<button class="button primary" type="submit">預覽全班學期總結</button></form><p role="status"></p>' +
    '<div data-workspace hidden><div class="review-actions"><button class="button secondary" data-generate type="button">一鍵產生全班評語草稿</button></div>' +
    '<label class="semester-student">學生 <select data-student aria-label="學期總結學生"></select></label>' +
    '<p data-publication></p><div class="semester-sections"></div>' +
    '<div class="fields"><label>日常評語<textarea name="dailyComment" maxlength="1500" rows="4"></textarea></label>' +
    '<label>學習評語<textarea name="learningComment" maxlength="1500" rows="4"></textarea></label></div>' +
    '<p><label><input type="checkbox" data-comments> 將這位學生的評語一併發布給有對應權限的家長與學生</label></p>' +
    '<div class="review-actions"><button class="button secondary" data-draft type="button">儲存這位學生的評語草稿</button>' +
    '<button class="button secondary" data-copy type="button">複製這位學生的評語</button>' +
    '<button class="button primary" data-publish type="button">發布這位學生的總結</button>' +
    '<button class="button secondary" data-withdraw type="button" hidden>撤下已發布的總結</button></div></div>';
  section.append(panel);
  const form = panel.querySelector('[data-period]');
  const workspace = panel.querySelector('[data-workspace]');
  const status = panel.querySelector('[role=status]');
  const select = panel.querySelector('[data-student]');
  const include = panel.querySelector('[data-comments]');
  const published = panel.querySelector('[data-publication]');
  const withdraw = panel.querySelector('[data-withdraw]');
  const fields = Object.fromEntries(commentKeys.map(key => [key, panel.querySelector(`[name="${key}"]`)]));
  let rows = [];
  let period;
  let busy = false;
  const current = () => rows.find(row => row.student.id === select.value);

  function setBusy(value) {
    busy = value;
    for (const control of panel.querySelectorAll('button, input, select, textarea')) control.disabled = value;
  }

  function show() {
    const row = current();
    workspace.hidden = !row;
    if (!row) return;
    showSections(workspace.querySelector('.semester-sections'), row.sections);
    for (const key of commentKeys) fields[key].value = row.comments[key];
    include.checked = row.includeComments;
    withdraw.hidden = !row.published;
    published.textContent = row.published ? '上次發布 · ' + dateLabel(row.published.updatedAt) : '這位學生的總結尚未發布。';
  }

  form.oninput = () => {
    workspace.hidden = true;
    status.textContent = '期間或名稱已更新，請重新預覽。';
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy) return;
    const values = new FormData(form);
    try { period = semesterPeriod(values.get('label'), values.get('start'), values.get('end')); }
    catch (error) { status.textContent = error.message; return; }
    const state = getState();
    const students = Object.entries(state.roster).filter(([, student]) => student.name)
      .map(([id, student]) => ({...student, id})).sort((a, b) => Number(a.seat) - Number(b.seat));
    workspace.hidden = true;
    setBusy(true);
    status.textContent = '正在統計各平台紀錄…';
    try {
      const result = await service.preview(state.user.uid, students, period);
      if (!panel.isConnected) return;
      rows = result;
      select.replaceChildren(...rows.map(({student}) => new Option(`${student.seat} 號 · ${student.name}`, student.id)));
      status.textContent = rows.length ? `已統計 ${rows.length} 位學生，資料截至 ${period.through}。` : '名冊目前沒有可統計的學生。';
      show();
    } catch (error) {
      console.error(error.code || error.message);
      status.textContent = '暫時無法取得統計，請重新預覽。';
    } finally { setBusy(false); }
  };

  select.onchange = show;
  for (const key of commentKeys) fields[key].oninput = () => { current().comments[key] = fields[key].value; };
  include.onchange = () => { current().includeComments = include.checked; };
  panel.querySelector('[data-generate]').onclick = () => {
    for (const row of rows) {
      const proposed = draftComments(row.statistics);
      for (const key of commentKeys) if (!row.comments[key].trim()) row.comments[key] = proposed[key];
    }
    show();
    status.textContent = '已產生空白欄位的評語草稿。請逐位核對與編輯。';
  };
  panel.querySelector('[data-copy]').onclick = async () => {
    const row = current();
    const text = commentKeys.filter(key => row.comments[key].trim()).map(key => sectionLabels[key] + '\n' + row.comments[key].trim()).join('\n\n');
    if (!text) { status.textContent = '請先填寫或產生評語。'; return; }
    try { await navigator.clipboard.writeText(text); status.textContent = '已複製評語。'; }
    catch { status.textContent = '瀏覽器暫時無法複製，請選取評語欄的文字。'; }
  };

  panel.querySelector('[data-draft]').onclick = async () => {
    if (busy || !current()) return;
    const row = current();
    setBusy(true);
    try {
      row.draft = await service.saveDraft(period, row);
      status.textContent = '評語草稿已儲存，供老師下次編輯。';
    } catch (error) {
      status.textContent = error.code ? '暫時無法儲存評語草稿，請重新預覽後再試。' : error.message;
    } finally { setBusy(false); }
  };

  async function save(remove) {
    if (busy || !current()) return;
    const row = current();
    if (remove && !window.confirm('確定撤下這位學生已發布的學期總結嗎？')) return;
    if (!remove && row.includeComments && !commentKeys.some(key => row.comments[key].trim())) {
      status.textContent = '請先填寫評語，或取消勾選發布評語。';
      return;
    }
    setBusy(true);
    status.textContent = remove ? '撤下總結中…' : '發布總結中…';
    try {
      Object.assign(row, await service.write(period, row, remove));
      status.textContent = remove ? '已撤下總結。' : '已發布這位學生的學期總結。';
      show();
    } catch (error) {
      status.textContent = error.code ? '這次操作未完成，請重新預覽發布狀態。' : error.message;
    } finally { setBusy(false); }
  }

  panel.querySelector('[data-publish]').onclick = () => save(false);
  withdraw.onclick = () => save(true);
}
