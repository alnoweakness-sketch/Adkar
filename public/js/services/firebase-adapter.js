/**
 * Pluggable Firebase Authentication & Cloud Firestore Adapter for Adkar Finance.
 *
 * When no Firebase configuration is provided (via /api/runtime-config or runtime injection),
 * the application operates seamlessly in LocalStorage mode with zero errors.
 *
 * Firestore paths (v5 — debts, opening balances, month closures included):
 *   users/{userId}/settings/profile
 *   users/{userId}/transactions/{transactionId}
 *   users/{userId}/savings_entries/{savingId}
 *   users/{userId}/currency_conversions/{conversionId}
 *   users/{userId}/debts/{debtId}
 *   users/{userId}/opening_balances/{openingId}
 *   users/{userId}/month_closures/{monthKey}
 *   users/{userId}/income_sources/{sourceId}
 *   users/{userId}/categories/{categoryId}
 *   users/{userId}/currencies/{currencyCode}
 *   users/{userId}/monthly_reports/{reportId}
 *   users/{userId}/sync_tombstones/{tombstoneId}
 *
 * Sync safety (v5):
 * - Every entity carries updatedAt (ISO, written at mutation time). Cloud
 *   documents additionally get serverTimestamp() on updatedAt/createdAt.
 * - Writes are chunked into batches of <=450 operations (Firestore limit 500).
 * - Pulls are paginated (orderBy + startAfter, page size 500) — never a blind
 *   limit(1000) replace. mergeCloudState() is a pure, testable last-write-wins
 *   merge: newer wins per document; local-only documents are kept; cloud
 *   tombstones delete local documents only when the tombstone is newer.
 * - Deletes sync via sync_tombstones plus actual cloud document deletion.
 * - A failed/partial pull never replaces local state: callers must only adopt
 *   mergeCloudState() output after pullStateFromCloud() resolves fully.
 */

const FIREBASE_SDK_VERSION = '11.4.0';
const BATCH_LIMIT = 450;
const PAGE_SIZE = 500;

function toMillis(value) {
  if (!value) return 0;
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : 0;
  }
  // Firestore Timestamp-like { seconds, nanoseconds } or { toMillis() }
  if (typeof value.toMillis === 'function') {
    try { return value.toMillis(); } catch { return 0; }
  }
  if (Number.isFinite(value.seconds)) return value.seconds * 1000;
  return 0;
}

/**
 * Pure LWW merge of cloud documents into local state. Exported for tests.
 * collections: { transactions: [...], savings_entries: [...], ... } keyed by id field.
 * Returns a NEW state object; inputs are not mutated.
 */
export function mergeCloudState(localState, cloudCollections = {}, cloudTombstones = []) {
  const result = { ...localState };
  const tombstoneByKey = new Map();
  for (const t of cloudTombstones || []) {
    if (t?.collection && t?.id) tombstoneByKey.set(`${t.collection}:${t.id}`, toMillis(t.deletedAt) || toMillis(t.updatedAt));
  }
  const keyFor = (collection, doc) => doc?.id || doc?.code || doc?.month || null;

  for (const [collection, docs] of Object.entries(cloudCollections || {})) {
    if (!Array.isArray(docs)) continue;
    const localList = Array.isArray(result[collection]) ? [...result[collection]] : [];
    const indexByKey = new Map();
    localList.forEach((doc, i) => {
      const k = keyFor(collection, doc);
      if (k) indexByKey.set(String(k), i);
    });
    for (const cloudDoc of docs) {
      const k = keyFor(collection, cloudDoc);
      if (!k) continue;
      const keyStr = String(k);
      const tombstoneMs = tombstoneByKey.get(`${collection}:${keyStr}`) || 0;
      const cloudMs = toMillis(cloudDoc.updatedAt) || toMillis(cloudDoc.closedAt);
      if (tombstoneMs && tombstoneMs >= cloudMs) continue; // deleted on cloud, newer than doc
      if (!indexByKey.has(keyStr)) {
        indexByKey.set(keyStr, localList.length);
        localList.push({ ...cloudDoc });
      } else {
        const localDoc = localList[indexByKey.get(keyStr)];
        const localMs = toMillis(localDoc.updatedAt) || toMillis(localDoc.closedAt);
        if (cloudMs > localMs) localList[indexByKey.get(keyStr)] = { ...cloudDoc };
      }
    }
    // Apply tombstones to local-only docs
    result[collection] = localList.filter((doc) => {
      const k = keyFor(collection, doc);
      if (!k) return true;
      const tombstoneMs = tombstoneByKey.get(`${collection}:${String(k)}`) || 0;
      if (!tombstoneMs) return true;
      const localMs = toMillis(doc.updatedAt) || toMillis(doc.closedAt);
      return localMs > tombstoneMs;
    });
  }

  // month_closures / monthly_reports / savings_goals are maps keyed by month
  for (const field of ['month_closures', 'monthly_reports', 'savings_goals']) {
    const cloudMap = cloudCollections?.[field];
    if (!cloudMap || typeof cloudMap !== 'object') continue;
    const merged = { ...(result[field] || {}) };
    for (const [key, cloudDoc] of Object.entries(cloudMap)) {
      const localDoc = merged[key];
      if (!localDoc) { merged[key] = { ...cloudDoc }; continue; }
      const cloudMs = toMillis(cloudDoc.updatedAt) || toMillis(cloudDoc.closedAt) || toMillis(cloudDoc.generatedAt);
      const localMs = toMillis(localDoc.updatedAt) || toMillis(localDoc.closedAt) || toMillis(localDoc.generatedAt);
      if (cloudMs > localMs) merged[key] = { ...cloudDoc };
    }
    result[field] = merged;
  }

  if (cloudCollections?.settings && typeof cloudCollections.settings === 'object') {
    const localMs = toMillis(localState?.settings?.updatedAt);
    const cloudMs = toMillis(cloudCollections.settings.updatedAt);
    if (cloudMs > localMs) result.settings = { ...localState.settings, ...cloudCollections.settings };
  }
  return result;
}

export class FirebaseAdapter {
  constructor() {
    this.config = null;
    this.mode = 'local';
    this.app = null;
    this.auth = null;
    this.db = null;
    this.sdk = null;
    this.currentUser = null;
    this.lastSyncAt = null;
    this.lastSyncError = null;
  }

  async detectRuntimeConfig() {
    try {
      const res = await fetch('/api/runtime-config', { cache: 'no-store' });
      if (!res.ok) return { mode: 'local', firebaseConfig: null };
      const data = await res.json();
      if (data?.firebaseConfig?.apiKey && data?.firebaseConfig?.projectId) {
        this.config = data.firebaseConfig;
        this.mode = 'firebase-ready';
        return { mode: 'firebase-ready', firebaseConfig: this.config };
      }
    } catch {
      // Remain safely in local mode when offline or backend endpoint unavailable
    }
    this.mode = 'local';
    return { mode: 'local', firebaseConfig: null };
  }

  isConfigured() {
    return Boolean(this.config?.apiKey && this.config?.projectId);
  }

  async initialize() {
    if (!this.isConfigured()) {
      return { ready: false, reason: 'لا توجد إعدادات Firebase مفعّلة حالياً. التطبيق يعمل في الوضع المحلي.' };
    }
    if (this.app && this.auth && this.db) {
      return { ready: true };
    }

    const [appMod, authMod, fsMod] = await Promise.all([
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/firebase-app.js`),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/firebase-auth.js`),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/firebase-firestore.js`)
    ]);

    this.sdk = { appMod, authMod, fsMod };
    this.app = appMod.getApps().length ? appMod.getApp() : appMod.initializeApp(this.config);
    this.auth = authMod.getAuth(this.app);
    this.db = this.config.firestoreDatabaseId
      ? fsMod.getFirestore(this.app, this.config.firestoreDatabaseId)
      : fsMod.getFirestore(this.app);

    return { ready: true };
  }

  async signInWithGoogle() {
    const init = await this.initialize();
    if (!init.ready) throw new Error(init.reason);
    const provider = new this.sdk.authMod.GoogleAuthProvider();
    const cred = await this.sdk.authMod.signInWithPopup(this.auth, provider);
    this.currentUser = cred.user;
    return cred.user;
  }

  async signOut() {
    if (!this.auth || !this.sdk) return;
    await this.sdk.authMod.signOut(this.auth);
    this.currentUser = null;
  }

  onAuthChange(callback) {
    if (!this.auth || !this.sdk) return () => {};
    return this.sdk.authMod.onAuthStateChanged(this.auth, (user) => {
      this.currentUser = user;
      callback(user);
    });
  }

  collectionPath(uid, name) {
    return ['users', uid, name];
  }

  async syncStateToCloud(state) {
    const init = await this.initialize();
    if (!init.ready) throw new Error(init.reason);
    if (!this.currentUser) throw new Error('يجب تسجيل الدخول أولاً قبل المزامنة السحابية');

    const { fsMod } = this.sdk;
    const uid = this.currentUser.uid;

    const ops = []; // { ref, data } upserts, then deletes applied via chunked batches
    const deletes = [];
    const pushDoc = (collection, docId, docData, opts = {}) => {
      const ref = fsMod.doc(this.db, 'users', uid, collection, docId);
      const clean = { ...docData, ownerUid: uid };
      // Firestore rules require timestamp types for createdAt/updatedAt/generatedAt.
      // Local entities store ISO strings; convert them (and any existing Timestamp
      // values pass through untouched). This preserves LWW ordering semantics.
      const toTs = (v) => {
        if (typeof v === 'string') {
          const ms = Date.parse(v);
          if (Number.isFinite(ms) && typeof fsMod.Timestamp?.fromMillis === 'function') return fsMod.Timestamp.fromMillis(ms);
        }
        return v;
      };
      for (const field of ['createdAt', 'updatedAt', 'generatedAt']) {
        if (field in clean) clean[field] = toTs(clean[field]);
      }
      if (opts.skipTimestamps && 'generatedAt' in clean) {
        // Reports keep their frozen generation time (as a Timestamp for rules).
        clean.generatedAt = toTs(clean.generatedAt);
      }
      if (!opts.skipTimestamps) {
        if (opts.timestampField !== null) clean[opts.timestampField || 'updatedAt'] = fsMod.serverTimestamp();
        if (opts.createdField !== null && !clean[opts.createdField || 'createdAt']) {
          clean[opts.createdField || 'createdAt'] = fsMod.serverTimestamp();
        }
      }
      ops.push({ ref, data: clean });
    };

    pushDoc('settings', 'profile', state.settings || {});
    for (const c of state.currencies || []) pushDoc('currencies', c.code, c);
    for (const cat of state.categories || []) pushDoc('categories', cat.id, cat);
    for (const src of state.income_sources || []) pushDoc('income_sources', src.id, src);
    for (const tx of state.transactions || []) pushDoc('transactions', tx.id, tx);
    for (const sv of state.savings_entries || []) pushDoc('savings_entries', sv.id, sv);
    for (const conversion of state.currency_conversions || []) pushDoc('currency_conversions', conversion.id, conversion);
    for (const debt of state.debts || []) pushDoc('debts', debt.id, debt);
    for (const ob of state.opening_balances || []) pushDoc('opening_balances', ob.id, ob);
    for (const closure of Object.values(state.month_closures || {})) {
      if (closure?.month) pushDoc('month_closures', closure.month, closure);
    }
    for (const goalKey of Object.keys(state.savings_goals || {})) {
      // goals ride inside the profile-adjacent collection via month key docs
      pushDoc('savings_goals', goalKey, { id: goalKey, month: goalKey, ...state.savings_goals[goalKey] }, { createdField: null });
    }
    for (const rep of Object.values(state.monthly_reports || {})) {
      pushDoc('monthly_reports', rep.id, rep, { timestampField: 'generatedAt', createdField: null, skipTimestamps: true });
    }
    for (const t of state.sync_tombstones || []) {
      if (t?.collection && t?.id) {
        const tombId = `${t.collection}_${t.id}`;
        pushDoc('sync_tombstones', tombId, { id: tombId, collection: t.collection, targetId: t.id, deletedAt: t.deletedAt || new Date().toISOString() }, { createdField: null });
        deletes.push(fsMod.doc(this.db, 'users', uid, t.collection, t.id));
      }
    }

    // Chunked commits (Firestore writeBatch limit is 500)
    try {
      for (let i = 0; i < ops.length; i += BATCH_LIMIT) {
        const batch = fsMod.writeBatch(this.db);
        for (const op of ops.slice(i, i + BATCH_LIMIT)) batch.set(op.ref, op.data);
        await batch.commit();
      }
      for (let i = 0; i < deletes.length; i += BATCH_LIMIT) {
        const batch = fsMod.writeBatch(this.db);
        for (const ref of deletes.slice(i, i + BATCH_LIMIT)) batch.delete(ref);
        await batch.commit();
      }
    } catch (err) {
      this.lastSyncError = String(err?.message || err);
      throw err;
    }
    this.lastSyncAt = new Date().toISOString();
    this.lastSyncError = null;
    return { syncedAt: this.lastSyncAt, operations: ops.length + deletes.length };
  }

  async fetchCollectionPaginated(collectionName) {
    const { fsMod } = this.sdk;
    const uid = this.currentUser.uid;
    const baseRef = fsMod.collection(this.db, 'users', uid, collectionName);
    const all = [];
    let lastDoc = null;
    for (;;) {
      const constraints = [fsMod.orderBy('__name__'), fsMod.limit(PAGE_SIZE)];
      if (lastDoc) constraints.push(fsMod.startAfter(lastDoc));
      const snap = await fsMod.getDocs(fsMod.query(baseRef, ...constraints));
      for (const d of snap.docs) all.push({ id: d.id, ...d.data() });
      if (snap.docs.length < PAGE_SIZE) break;
      lastDoc = snap.docs[snap.docs.length - 1];
    }
    return all;
  }

  async pullStateFromCloud() {
    const init = await this.initialize();
    if (!init.ready) throw new Error(init.reason);
    if (!this.currentUser) throw new Error('يجب تسجيل الدخول أولاً قبل جلب البيانات السحابية');

    const { fsMod } = this.sdk;
    const uid = this.currentUser.uid;
    const profileSnap = await fsMod.getDoc(fsMod.doc(this.db, 'users', uid, 'settings', 'profile'));

    const [currencies, categories, income_sources, transactions, savings_entries, currency_conversions, debts, opening_balances, monthClosuresList, savingsGoalsList, repList, tombstoneList] =
      await Promise.all([
        this.fetchCollectionPaginated('currencies'),
        this.fetchCollectionPaginated('categories'),
        this.fetchCollectionPaginated('income_sources'),
        this.fetchCollectionPaginated('transactions'),
        this.fetchCollectionPaginated('savings_entries'),
        this.fetchCollectionPaginated('currency_conversions'),
        this.fetchCollectionPaginated('debts'),
        this.fetchCollectionPaginated('opening_balances'),
        this.fetchCollectionPaginated('month_closures'),
        this.fetchCollectionPaginated('savings_goals').catch(() => []),
        this.fetchCollectionPaginated('monthly_reports'),
        this.fetchCollectionPaginated('sync_tombstones').catch(() => [])
      ]);

    const month_closures = {};
    for (const c of monthClosuresList) month_closures[c.month || c.id] = c;
    const savings_goals = {};
    for (const g of savingsGoalsList) savings_goals[g.month || g.id] = g;
    const monthly_reports = {};
    for (const r of repList) monthly_reports[r.id] = r;
    const sync_tombstones = tombstoneList.map((t) => ({
      collection: t.collection,
      id: t.targetId || t.id,
      deletedAt: typeof t.deletedAt === 'string' ? t.deletedAt : (t.deletedAt?.toDate ? t.deletedAt.toDate().toISOString() : new Date().toISOString())
    }));

    return {
      userId: uid,
      settings: profileSnap.exists() ? profileSnap.data() : undefined,
      currencies,
      categories,
      income_sources,
      transactions,
      savings_entries,
      currency_conversions,
      debts,
      opening_balances,
      month_closures,
      savings_goals,
      sync_tombstones,
      monthly_reports
    };
  }
}
