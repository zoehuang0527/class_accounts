export const prefix = 'classAccountsQa_';

export function scopedReferences(sdk) {
  function path(parent, parts) {
    if (!parts.length) return [];
    const offset = parent.type === 'collection' ? 1 : 0;
    return [parts.join('/').split('/').map((segment, index) =>
      (index + offset) % 2 === 0 ? prefix + segment : segment).join('/')];
  }

  return {
    doc: (parent, ...parts) => sdk.doc(parent, ...path(parent, parts)),
    collection: (parent, ...parts) => sdk.collection(parent, ...path(parent, parts)),
    collectionGroup: (db, name) => sdk.collectionGroup(db, prefix + name),
  };
}

export const logicalPath = path => path.split('/').map((segment, index) =>
  index % 2 === 0 ? segment.slice(prefix.length) : segment).join('/');
