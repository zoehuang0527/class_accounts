import { connect } from './firebase-preview.js';
import { canUseFeature, features, platformPath, portalPath } from './platforms.js';

const body = document.body;
const query = new URLSearchParams(location.search).get('platform');
const current = body.dataset.classNav === 'home' && query ? query : body.dataset.classNav;
const menu = document.createElement('aside');
menu.id = 'class-navigation';
menu.innerHTML = '<button type="button" aria-expanded="false" aria-controls="class-links">班級快捷欄</button>' +
  '<nav id="class-links" aria-label="班級快捷欄"><ul></ul></nav>';
body.prepend(menu);
body.classList.add('has-class-navigation');
const toggle = menu.querySelector('button');
const list = menu.querySelector('ul');
let lastLinks;

toggle.onclick = () => {
  const open = menu.toggleAttribute('data-open');
  toggle.setAttribute('aria-expanded', String(open));
};
menu.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !menu.hasAttribute('data-open')) return;
  menu.removeAttribute('data-open');
  toggle.setAttribute('aria-expanded', 'false');
  toggle.focus();
});

function render(account) {
  const links = [['home', '班級首頁', '/']];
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
    if (id === current) link.setAttribute('aria-current', 'page');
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
