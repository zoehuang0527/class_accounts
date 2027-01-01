import { connect } from './firebase-preview.js';
import { personal, portalPath } from './platforms.js';
import { configurePlatformTerm, termButtons, termContext, termUrl } from './school-terms.js';

const script = document.querySelector('script[data-platform][data-entry]');
const {platform, entry} = script.dataset;
const status = document.getElementById('central-access');
const back = document.createElement('a');
back.href = '/';
back.textContent = '回班級首頁';
back.className = 'central-platform-back';
const rosterLink = document.createElement('a');
rosterLink.href = portalPath('roster');
rosterLink.textContent = '管理共用學生名冊';
rosterLink.className = 'central-platform-back';

try {
  const backend = await connect();
  let unsubscribe = () => {};
  let session = 0;
  let loadedAccount;
  let navigating = false;
  const leave = (navigate) => {
    if (navigating) return;
    navigating = true;
    document.body.hidden = true;
    navigate();
  };
  const requestedTerm = new URLSearchParams(location.search).get('term');
  const returnToPortal = () => leave(() => location.replace(termUrl(portalPath(platform), requestedTerm)));
  backend.watchUser(async user => {
    const ticket = ++session;
    unsubscribe();
    if (!user) { returnToPortal(); return; }
    try {
      const update = async (account) => {
        if (ticket !== session || navigating) return;
        if (!account.admin && (platform !== 'messageboard' || !account.allowed)) {
          returnToPortal();
          return;
        }
        if (loadedAccount) {
          if (platform === 'messageboard'
            && (loadedAccount.uid !== user.uid || loadedAccount.admin !== account.admin)) {
            leave(() => location.reload());
          }
          return;
        }
        loadedAccount = {uid: user.uid, admin: account.admin};
        if (personal(platform) || platform === 'contact') {
          try {
            const calendar = await backend.schoolTerms.read();
            if (ticket !== session || navigating) return;
            const term = termContext(calendar, personal(platform) ? requestedTerm : undefined);
            configurePlatformTerm(term);
            if (personal(platform)) {
              document.body.toggleAttribute('data-term-history', !term.writable);
              const controls = document.createElement('div');
              controls.className = 'platform-term-controls';
              document.querySelector('[data-class-toolbar]').after(controls);
              termButtons(controls, calendar, term, id => termUrl(location.pathname, id));
            }
            const stopCalendar = backend.schoolTerms.watch(value => {
              if (ticket === session && calendar.active !== value.active) leave(() => location.reload());
            }, showError);
            const stopAccount = unsubscribe;
            unsubscribe = () => { stopAccount(); stopCalendar(); };
          } catch (error) {
            if (ticket === session) showError(error);
            return;
          }
        }
        document.body.prepend(back);
        if (account.admin && ['score', 'homework', 'attendance', 'award', 'chart'].includes(platform)) back.after(rosterLink);
        document.body.hidden = false;
        import(new URL(entry, document.baseURI)).catch(showError);
      };
      unsubscribe = backend.watchPlatformAccount(user, platform, update, error => {
        if (ticket === session && !navigating) showError(error);
      });
    } catch (error) {
      showError(error);
    }
  });
} catch (error) {
  showError(error);
}

function showError(error) {
  console.error(error.code || error.message);
  status.textContent = '暫時無法確認班級權限，請回班級首頁再試一次。';
  status.hidden = false;
  document.body.replaceChildren(back, status);
  document.body.hidden = false;
}
