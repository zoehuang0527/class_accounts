import { connect } from './firebase-preview.js';
import { canUseFeature, features, personal, platformPath, portalPath } from './platforms.js';
import { termUrl } from './school-terms.js';

const body = document.body;
const params = new URLSearchParams(location.search);
const query = params.get('platform');
const term = params.get('term');
const page = body.dataset.classNav === 'home' && query ? query : body.dataset.classNav;
const toolbar = document.querySelector('[data-class-toolbar]');
const toolbarInner = toolbar.querySelector(':scope > :is(.header-inner, .header-content, .topbar-inner)') || toolbar;
const menu = document.createElement('nav');
menu.id = 'class-navigation';
menu.setAttribute('aria-label', '班級快捷欄');
menu.innerHTML = '<ul id="class-links"></ul>';
toolbarInner.prepend(menu);
if (body.hasAttribute('data-class-test')) {
  const label = document.createElement('span');
  label.className = 'class-test-label';
  label.textContent = '測試環境';
  toolbarInner.append(label);
}
body.classList.add('has-class-navigation');
const list = menu.querySelector('ul');
let lastLinks;

new ResizeObserver(() => {
  document.documentElement.style.setProperty('--class-toolbar-height', toolbar.offsetHeight + 'px');
}).observe(toolbar);

function render(account) {
  const links = [['home', '班級首頁', '/']];
  if (account?.admin) links.push(['roster', '學生名單', portalPath('roster')]);
  if (account) {
    for (const [id, label] of features) {
      if (canUseFeature(id, account)) {
        const href = platformPath(id, account.admin) || portalPath(id);
        links.push([id, label, term && personal(id) ? termUrl(href, term) : href]);
      }
    }
  }
  const signature = JSON.stringify(links);
  if (signature === lastLinks) return;
  lastLinks = signature;
  list.replaceChildren(...links.map(([id, label, href]) => {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = href;
    link.textContent = label;
    link.dataset.page = id;
    if (id === page) link.setAttribute('aria-current', 'page');
    item.append(link);
    return item;
  }));
}
render();
try {
  const backend = await connect();
  let stop = () => {};
  let session = 0;
  backend.watchUser(user => {
    const active = ++session;
    stop();
    render();
    stop = backend.watchNavigationAccount(user, account => {
      if (active === session) render(account);
    }, () => {
      if (active === session) render();
    });
  });
} catch (error) {
  console.error('班級快捷欄無法讀取權限', error);
}
