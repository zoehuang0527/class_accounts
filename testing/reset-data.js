// The first item is the Firestore collection path, the second is the preview category.
const baseCollections = [
  ['applications', '帳號申請與審核'], ['applications/{uid}/previous', '帳號申請與審核'],
  ['studentAccounts', '帳號申請與審核'], ['reviewEvents', '帳號申請與審核'],
  ['students', '名冊與封存'], ['studentArchives', '名冊與封存'],
  ['rosterSlots', '名冊與封存'], ['rosterEvents', '名冊與封存'],
  ['settings', '觀看權限'], ['students/{studentId}/records', '已發布個人紀錄'],
  ['students/{studentId}/semesterSummaries', '學期總結'], ['students/{studentId}/semesterDrafts', '學期總結'],
  ['students/{studentId}/semesterSummaries/{term}/sections', '學期總結'],
  ['entries', '聯絡簿'], ['classRoleBoards', '班級職務'], ['classShared', '座位表'],
  ['scoreContactProgress', '成績'], ['scoreManualItems', '成績'], ['scoreArchives', '成績'],
  ['homeworkContactProgress', '作業'], ['homeworkManualItems', '作業'], ['homeworkArchives', '作業'],
  ['users', '教師工具設定'], ['users/{uid}/students', '出缺席'], ['users/{uid}/days', '出缺席'],
  ['users/{uid}/days/{day}/attendance', '出缺席'], ['users/{uid}/days/{day}/attendanceChanges', '出缺席'],
  ['users/{uid}/charts', '座位表'], ['classrooms', '班級獎勵'], ['classrooms/{uid}/students', '班級獎勵'],
  ['classrooms/{uid}/settings', '班級獎勵'], ['classrooms/{uid}/adjustments', '班級獎勵'],
  ['posts', '留言板'], ['sharedPosts', '留言板'], ['previewPosts', '留言板'], ['boardDeletedPosts', '留言板'],
  ['posts/{postId}/replies', '留言板'], ['posts/{postId}/replyAccounts', '留言板'],
  ['posts/{postId}/boardDeletedReplies', '留言板'],
  ['schoolTermRosters', '學期設定'],
];
const scopedCollections = baseCollections.filter(([path]) => /^(score|homework)|^users\/\{uid\}\/days|^classrooms\/\{uid\}\/|^students\/\{studentId\}\/records$/.test(path));
export const resetCollections = [...baseCollections, ...scopedCollections.map(([path, category]) =>
  ['schoolTerms/{schoolTerm}/' + path, category])];

export const resetGroups = [...new Set(resetCollections.map(([path]) => path.split('/').at(-1)))];

export function resetCategory(documentPath) {
  const segments = documentPath.split('/');
  return resetCollections.find(([path]) => {
    const parts = path.split('/');
    return parts.length === segments.length - 1 &&
      parts.every((part, index) => part.startsWith('{') || part === segments[index]);
  })?.[1];
}

const features = ['contact', 'score', 'homework', 'messageboard', 'attendance', 'award', 'chart', 'role', 'semester'];
const permissions = keys => Object.fromEntries(features.map(key => [key, keys.includes(key)]));
export const baseline = new Map([
  ...Array.from({length: 36}, (_, index) => {
    const seat = String(index + 1);
    return ['students/seat-' + seat, {seat, name: '測試學生 ' + seat}];
  }),
  ['settings/permissions', {
    guest: permissions(['contact', 'chart', 'role']), parent: permissions(features), student: permissions(features),
  }],
]);
