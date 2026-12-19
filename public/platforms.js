export const features = [
  ['contact', '聯絡簿', '查看班級通知與聯絡事項。', '週五請帶閱讀紀錄本。'],
  ['score', '成績查詢', '查閱個人評量結果。', '國語小考：已完成。'],
  ['homework', '作業查詢', '查閱個人的作業繳交進度。'],
  ['messageboard', '留言板', '登入並獲准後查看與發表留言。'],
  ['attendance', '出缺席', '查看個人出缺席紀錄。', '本週出席紀錄：全勤。'],
  ['award', '班級獎勵', '查看個人獎勵紀錄。', '閱讀任務：獲得 1 點。'],
  ['chart', '座位表', '查看班級座位配置。', '範例座位：靠窗第一排。'],
  ['role', '班級職務', '查看班級分工與職務。', '本週圖書股長負責整理書架。'],
  ['semester', '學習歷程總結', '查看已發布的學期摘要與評語。'],
];
export const personal = id => ['score', 'homework', 'attendance', 'award'].includes(id);
export const requiresBinding = id => personal(id) || id === 'semester';

export function canUseFeature(id, {user, admin, policy, application}) {
  if (admin) return true;
  if (!user) return id !== 'messageboard' && !requiresBinding(id) && policy?.guest?.[id] === true;
  return application?.status === 'approved' && ['parent', 'student'].includes(application.role) &&
    policy?.[application.role]?.[id] === true && (!requiresBinding(id) || Boolean(application.studentId));
}

const teacherPlatforms = new Set(['contact', 'score', 'homework', 'attendance', 'award', 'chart']);

export const platformPath = (id, admin) => {
  if (id === 'role') return '/roles/';
  if (id === 'messageboard' || (admin && teacherPlatforms.has(id))) return '/platforms/' + id + '/';
  return '';
};

export const portalPath = id => '/?platform=' + encodeURIComponent(id);
