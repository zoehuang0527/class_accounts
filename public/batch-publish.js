export function publicationStatus(draft, published) {
  if (draft?.trim() && draft.trim() !== published?.trim()) {
    return { label: published?.trim() ? '已修改，待發布' : '待發布', pending: true };
  }
  return { label: published?.trim() ? '已發布' : '尚未有紀錄', pending: false };
}

export function mountBatchPublisher(section, features, preview, publish, dateLabel, onPublished) {
  const host = document.createElement('section');
  host.id = 'batch-publish';
  host.tabIndex = -1;
  host.className = 'batch-publish';
  host.innerHTML = '<h2 class="section-title">批次發布個人紀錄</h2>' +
    '<p>選擇功能後預覽全班。逐筆勾選要更新的紀錄，未勾選的紀錄會保留。</p>' +
    '<form class="fields"><label>批次發布功能<select name="module"></select></label>' +
    '<button class="button secondary" name="preview" type="button">預覽全班</button>' +
    '<div class="wide-field" data-rows></div><button class="button primary" name="publish" type="submit" hidden>發布勾選的紀錄</button>' +
    '<p class="wide-field" role="status"></p></form>';
  section.append(host);
  const form = host.querySelector('form');
  const {module, preview: previewButton, publish: publishButton} = form.elements;
  const list = host.querySelector('[data-rows]');
  const status = host.querySelector('[role=status]');
  let rows = [];
  let request = 0;
  let busy = false;
  for (const [key, label] of features) module.add(new Option(label, key));

  function showRows() {
    list.replaceChildren();
    for (const item of rows) {
      const {student, published, draft, error} = item;
      const state = publicationStatus(draft, published?.text);
      const line = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = student.seat + ' 號 · ' + student.name + ' ';
      const badge = document.createElement('span');
      badge.className = state.pending ? 'publication-badge publication-pending' : 'publication-badge';
      badge.textContent = state.label;
      summary.append(badge);
      line.append(summary);
      if (state.pending) {
        const label = document.createElement('label');
        const check = document.createElement('input');
        check.type = 'checkbox';
        check.checked = item.checked === true;
        check.onchange = () => { item.checked = check.checked; updateButton(); };
        label.append(check, '發布這筆紀錄');
        line.append(label);
      }
      for (const [label, text] of [
        ['已發布 ' + (dateLabel(published?.updatedAt) || ''), published?.text || '尚未發布'],
        ['平台草稿', draft || '沒有平台資料'],
      ]) {
        const heading = document.createElement('h3');
        heading.textContent = label.trim();
        const content = document.createElement('p');
        content.className = 'record-content';
        content.textContent = text;
        line.append(heading, content);
      }
      if (error) {
        const reason = document.createElement('p');
        reason.textContent = '這筆紀錄已變更或無法寫入，請重新預覽後再試。';
        line.append(reason);
        line.open = true;
      }
      list.append(line);
    }
    publishButton.hidden = pendingCount() === 0;
    updateButton();
  }

  function pendingCount() {
    return rows.filter(row => publicationStatus(row.draft, row.published?.text).pending).length;
  }

  function updateButton() {
    publishButton.disabled = busy || !rows.some(row => row.checked);
    for (const check of list.querySelectorAll('input')) check.disabled = busy;
  }

  module.onchange = () => {
    ++request;
    rows = [];
    showRows();
    status.textContent = '';
    previewButton.disabled = false;
  };
  previewButton.onclick = async () => {
    const version = ++request;
    const feature = module.value;
    rows = [];
    showRows();
    previewButton.disabled = true;
    status.textContent = '正在讀取平台資料與發布紀錄…';
    try {
      const result = await preview(feature);
      if (request !== version || !host.isConnected) return;
      rows = result;
      showRows();
      status.textContent = rows.length ? '共 ' + rows.length + ' 位學生，' + pendingCount() + ' 筆待發布。' : '目前沒有可預覽的學生。';
    } catch {
      if (request === version) status.textContent = '無法讀取批次預覽，請再試一次。';
    } finally {
      if (request === version) previewButton.disabled = false;
    }
  };

  form.onsubmit = async event => {
    event.preventDefault();
    const selected = rows.filter(row => row.checked);
    if (busy || !selected.length) return;
    busy = module.disabled = previewButton.disabled = true;
    updateButton();
    status.textContent = '正在發布 ' + selected.length + ' 筆紀錄…';
    try {
      const results = await publish(module.value, selected);
      const byId = new Map(results.map(item => [item.id, item]));
      let failures = 0;
      for (const row of selected) {
        row.checked = false;
        row.error = byId.get(row.student.id)?.error;
        if (row.error) failures++;
        else {
          row.published = {text: row.draft, updatedAt: Date.now()};
          onPublished(module.value, row.student.id, row.draft);
        }
      }
      status.textContent = '已發布 ' + (selected.length - failures) + ' 筆。' +
        (pendingCount() ? '還有 ' + pendingCount() + ' 筆待發布。' : '') +
        (failures ? '有 ' + failures + ' 筆待重新核對。' : '');
      showRows();
    } catch {
      status.textContent = '無法完成發布，請重新預覽確認發布狀態。';
    } finally {
      busy = module.disabled = previewButton.disabled = false;
      updateButton();
    }
  };
}
