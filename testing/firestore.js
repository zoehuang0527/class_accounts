import * as sdk from 'https://www.gstatic.com/firebasejs/12.6.0/firebase-firestore.js';
import { scopedReferences } from './firestore-scope.js';

export * from 'https://www.gstatic.com/firebasejs/12.6.0/firebase-firestore.js';
export const {doc, collection, collectionGroup} = scopedReferences(sdk);
