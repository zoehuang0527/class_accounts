export async function connect() {
  const response = await fetch('/__/firebase/init.json');
  if (!response.ok) throw new Error('Firebase config unavailable');
  const config = await response.json();
  const sdk = 'https://www.gstatic.com/firebasejs/12.6.0/';
  const [app, authApi, store] = await Promise.all([
    import(sdk + 'firebase-app.js'),
    import(sdk + 'firebase-auth.js'),
    import(sdk + 'firebase-firestore.js'),
  ]);
  const firebase = app.initializeApp(config);
  const auth = authApi.getAuth(firebase);
  const db = store.getFirestore(firebase);
  const document = (collection, id) => store.doc(db, collection, id);
  const permissions = document('settings', 'permissions');
  const list = name => store.collection(db, name);
  return {
    watchUser: callback => authApi.onAuthStateChanged(auth, callback),
    signIn: () => authApi.signInWithPopup(auth, new authApi.GoogleAuthProvider()),
    signOut: () => authApi.signOut(auth),
    isAdmin: async email => (await store.getDoc(document('admins', email))).exists(),
    watchPolicy: (callback, error) => store.onSnapshot(permissions, snap => callback(snap.data()), error),
    watchApplication: (uid, callback, error) => store.onSnapshot(document('applications', uid),
      snap => callback(snap.exists() ? {[uid]: snap.data()} : {}), error),
    watchApplications: (callback, error) => store.onSnapshot(list('applications'),
      snap => callback(Object.fromEntries(snap.docs.map(doc => [doc.id, doc.data()]))), error),
    apply: (uid, fields) => store.setDoc(document('applications', uid), {...fields, createdAt: store.serverTimestamp()}),
    review: (uid, fields) => store.updateDoc(document('applications', uid), fields),
    watchRoster: (callback, error) => store.onSnapshot(list('students'),
      snap => callback(Object.fromEntries(snap.docs.map(doc => [doc.id, doc.data()]))), error),
    addStudent: fields => store.setDoc(document('students', 'seat-' + fields.seat), fields),
    readRecord: async (id, feature) =>
      (await store.getDocFromServer(store.doc(db, 'students', id, 'records', feature))).data()?.text || '',
    watchRecord: (id, feature, callback, error) => store.onSnapshot(
      store.doc(db, 'students', id, 'records', feature), {includeMetadataChanges: true},
      snap => { if (!snap.metadata.fromCache) callback(snap.data()?.text || ''); }, error),
    saveRecord: (id, feature, text) => store.setDoc(store.doc(db, 'students', id, 'records', feature),
      {text, updatedAt: store.serverTimestamp()}),
    removeRecord: (id, feature) => store.deleteDoc(store.doc(db, 'students', id, 'records', feature)),
    savePolicy: policy => store.setDoc(permissions, policy),
    watchPosts: (callback, error) => store.onSnapshot(store.query(list('previewPosts'),
      store.orderBy('createdAt', 'desc'), store.limit(40)), snap => callback(snap.docs.map(doc => doc.data())), error),
    addPost: text => store.addDoc(list('previewPosts'), {text, createdAt: store.serverTimestamp()}),
  };
}
