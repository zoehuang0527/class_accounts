import { connect } from './firebase-preview.js';
import { canUseFeature, features, platformPath, portalPath } from './platforms.js';

const body = document.body;
const query = new URLSearchParams(location.search).get('platform');
const page = body.dataset.classNav === 'home' && query ? query : body.dataset.classNav;
const rosterLink = '/#student-roster';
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
  if (account?.admin) links.push(['roster', '學生名單', rosterLink]);
  if (account) {
    for (const [id, label] of features) {
      if (canUseFeature(id, account)) links.push([id, label, platformPath(id, account.admin) || portalPath(id)]);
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
    item.append(link);
    return item;
  }));
  markCurrentPage();
}

function markCurrentPage() {
  const roster = page === 'home' && location.hash === '#student-roster' && list.querySelector('[data-page="roster"]');
  for (const link of list.querySelectorAll('a')) {
    if (link === roster || (!roster && link.dataset.page === page)) {
      link.setAttribute('aria-current', roster ? 'location' : 'page');
    } else {
      link.removeAttribute('aria-current');
    }
  }
}

window.addEventListener('hashchange', markCurrentPage);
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
