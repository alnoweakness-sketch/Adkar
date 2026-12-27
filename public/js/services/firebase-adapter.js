/**
 * Pluggable Firebase Authentication & Cloud Firestore Adapter for Adkar Finance.
 *
 * When no Firebase configuration is provided (via /api/runtime-config or runtime injection),
 * the application operates seamlessly in LocalStorage mode with zero errors.
 *
 * Firestore paths mirror the approved data model:
 *   users/{userId}/settings/profile
 *   users/{userId}/transactions/{transactionId}
 *   users/{userId}/savings_entries/{savingId}
 *   users/{userId}/currency_conversions/{conversionId}
 *   users/{userId}/income_sources/{sourceId}
 *   users/{userId}/categories/{categoryId}
 *   users/{userId}/currencies/{currencyCode}
 *   users/{userId}/monthly_reports/{reportId}
 */

const FIREBASE_SDK_VERSION = '11.4.0';

export class FirebaseAdapter {
  constructor() {
    this.config = null;
    this.mode = 'local';
    this.app = null;
    this.auth = null;
    this.db = null;
    this.sdk = null;
    this.currentUser = null;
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

  async syncStateToCloud(state) {
    const init = await this.initialize();
    if (!init.ready) throw new Error(init.reason);
    if (!this.currentUser) throw new Error('يجب تسجيل الدخول أولاً قبل المزامنة السحابية');

    const { fsMod } = this.sdk;
    const uid = this.currentUser.uid;
    const batch = fsMod.writeBatch(this.db);

    const upsertWithTimestamps = async (ref, docData, { timestampField = 'updatedAt', createdField = 'createdAt' } = {}) => {
      const snap = await fsMod.getDoc(ref);
      const clean = { ...docData, ownerUid: uid };
      if (snap.exists()) {
        if (createdField && snap.data()[createdField]) {
          clean[createdField] = snap.data()[createdField];
        }
        clean[timestampField] = fsMod.serverTimestamp();
        batch.set(ref, clean);
      } else {
        if (createdField) clean[createdField] = fsMod.serverTimestamp();
        clean[timestampField] = fsMod.serverTimestamp();
        batch.set(ref, clean);
      }
    };

    const jobs = [];
    jobs.push(upsertWithTimestamps(fsMod.doc(this.db, 'users', uid, 'settings', 'profile'), state.settings));

    for (const c of state.currencies || []) {
      jobs.push(upsertWithTimestamps(fsMod.doc(this.db, 'users', uid, 'currencies', c.code), c));
    }
    for (const cat of state.categories || []) {
      jobs.push(upsertWithTimestamps(fsMod.doc(this.db, 'users', uid, 'categories', cat.id), cat));
    }
    for (const src of state.income_sources || []) {
      jobs.push(upsertWithTimestamps(fsMod.doc(this.db, 'users', uid, 'income_sources', src.id), src));
    }
    for (const tx of state.transactions || []) {
      jobs.push(upsertWithTimestamps(fsMod.doc(this.db, 'users', uid, 'transactions', tx.id), tx));
    }
    for (const sv of state.savings_entries || []) {
      jobs.push(upsertWithTimestamps(fsMod.doc(this.db, 'users', uid, 'savings_entries', sv.id), sv));
    }
    for (const conversion of state.currency_conversions || []) {
      jobs.push(upsertWithTimestamps(fsMod.doc(this.db, 'users', uid, 'currency_conversions', conversion.id), conversion));
    }
    const conversionCollection = fsMod.collection(this.db, 'users', uid, 'currency_conversions');
    const cloudConversions = await fsMod.getDocs(fsMod.query(conversionCollection, fsMod.limit(1000)));
    const localConversionIds = new Set((state.currency_conversions || []).map((conversion) => conversion.id));
    const deletedConversions = cloudConversions.docs.filter((conversion) => !localConversionIds.has(conversion.id));
    for (const rep of Object.values(state.monthly_reports || {})) {
      jobs.push(
        upsertWithTimestamps(fsMod.doc(this.db, 'users', uid, 'monthly_reports', rep.id), rep, {
          timestampField: 'generatedAt',
          createdField: null
        })
      );
    }

    await Promise.all(jobs);
    await batch.commit();
    await Promise.all(deletedConversions.map((conversion) => fsMod.deleteDoc(conversion.ref)));
    return { syncedAt: new Date().toISOString() };
  }

  async pullStateFromCloud() {
    const init = await this.initialize();
    if (!init.ready) throw new Error(init.reason);
    if (!this.currentUser) throw new Error('يجب تسجيل الدخول أولاً قبل جلب البيانات السحابية');

    const { fsMod } = this.sdk;
    const uid = this.currentUser.uid;
    const [profileSnap, curSnap, catSnap, srcSnap, txSnap, svSnap, conversionSnap, repSnap] = await Promise.all([
      fsMod.getDoc(fsMod.doc(this.db, 'users', uid, 'settings', 'profile')),
      fsMod.getDocs(fsMod.query(fsMod.collection(this.db, 'users', uid, 'currencies'), fsMod.limit(50))),
      fsMod.getDocs(fsMod.query(fsMod.collection(this.db, 'users', uid, 'categories'), fsMod.limit(100))),
      fsMod.getDocs(fsMod.query(fsMod.collection(this.db, 'users', uid, 'income_sources'), fsMod.limit(100))),
      fsMod.getDocs(fsMod.query(fsMod.collection(this.db, 'users', uid, 'transactions'), fsMod.limit(1000))),
      fsMod.getDocs(fsMod.query(fsMod.collection(this.db, 'users', uid, 'savings_entries'), fsMod.limit(1000))),
      fsMod.getDocs(fsMod.query(fsMod.collection(this.db, 'users', uid, 'currency_conversions'), fsMod.limit(1000))),
      fsMod.getDocs(fsMod.query(fsMod.collection(this.db, 'users', uid, 'monthly_reports'), fsMod.limit(60)))
    ]);

    const monthly_reports = {};
    repSnap.docs.forEach((d) => {
      monthly_reports[d.id] = { id: d.id, ...d.data() };
    });

    return {
      userId: uid,
      settings: profileSnap.exists() ? profileSnap.data() : undefined,
      currencies: curSnap.docs.map((d) => d.data()),
      categories: catSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
      income_sources: srcSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
      transactions: txSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
      savings_entries: svSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
      currency_conversions: conversionSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
      monthly_reports
    };
  }
}
