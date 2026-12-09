const teacherPlatforms = new Set(['contact', 'score', 'homework', 'attendance', 'award', 'chart']);

export const platformPath = (id, admin) => {
  if (id === 'role') return '/roles/';
  if (id === 'messageboard' || (admin && teacherPlatforms.has(id))) return '/platforms/' + id + '/';
  return '';
};

export const portalPath = id => '/?platform=' + encodeURIComponent(id);
