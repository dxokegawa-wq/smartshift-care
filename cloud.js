/**
 * SmartShift Care Cloud Sync
 * Firebase Authentication + Cloud Firestore
 * - core: smartshift/core (helpers, clients)
 * - day : smartshift_days/YYYY-MM-DD (visits, remark)
 * - member gate: smartshift_members/{uid}.active == true
 */
(function () {
    "use strict";

    const CONFIG_STORAGE_KEY = "ssc_firebase_config_v1";
    const DEVICE_STORAGE_KEY = "ssc_cloud_device_id_v1";
    const CORE_COLLECTION = "smartshift";
    const CORE_DOC = "core";
    const DAYS_COLLECTION = "smartshift_days";
    const MEMBERS_COLLECTION = "smartshift_members";

    let callbacks = {};
    let firebaseApp = null;
    let auth = null;
    let db = null;
    let currentUser = null;
    let memberActive = false;
    let initialized = false;
    let dataReady = false;
    let awaitingSeed = false;

    let unsubscribeCore = null;
    let unsubscribeDays = null;

    let coreReady = false;
    let daysReady = false;
    let latestCoreExists = false;
    let latestCoreData = { helpers: [], clients: [] };
    let latestDays = new Map();

    let remoteCoreHash = null;
    let remoteCoreRevision = 0;
    let remoteDayHashes = new Map();
    let remoteDayRevisions = new Map();

    let pendingState = null;
    let saveTimer = null;
    let saving = false;
    let lastConflictNoticeAt = 0;

    function emitStatus(status, detail = "") {
        if (callbacks.onStatus) callbacks.onStatus(status, detail);
    }

    function emitError(error, context = "") {
        console.error("[SmartShiftCloud]", context, error);
        if (callbacks.onError) callbacks.onError(error, context);
    }

    function getDeviceId() {
        let id = localStorage.getItem(DEVICE_STORAGE_KEY);
        if (!id) {
            id = (window.crypto && crypto.randomUUID)
                ? crypto.randomUUID()
                : `device_${Date.now()}_${Math.random().toString(16).slice(2)}`;
            localStorage.setItem(DEVICE_STORAGE_KEY, id);
        }
        return id;
    }

    function hasRequiredConfig(cfg) {
        return !!(cfg && cfg.apiKey && cfg.authDomain && cfg.projectId && cfg.appId);
    }

    function getStoredConfig() {
        try {
            const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
            return raw ? JSON.parse(raw) : null;
        } catch (e) {
            return null;
        }
    }

    function getConfig() {
        const fileConfig = window.SMARTSHIFT_FIREBASE_CONFIG || null;
        if (hasRequiredConfig(fileConfig)) return fileConfig;
        const stored = getStoredConfig();
        if (hasRequiredConfig(stored)) return stored;
        return null;
    }

    function parseConfigText(rawText) {
        const raw = (rawText || "").trim();
        if (!raw) throw new Error("Firebase設定を入力してください。");

        try {
            const parsed = JSON.parse(raw);
            if (!hasRequiredConfig(parsed)) throw new Error("必須項目が不足しています。");
            return parsed;
        } catch (jsonError) {
            const cfg = {};
            const keys = ["apiKey", "authDomain", "projectId", "storageBucket", "messagingSenderId", "appId", "measurementId"];
            keys.forEach(key => {
                const re = new RegExp(`${key}\\s*:\\s*[\"']([^\"']*)[\"']`);
                const match = raw.match(re);
                if (match) cfg[key] = match[1];
            });
            if (!hasRequiredConfig(cfg)) {
                throw new Error("Firebaseの firebaseConfig をそのまま貼り付けてください。");
            }
            return cfg;
        }
    }

    function saveConfigFromText(rawText) {
        const cfg = parseConfigText(rawText);
        localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(cfg));
        return cfg;
    }

    function clearStoredConfig() {
        localStorage.removeItem(CONFIG_STORAGE_KEY);
    }

    function deepClone(value) {
        return JSON.parse(JSON.stringify(value == null ? null : value));
    }

    function sortObject(value) {
        if (Array.isArray(value)) return value.map(sortObject);
        if (value && typeof value === "object") {
            const out = {};
            Object.keys(value).sort().forEach(k => {
                if (value[k] !== undefined) out[k] = sortObject(value[k]);
            });
            return out;
        }
        return value;
    }

    function hashValue(value) {
        return JSON.stringify(sortObject(value));
    }

    function stateToDayMap(state) {
        const map = new Map();
        const visits = Array.isArray(state.visits) ? state.visits : [];
        const remarks = state.dailyRemarks && typeof state.dailyRemarks === "object" ? state.dailyRemarks : {};

        visits.forEach(v => {
            const date = v && (v.date || v.day);
            if (!date) return;
            if (!map.has(date)) map.set(date, { visits: [], remark: "" });
            map.get(date).visits.push(deepClone(v));
        });

        Object.keys(remarks).forEach(date => {
            if (!map.has(date)) map.set(date, { visits: [], remark: "" });
            map.get(date).remark = remarks[date] || "";
        });

        return map;
    }

    function dayDataForHash(data) {
        return {
            visits: Array.isArray(data && data.visits) ? data.visits : [],
            remark: (data && data.remark) || ""
        };
    }

    function coreDataForHash(data) {
        return {
            helpers: Array.isArray(data && data.helpers) ? data.helpers : [],
            clients: Array.isArray(data && data.clients) ? data.clients : []
        };
    }

    function buildCloudState() {
        const visits = [];
        const dailyRemarks = {};
        [...latestDays.keys()].sort().forEach(date => {
            const d = latestDays.get(date) || {};
            (Array.isArray(d.visits) ? d.visits : []).forEach(v => visits.push(deepClone(v)));
            if (d.remark) dailyRemarks[date] = d.remark;
        });
        return {
            helpers: deepClone(latestCoreData.helpers || []),
            clients: deepClone(latestCoreData.clients || []),
            visits,
            dailyRemarks
        };
    }

    function cleanupListeners() {
        if (unsubscribeCore) unsubscribeCore();
        if (unsubscribeDays) unsubscribeDays();
        unsubscribeCore = null;
        unsubscribeDays = null;
        coreReady = false;
        daysReady = false;
        latestDays = new Map();
        remoteDayHashes = new Map();
        remoteDayRevisions = new Map();
        dataReady = false;
        awaitingSeed = false;
    }

    function maybeEmitCloudState() {
        if (!coreReady || !daysReady) return;

        const cloudHasData = latestCoreExists || latestDays.size > 0;
        if (!cloudHasData) {
            dataReady = false;
            awaitingSeed = true;
            emitStatus("empty", "クラウドに初期データがありません。");
            if (callbacks.onEmpty) callbacks.onEmpty();
            return;
        }

        awaitingSeed = false;
        dataReady = true;
        emitStatus("ready", "クラウドと同期しています。");
        if (callbacks.onState) callbacks.onState(buildCloudState());
    }

    async function verifyMembership(user) {
        const memberRef = db.collection(MEMBERS_COLLECTION).doc(user.uid);
        const memberSnap = await memberRef.get();
        return memberSnap.exists && memberSnap.data() && memberSnap.data().active === true;
    }

    function startDataListeners() {
        cleanupListeners();
        emitStatus("loading", "共有データを読み込んでいます。");

        const coreRef = db.collection(CORE_COLLECTION).doc(CORE_DOC);
        unsubscribeCore = coreRef.onSnapshot(snap => {
            latestCoreExists = snap.exists;
            const raw = snap.exists ? snap.data() : {};
            latestCoreData = coreDataForHash(raw || {});
            remoteCoreRevision = snap.exists ? Number(raw.revision || 0) : 0;
            remoteCoreHash = snap.exists ? hashValue(latestCoreData) : hashValue(coreDataForHash({}));
            coreReady = true;
            maybeEmitCloudState();
        }, error => {
            emitStatus("error", "共有データの読込に失敗しました。");
            emitError(error, "core listener");
        });

        unsubscribeDays = db.collection(DAYS_COLLECTION).onSnapshot(querySnap => {
            const nextDays = new Map();
            const nextHashes = new Map();
            const nextRevisions = new Map();
            querySnap.forEach(doc => {
                const raw = doc.data() || {};
                const clean = dayDataForHash(raw);
                nextDays.set(doc.id, clean);
                nextHashes.set(doc.id, hashValue(clean));
                nextRevisions.set(doc.id, Number(raw.revision || 0));
            });
            latestDays = nextDays;
            remoteDayHashes = nextHashes;
            remoteDayRevisions = nextRevisions;
            daysReady = true;
            maybeEmitCloudState();
        }, error => {
            emitStatus("error", "日別データの読込に失敗しました。");
            emitError(error, "days listener");
        });
    }

    async function handleAuthUser(user) {
        cleanupListeners();
        currentUser = user || null;
        memberActive = false;

        if (callbacks.onAuthChange) callbacks.onAuthChange(currentUser);

        if (!currentUser) {
            emitStatus("signed_out", "ログインすると複数PCで共有できます。");
            return;
        }

        emitStatus("checking_access", "利用権限を確認しています。");
        try {
            memberActive = await verifyMembership(currentUser);
            if (!memberActive) {
                emitStatus("access_denied", "このアカウントには利用権限がありません。");
                if (callbacks.onAccessDenied) callbacks.onAccessDenied(currentUser);
                return;
            }
            startDataListeners();
        } catch (error) {
            emitStatus("error", "利用権限の確認に失敗しました。");
            emitError(error, "membership check");
        }
    }

    async function init(cbs = {}) {
        callbacks = cbs || {};
        if (initialized) return true;

        if (!window.firebase) {
            emitStatus("sdk_error", "Firebase SDKを読み込めませんでした。");
            return false;
        }

        const cfg = getConfig();
        if (!cfg) {
            emitStatus("config_missing", "Firebase設定が未登録です。");
            if (callbacks.onConfigMissing) callbacks.onConfigMissing();
            return false;
        }

        if (location.protocol === "file:") {
            emitStatus("file_protocol", "クラウド版はGitHub Pages等のhttps://で開いてください。");
        }

        try {
            firebaseApp = firebase.apps && firebase.apps.length ? firebase.app() : firebase.initializeApp(cfg);
            auth = firebase.auth();
            db = firebase.firestore();
            initialized = true;

            try {
                await auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL);
            } catch (e) {
                console.warn("Auth persistence unavailable", e);
            }

            try {
                if (db.enablePersistence) await db.enablePersistence({ synchronizeTabs: true });
            } catch (e) {
                console.warn("Firestore persistence unavailable", e);
            }

            auth.onAuthStateChanged(handleAuthUser);

            window.addEventListener("offline", () => {
                if (currentUser && memberActive) emitStatus("offline", "オフラインです。復帰後に同期します。");
            });
            window.addEventListener("online", () => {
                if (currentUser && memberActive) {
                    emitStatus(dataReady ? "ready" : "loading", "オンラインに復帰しました。");
                    if (pendingState) {
                        clearTimeout(saveTimer);
                        saveTimer = setTimeout(flushSave, 250);
                    }
                }
            });
            return true;
        } catch (error) {
            emitStatus("error", "Firebaseの初期化に失敗しました。");
            emitError(error, "init");
            return false;
        }
    }

    async function signIn(email, password) {
        if (!initialized || !auth) throw new Error("Firebase設定が完了していません。");
        emitStatus("signing_in", "ログインしています。");
        return auth.signInWithEmailAndPassword((email || "").trim(), password || "");
    }

    async function signOut() {
        if (!auth) return;
        await auth.signOut();
    }

    async function writeCoreTransactional(coreData, force = false) {
        const ref = db.collection(CORE_COLLECTION).doc(CORE_DOC);
        const desired = coreDataForHash(coreData);
        const desiredHash = hashValue(desired);
        if (!force && desiredHash === remoteCoreHash) return;
        const expectedRevision = remoteCoreRevision || 0;

        const newRevision = await db.runTransaction(async tx => {
            const snap = await tx.get(ref);
            const currentRevision = snap.exists ? Number((snap.data() || {}).revision || 0) : 0;
            if (!force && currentRevision !== expectedRevision) {
                const err = new Error("SSC_CONFLICT_CORE");
                err.sscConflict = true;
                throw err;
            }
            const nextRevision = currentRevision + 1;
            tx.set(ref, {
                helpers: deepClone(desired.helpers),
                clients: deepClone(desired.clients),
                revision: nextRevision,
                updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
                updatedBy: currentUser ? (currentUser.email || currentUser.uid) : "unknown",
                updatedByUid: currentUser ? currentUser.uid : "",
                updatedByDevice: getDeviceId()
            });
            return nextRevision;
        });

        remoteCoreRevision = newRevision;
        remoteCoreHash = desiredHash;
        latestCoreExists = true;
        latestCoreData = desired;
    }

    async function writeDayTransactional(date, dayData, force = false) {
        const ref = db.collection(DAYS_COLLECTION).doc(date);
        const clean = dayDataForHash(dayData);
        const desiredHash = hashValue(clean);
        const remoteHash = remoteDayHashes.has(date)
            ? remoteDayHashes.get(date)
            : hashValue(dayDataForHash({}));
        if (!force && desiredHash === remoteHash) return;
        const expectedRevision = remoteDayRevisions.get(date) || 0;

        const newRevision = await db.runTransaction(async tx => {
            const snap = await tx.get(ref);
            const currentRevision = snap.exists ? Number((snap.data() || {}).revision || 0) : 0;
            if (!force && currentRevision !== expectedRevision) {
                const err = new Error(`SSC_CONFLICT_DAY:${date}`);
                err.sscConflict = true;
                err.sscDate = date;
                throw err;
            }
            const nextRevision = currentRevision + 1;
            tx.set(ref, {
                visits: deepClone(clean.visits),
                remark: clean.remark,
                revision: nextRevision,
                updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
                updatedBy: currentUser ? (currentUser.email || currentUser.uid) : "unknown",
                updatedByUid: currentUser ? currentUser.uid : "",
                updatedByDevice: getDeviceId()
            });
            return nextRevision;
        });

        remoteDayRevisions.set(date, newRevision);
        remoteDayHashes.set(date, desiredHash);
        latestDays.set(date, clean);
    }

    async function flushSave() {
        if (saving || !pendingState || !dataReady || !memberActive || !currentUser || !db) return;
        saving = true;
        const state = deepClone(pendingState);
        pendingState = null;
        emitStatus("saving", "変更をクラウドへ保存しています。");

        try {
            await writeCoreTransactional({ helpers: state.helpers || [], clients: state.clients || [] });

            const localDays = stateToDayMap(state);
            const allDates = new Set([...localDays.keys(), ...remoteDayHashes.keys()]);
            const dates = [...allDates].sort();
            for (const date of dates) {
                const data = localDays.get(date) || { visits: [], remark: "" };
                await writeDayTransactional(date, data);
            }

            emitStatus("saved", "クラウドへ保存しました。");
            setTimeout(() => {
                if (!saving && dataReady && navigator.onLine !== false) emitStatus("ready", "クラウドと同期しています。");
            }, 900);
        } catch (error) {
            if (error && error.sscConflict) {
                emitStatus("conflict", "他のPCで先に更新されました。最新データを再取得しています。");
                const now = Date.now();
                if (now - lastConflictNoticeAt > 5000) {
                    lastConflictNoticeAt = now;
                    if (callbacks.onConflict) callbacks.onConflict(error);
                }
            } else if (navigator.onLine === false || (error && ["unavailable", "deadline-exceeded", "network-request-failed"].some(k => String(error.code || error.message || "").includes(k)))) {
                // Firestore transactionはオフライン時に完了できないため、状態を保持してオンライン復帰時に再送します。
                pendingState = state;
                emitStatus("offline", "オフラインのため変更を保留しています。オンライン復帰後に再同期します。");
            } else {
                emitStatus("error", "クラウド保存に失敗しました。");
                emitError(error, "flush save");
            }
        } finally {
            saving = false;
            if (pendingState) {
                clearTimeout(saveTimer);
                saveTimer = setTimeout(flushSave, 700);
            }
        }
    }

    function scheduleSave(state) {
        if (!state) return;
        pendingState = deepClone(state);
        if (!dataReady || !memberActive || !currentUser) return;
        clearTimeout(saveTimer);
        saveTimer = setTimeout(flushSave, 650);
    }

    async function seed(state, empty = false) {
        if (!db || !currentUser || !memberActive) throw new Error("クラウドへ接続されていません。");
        emitStatus("saving", empty ? "空の共有データを作成しています。" : "このPCのデータを初期登録しています。");
        const source = empty ? { helpers: [], clients: [], visits: [], dailyRemarks: {} } : deepClone(state || {});
        try {
            await writeCoreTransactional({ helpers: source.helpers || [], clients: source.clients || [] }, true);
            const days = stateToDayMap(source);
            for (const [date, data] of [...days.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
                await writeDayTransactional(date, data, true);
            }
            awaitingSeed = false;
            dataReady = true;
            emitStatus("ready", "クラウドの初期登録が完了しました。");
            return true;
        } catch (error) {
            emitStatus("error", "クラウドの初期登録に失敗しました。");
            emitError(error, "seed");
            throw error;
        }
    }

    function getUser() {
        return currentUser;
    }

    function isReady() {
        return dataReady && memberActive && !!currentUser;
    }

    function isAwaitingSeed() {
        return awaitingSeed;
    }

    window.SmartShiftCloud = {
        init,
        getConfig,
        hasRequiredConfig,
        parseConfigText,
        saveConfigFromText,
        clearStoredConfig,
        signIn,
        signOut,
        scheduleSave,
        seed,
        getUser,
        isReady,
        isAwaitingSeed
    };
})();
