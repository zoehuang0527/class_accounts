import { commentKeys, readSemesterSources, sectionLabels, summarizeStudent, summarySections } from './semester-summary.js';

export function semesterStorage(store, db, watchDocument, schoolTerms) {
  const termPath = (id, term) => ['students', id, 'semesterSummaries', term];
  const termRef = (id, term) => store.doc(db, ...termPath(id, term));
  const draftRef = (id, term) => store.doc(db, 'students', id, 'semesterDrafts', term);
  const sectionRef = (id, term, section) => store.doc(db, ...termPath(id, term), 'sections', section);
  const data = async ref => (await store.getDocFromServer(ref)).data();
  const time = value => value?.toMillis() || 0;

  function verifyStudent(expected, actual) {
    if (!actual?.name || actual.name !== expected.name || actual.seat !== expected.seat || actual.archiveId !== expected.archiveId) {
      throw new Error('名冊資料已變更，請重新預覽。');
    }
  }

  async function preview(uid, students, period) {
    const sources = await readSemesterSources(store, db, uid, period, await schoolTerms?.read());
    return Promise.all(students.map(async student => {
      const [published, draft] = await Promise.all([data(termRef(student.id, period.id)), data(draftRef(student.id, period.id))]);
      const comments = published ? await Promise.all(commentKeys.map(key => data(sectionRef(student.id, period.id, key)))) : [];
      const statistics = summarizeStudent(student, period, sources);
      return {student, published, draft, statistics, sections:summarySections(statistics),
        comments:Object.fromEntries(commentKeys.map((key, index) => [key, draft?.[key] ?? comments[index]?.text ?? ''])),
        includeComments: comments.some(Boolean)};
    }));
  }

  async function write(period, row, withdraw = false) {
    const {student, published, draft, comments, includeComments, sections} = row;
    const meta = termRef(student.id, period.id);
    const draftDocument = draftRef(student.id, period.id);
    const publishComments = !withdraw && includeComments;
    await store.runTransaction(db, async transaction => {
      const [profile, current, savedDraft] = await Promise.all([
        transaction.get(store.doc(db, 'students', student.id)), transaction.get(meta),
        publishComments ? transaction.get(draftDocument) : null,
      ]);
      verifyStudent(student, profile.data());
      if (time(current.data()?.updatedAt) !== time(published?.updatedAt)) {
        throw new Error('這份總結剛有異動，請重新預覽。');
      }
      if (publishComments && time(savedDraft.data()?.updatedAt) !== time(draft?.updatedAt)) {
        throw new Error('評語草稿剛有異動，請重新預覽。');
      }
      if (withdraw) transaction.delete(meta);
      else {
        const {label, start, end, through} = period;
        transaction.set(meta, {label, start, end, through, updatedAt:store.serverTimestamp()});
      }
      for (const section of Object.keys(sectionLabels)) {
        const text = sections[section] || (publishComments ? comments[section]?.trim() : '');
        const ref = sectionRef(student.id, period.id, section);
        if (withdraw || !text) transaction.delete(ref);
        else transaction.set(ref, {text});
      }
      if (publishComments) transaction.set(draftDocument, {...comments, updatedAt:store.serverTimestamp()});
    });
    return {published: withdraw ? undefined : await data(meta), draft: publishComments ? await data(draftDocument) : draft};
  }

  async function saveDraft(period, row) {
    const {student, comments, draft} = row;
    const ref = draftRef(student.id, period.id);
    await store.runTransaction(db, async transaction => {
      const [profile, current] = await Promise.all([
        transaction.get(store.doc(db, 'students', student.id)), transaction.get(ref),
      ]);
      verifyStudent(student, profile.data());
      if (time(current.data()?.updatedAt) !== time(draft?.updatedAt)) throw new Error('評語草稿剛有異動，請重新預覽。');
      transaction.set(ref, {...comments, updatedAt:store.serverTimestamp()});
    });
    return data(ref);
  }

  async function readArchivedTerms(studentId) {
    const [published, drafts] = await Promise.all(['semesterSummaries', 'semesterDrafts'].map(name =>
      store.getDocsFromServer(store.collection(db, 'students', studentId, name))));
    const terms = new Map(drafts.docs.map(doc => [doc.id, {id: doc.id, draft: doc.data()}]));
    await Promise.all(published.docs.map(async doc => {
      const keys = Object.keys(sectionLabels);
      const sections = await Promise.all(keys.map(key => data(sectionRef(studentId, doc.id, key))));
      terms.set(doc.id, {
        ...terms.get(doc.id),
        id: doc.id,
        published: doc.data(),
        sections: Object.fromEntries(keys.map((key, index) => [key, sections[index]?.text])),
      });
    }));
    return [...terms.values()].sort((a, b) => b.id.localeCompare(a.id));
  }

  return {
    preview, write, saveDraft, readArchivedTerms,
    watchTerms: (id, callback, error) => store.onSnapshot(store.collection(db, 'students', id, 'semesterSummaries'),
      {includeMetadataChanges:true}, snap => {
        if (!snap.metadata.fromCache && !snap.metadata.hasPendingWrites) callback(snap.docs.map(doc => ({...doc.data(), id:doc.id})));
      }, error),
    watchSection: (id, term, section, callback, error) => watchDocument(sectionRef(id, term, section), callback, error),
  };
}
