/**
 * SmartShift Care - Caregiving Shift Scheduler Logic
 * Enhanced: Client Master, Double Helper, Time Patterns
 */

let helpers = [];
let visits = [];
let clients = []; // 利用者追加
let currentDate = (() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
})();
let dragSrcEl = null;
let helperFitMode = true;
let spotEntryMode = false;
let returnToClientListAfterEdit = false;
let returnToSuspendedAfterEdit = false;

// 利用者編集モーダル内の一時データ
let tempSuspensionPeriods = [];
let tempCancellationDates = [];
let tempTemporaryChanges = [];

// クラウド共有状態
let applyingCloudSnapshot = false;
let cloudStatusCode = "local_only";
let cloudEmptyDetected = false;
let cloudAccessDeniedUser = null;

const MIN_TRAVEL_TIME_MINUTES = 15;
const TIMELINE_START_HOUR = 7.5;
const TIMELINE_END_HOUR = 18.5;
const TIMELINE_TOTAL_MINUTES = (TIMELINE_END_HOUR - TIMELINE_START_HOUR) * 60;

// 登録・パート・アルバイト等は、AI自動作成では固定訪問先だけを担当する。
function isFixedRouteRole(roleText) {
    const role = (roleText || "").replace(/\s/g, "");
    return /(登録|パート|アルバイト|バイト|非常勤)/.test(role);
}

function isFixedRouteHelper(helper) {
    return !!helper && isFixedRouteRole(helper.role);
}

function resolveVisitClientId(visit) {
    if (!visit) return null;
    if (visit.clientMasterId && clients.some(c => c.id === visit.clientMasterId)) return visit.clientMasterId;
    const matched = clients.find(c => c.name === visit.clientName);
    return matched ? matched.id : null;
}

function inferFixedClientIdsForHelper(helper) {
    const ids = new Set();
    visits.forEach(v => {
        if (v.helperId !== helper.id && v.helper2Id !== helper.id) return;
        const clientId = resolveVisitClientId(v);
        if (clientId) ids.add(clientId);
    });
    return [...ids];
}

function canAutoAssignHelperToVisit(helper, visit, clientMaster = null) {
    if (!isFixedRouteHelper(helper)) return true;
    // 登録・パート等は、明示的に固定訪問先を保存した場合だけAI割り当て対象にする。
    if (helper.fixedClientIdsConfigured !== true) return false;
    const fixedIds = Array.isArray(helper.fixedClientIds) ? helper.fixedClientIds : [];
    if (fixedIds.length === 0) return false;
    const clientId = (clientMaster && clientMaster.id) || resolveVisitClientId(visit);
    return !!clientId && fixedIds.includes(clientId);
}

function getConfiguredFixedRouteHelperIdsForVisit(visit, clientMaster = null) {
    const clientId = (clientMaster && clientMaster.id) || resolveVisitClientId(visit);
    if (!clientId) return [];
    return helpers
        .filter(h => isFixedRouteHelper(h) && h.fixedClientIdsConfigured === true && Array.isArray(h.fixedClientIds) && h.fixedClientIds.includes(clientId))
        .map(h => h.id);
}

document.addEventListener("DOMContentLoaded", () => {
    loadInitialData();
    setupEventListeners();
    updateDateUI();
    initCloudSharing();
    lucide.createIcons();
});

function normalizeDataStructures() {
    helpers.forEach(h => {
        if (!Array.isArray(h.requestedOffDays)) h.requestedOffDays = [];
        if (!Array.isArray(h.extraWorkDays)) h.extraWorkDays = [];
    });

    visits.forEach(v => {
        if (!v.helper2Id) v.helper2Id = null;
        if (!v.clientMasterId) v.clientMasterId = null;
        if (!v.patternId) v.patternId = null;
        if (!v.temporaryChangeId) v.temporaryChangeId = null;
        if (v.isTemporaryChange === undefined) v.isTemporaryChange = false;
        if (v.isSpot === undefined) v.isSpot = !v.clientMasterId;
    });

    clients.forEach(c => {
        if (!Array.isArray(c.timePatterns)) c.timePatterns = [];
        c.timePatterns.forEach(p => {
            if (!Array.isArray(p.weekdays)) p.weekdays = p.weekday ? [p.weekday] : [];
            p.weekdays = [...new Set(p.weekdays.filter(Boolean))];
            p.weekday = p.weekdays[0] || p.weekday || "";
        });
        if (!Array.isArray(c.visitWeekdays)) c.visitWeekdays = [];
        const patternDays = [...new Set(c.timePatterns.flatMap(p => (p.weekdays && p.weekdays.length ? p.weekdays : [p.weekday]).filter(Boolean)))];
        if (patternDays.length) c.visitWeekdays = patternDays;
        if (!Array.isArray(c.availableHelperIds)) c.availableHelperIds = [];
        if (!Array.isArray(c.suspensionPeriods)) c.suspensionPeriods = [];
        if (!Array.isArray(c.cancellationDates)) c.cancellationDates = [];
        if (!Array.isArray(c.temporaryChanges)) c.temporaryChanges = [];
        if (!c.kana) c.kana = "";
        if (!c.serviceEndDate) c.serviceEndDate = "";
    });

    // 固定訪問先は「手動で設定したものだけ」を有効にする。
    // 旧版では過去担当から自動補完していたため、fixedClientIdsConfigured がない旧データは
    // 一度「未設定」に戻す。これにより過去担当が勝手に固定担当扱いされることを防ぐ。
    helpers.forEach(h => {
        if (!isFixedRouteHelper(h)) {
            h.fixedClientIds = [];
            h.fixedClientIdsConfigured = false;
            return;
        }

        if (h.fixedClientIdsConfigured === true) {
            h.fixedClientIds = Array.isArray(h.fixedClientIds)
                ? h.fixedClientIds.filter(id => clients.some(c => c.id === id))
                : [];
        } else {
            h.fixedClientIds = [];
            h.fixedClientIdsConfigured = false;
        }
    });
}

function loadInitialData() {
    const cachedHelpers = localStorage.getItem("care_helpers");
    const cachedVisits = localStorage.getItem("care_visits");
    const cachedClients = localStorage.getItem("care_clients");

    if (cachedHelpers) {
        helpers = JSON.parse(cachedHelpers);
        visits = cachedVisits ? JSON.parse(cachedVisits) : [];
        clients = cachedClients ? JSON.parse(cachedClients) : [];
    } else {
        helpers = [];
        visits = [];
        clients = [];
        saveState();
    }
    normalizeDataStructures();
    saveState();
}

function getDailyRemarksStore() {
    let store = {};
    try { store = JSON.parse(localStorage.getItem("care_daily_remarks") || "{}"); } catch(e) {}
    return store && typeof store === "object" ? store : {};
}

function setDailyRemarksStore(store) {
    localStorage.setItem("care_daily_remarks", JSON.stringify(store || {}));
}

function getCloudSnapshot() {
    return {
        helpers: JSON.parse(JSON.stringify(helpers || [])),
        visits: JSON.parse(JSON.stringify(visits || [])),
        clients: JSON.parse(JSON.stringify(clients || [])),
        dailyRemarks: getDailyRemarksStore()
    };
}

function hasMeaningfulLocalData() {
    const remarks = getDailyRemarksStore();
    return helpers.length > 0 || visits.length > 0 || clients.length > 0 || Object.keys(remarks).some(k => !!remarks[k]);
}

function scheduleCloudSave() {
    if (applyingCloudSnapshot) return;
    if (window.SmartShiftCloud && SmartShiftCloud.scheduleSave) {
        SmartShiftCloud.scheduleSave(getCloudSnapshot());
    }
}

function saveState() {
    localStorage.setItem("care_helpers", JSON.stringify(helpers));
    localStorage.setItem("care_visits", JSON.stringify(visits));
    localStorage.setItem("care_clients", JSON.stringify(clients));
    scheduleCloudSave();
}

function applyCloudSnapshot(state) {
    if (!state) return;
    applyingCloudSnapshot = true;
    try {
        helpers = Array.isArray(state.helpers) ? state.helpers : [];
        visits = Array.isArray(state.visits) ? state.visits : [];
        clients = Array.isArray(state.clients) ? state.clients : [];
        setDailyRemarksStore(state.dailyRemarks || {});
        normalizeDataStructures();
        localStorage.setItem("care_helpers", JSON.stringify(helpers));
        localStorage.setItem("care_visits", JSON.stringify(visits));
        localStorage.setItem("care_clients", JSON.stringify(clients));
        updateDateUI();
    } finally {
        applyingCloudSnapshot = false;
    }
    // 当日の曜日パターンから自動生成された予定があればクラウドへ反映。
    scheduleCloudSave();
}

function formatTime(timeStr) {
    if (!timeStr) return "00:00";
    let normalized = timeStr.replace(/：/g, ':').trim();
    let parts = normalized.split(':');
    if (parts.length === 2) {
        let h = parts[0].padStart(2, '0');
        let m = parts[1].padEnd(2, '0');
        return `${h}:${m}`;
    }
    return timeStr;
}


// ヘルパーカード内では稼働時間を省スペース表記にする
function formatWorkHoursForCard(workHoursStr) {
    if (!workHoursStr) return '-';
    return workHoursStr
        .replace(/：/g, ':')
        .replace(/\s*[－ー~〜-]\s*/g, '–')
        .replace(/\s*[、，,]\s*/g, '/')
        .replace(/\s+/g, ' ')
        .trim();
}

function timeToTimelineMinutes(timeStr) {
    let parts = timeStr.split(':').map(Number);
    return (parts[0] * 60 + parts[1]) - (TIMELINE_START_HOUR * 60);
}

function timeToAbsoluteMinutes(timeStr) {
    let parts = timeStr.split(':').map(Number);
    return parts[0] * 60 + parts[1];
}

function updateDateUI() {
    document.getElementById("current-date-input").value = currentDate;
    const d = new Date(currentDate);
    const days = ["日", "月", "火", "水", "木", "金", "土"];
    document.getElementById("current-day-display").innerText = `(${days[d.getDay()]})`;
    autoAddTodayVisits();
    render();
    const dr = document.getElementById("daily-remarks-input");
    if (dr) dr.value = loadDailyRemark();
}

// =====================
// 備考保存
// =====================
// 日ごとの備考（その日全体のメモ）をlocalStorageに保存
function saveDailyRemark(text) {
    const store = getDailyRemarksStore();
    store[currentDate] = text;
    setDailyRemarksStore(store);
    scheduleCloudSave();
}

function loadDailyRemark() {
    const store = getDailyRemarksStore();
    return store[currentDate] || '';
}

// =====================
// クラウド共有（Firebase）
// =====================
function setCloudStatus(status, detail = "") {
    cloudStatusCode = status;
    const button = document.getElementById("btn-cloud-status");
    const label = document.getElementById("cloud-status-label");
    const banner = document.getElementById("cloud-sync-banner");
    const bannerText = document.getElementById("cloud-sync-banner-text");
    const modalStatus = document.getElementById("cloud-modal-status");

    const table = {
        config_missing: ["クラウド設定", "warn", "Firebase設定が未登録です。このPC内にのみ保存されています。"],
        file_protocol: ["公開URL必要", "warn", "クラウド共有版は GitHub Pages など https:// のURLで開いてください。"],
        sdk_error: ["接続不可", "error", "Firebase SDKを読み込めません。インターネット接続を確認してください。"],
        signed_out: ["未ログイン", "warn", "未ログインのため、他のPCとは同期されていません。"],
        signing_in: ["ログイン中", "syncing", detail || "ログインしています。"],
        checking_access: ["権限確認中", "syncing", detail || "利用権限を確認しています。"],
        loading: ["読込中", "syncing", detail || "共有データを読み込んでいます。"],
        empty: ["初期登録待ち", "warn", "クラウドに初期データがありません。このPCのデータを初期登録してください。"],
        saving: ["同期中", "syncing", detail || "クラウドへ保存しています。"],
        saved: ["同期済", "ok", detail || "クラウドへ保存しました。"],
        ready: ["同期済", "ok", detail || "クラウドと同期しています。"],
        offline: ["オフライン", "warn", detail || "現在オフラインです。オンライン復帰後に同期します。"],
        conflict: ["更新競合", "error", detail || "他のPCで先に更新されました。最新データを確認してください。"],
        access_denied: ["権限なし", "error", detail || "このアカウントには利用権限がありません。"],
        error: ["同期エラー", "error", detail || "クラウド同期でエラーが発生しました。"],
        local_only: ["このPCのみ", "warn", "現在はこのPCだけに保存されています。"]
    };
    const [text, cssClass, message] = table[status] || [status, "warn", detail || status];

    if (label) label.textContent = text;
    if (button) {
        button.classList.remove("cloud-ok", "cloud-warn", "cloud-error", "cloud-syncing");
        button.classList.add(`cloud-${cssClass}`);
        button.title = message;
    }
    if (banner) {
        const hide = status === "ready" || status === "saved";
        banner.classList.toggle("hidden", hide);
        banner.classList.remove("cloud-ok", "cloud-warn", "cloud-error", "cloud-syncing");
        banner.classList.add(`cloud-${cssClass}`);
    }
    if (bannerText) bannerText.textContent = message;
    if (modalStatus) modalStatus.textContent = message;

    // クラウド共有版は未ログイン時にログイン画面を自動表示する
    // （GitHub Pagesで開いたのにローカル版として使い続ける事故を防ぐ）
    if (status === "signed_out") {
        setTimeout(() => {
            const overlay = document.getElementById("modal-overlay-cloud");
            if (overlay && !overlay.classList.contains("show")) openCloudModal();
        }, 0);
    }
}

function updateCloudAuthUI(user) {
    const emailEl = document.getElementById("cloud-current-user");
    const uidEl = document.getElementById("cloud-current-uid");
    const loginPanel = document.getElementById("cloud-login-panel");
    const signedPanel = document.getElementById("cloud-signed-panel");
    if (emailEl) emailEl.textContent = user ? (user.email || "ログイン済み") : "未ログイン";
    if (uidEl) uidEl.textContent = user ? user.uid : "-";
    if (loginPanel) loginPanel.style.display = user ? "none" : "block";
    if (signedPanel) signedPanel.style.display = user ? "block" : "none";
}

function openCloudModal() {
    const overlay = document.getElementById("modal-overlay-cloud");
    if (!overlay) return;
    const cfg = window.SmartShiftCloud && SmartShiftCloud.getConfig ? SmartShiftCloud.getConfig() : null;
    const cfgText = document.getElementById("cloud-config-json");
    if (cfgText && cfg) cfgText.value = JSON.stringify(cfg, null, 2);
    const emptyPanel = document.getElementById("cloud-empty-panel");
    if (emptyPanel) emptyPanel.style.display = cloudEmptyDetected ? "block" : "none";
    const denied = document.getElementById("cloud-denied-panel");
    if (denied) denied.style.display = cloudAccessDeniedUser ? "block" : "none";
    updateCloudAuthUI(window.SmartShiftCloud && SmartShiftCloud.getUser ? SmartShiftCloud.getUser() : null);
    overlay.classList.add("show");
    if (window.lucide) lucide.createIcons();
}

function closeCloudModal() {
    const overlay = document.getElementById("modal-overlay-cloud");
    if (overlay) overlay.classList.remove("show");
}

function translateCloudLoginError(err) {
    const code = err && err.code ? err.code : "";
    if (code.includes("invalid-credential") || code.includes("wrong-password") || code.includes("user-not-found")) return "メールアドレスまたはパスワードが違います。";
    if (code.includes("too-many-requests")) return "ログイン試行回数が多すぎます。しばらく待ってから再試行してください。";
    if (code.includes("network-request-failed")) return "ネットワークに接続できません。";
    if (code.includes("unauthorized-domain")) return "このURLがFirebaseの認証許可ドメインに登録されていません。";
    return (err && err.message) ? err.message : "ログインに失敗しました。";
}

async function initCloudSharing() {
    const statusBtn = document.getElementById("btn-cloud-status");
    if (statusBtn) statusBtn.addEventListener("click", openCloudModal);
    const closeBtn = document.getElementById("btn-close-cloud-modal");
    if (closeBtn) closeBtn.addEventListener("click", closeCloudModal);

    const loginBtn = document.getElementById("btn-cloud-login");
    if (loginBtn) loginBtn.addEventListener("click", async () => {
        const email = document.getElementById("cloud-login-email").value.trim();
        const password = document.getElementById("cloud-login-password").value;
        if (!email || !password) return alert("メールアドレスとパスワードを入力してください。");
        try {
            await SmartShiftCloud.signIn(email, password);
            document.getElementById("cloud-login-password").value = "";
        } catch (err) {
            alert(translateCloudLoginError(err));
        }
    });

    const logoutBtn = document.getElementById("btn-cloud-logout");
    if (logoutBtn) logoutBtn.addEventListener("click", async () => {
        if (!confirm("クラウドからログアウトしますか？")) return;
        await SmartShiftCloud.signOut();
    });

    const configBtn = document.getElementById("btn-cloud-save-config");
    if (configBtn) configBtn.addEventListener("click", () => {
        const raw = document.getElementById("cloud-config-json").value;
        try {
            SmartShiftCloud.saveConfigFromText(raw);
            alert("Firebase設定を保存しました。ページを再読み込みします。");
            location.reload();
        } catch (err) {
            alert(err.message || "Firebase設定を確認してください。");
        }
    });

    const clearConfigBtn = document.getElementById("btn-cloud-clear-config");
    if (clearConfigBtn) clearConfigBtn.addEventListener("click", () => {
        if (!confirm("このPCに保存したFirebase設定を削除しますか？")) return;
        SmartShiftCloud.clearStoredConfig();
        location.reload();
    });

    const seedBtn = document.getElementById("btn-cloud-seed-local");
    if (seedBtn) seedBtn.addEventListener("click", async () => {
        if (!confirm("このPCに現在表示されているデータを、共有クラウドの初期データとして登録しますか？\n\n他のPCは登録後、このデータを読み込みます。")) return;
        seedBtn.disabled = true;
        try {
            await SmartShiftCloud.seed(getCloudSnapshot(), false);
            cloudEmptyDetected = false;
            alert("クラウドへの初期登録が完了しました。");
            closeCloudModal();
        } catch (err) {
            alert("初期登録に失敗しました。\n" + (err.message || ""));
        } finally {
            seedBtn.disabled = false;
        }
    });

    const emptyBtn = document.getElementById("btn-cloud-start-empty");
    if (emptyBtn) emptyBtn.addEventListener("click", async () => {
        const warning = hasMeaningfulLocalData()
            ? "このPCには既存データがあります。空のクラウドで開始すると、このPCの既存データは共有されません。\n\n本当に空で開始しますか？"
            : "空のクラウドデータを作成しますか？";
        if (!confirm(warning)) return;
        emptyBtn.disabled = true;
        try {
            await SmartShiftCloud.seed({}, true);
            cloudEmptyDetected = false;
            applyCloudSnapshot({helpers:[], visits:[], clients:[], dailyRemarks:{}});
            closeCloudModal();
        } catch (err) {
            alert("初期化に失敗しました。\n" + (err.message || ""));
        } finally {
            emptyBtn.disabled = false;
        }
    });

    const copyUidBtn = document.getElementById("btn-copy-cloud-uid");
    if (copyUidBtn) copyUidBtn.addEventListener("click", async () => {
        const user = SmartShiftCloud.getUser ? SmartShiftCloud.getUser() : null;
        if (!user) return;
        try {
            await navigator.clipboard.writeText(user.uid);
            alert("UIDをコピーしました。");
        } catch(e) {
            prompt("このUIDをコピーしてください。", user.uid);
        }
    });

    if (!window.SmartShiftCloud) {
        setCloudStatus("sdk_error", "cloud.jsを読み込めませんでした。");
        return;
    }

    await SmartShiftCloud.init({
        onStatus: setCloudStatus,
        onAuthChange: (user) => {
            cloudAccessDeniedUser = null;
            updateCloudAuthUI(user);
        },
        onState: (state) => {
            cloudEmptyDetected = false;
            applyCloudSnapshot(state);
        },
        onEmpty: () => {
            cloudEmptyDetected = true;
            openCloudModal();
        },
        onAccessDenied: (user) => {
            cloudAccessDeniedUser = user;
            const uid = document.getElementById("cloud-denied-uid");
            if (uid) uid.textContent = user.uid;
            openCloudModal();
        },
        onConfigMissing: () => {
            cloudEmptyDetected = false;
        },
        onConflict: (err) => {
            const dateInfo = err && err.sscDate ? `（${err.sscDate}）` : "";
            alert(`他のPCで同じデータが先に更新されました${dateInfo}。\n上書きは行わず、クラウドの最新状態を優先しました。\n内容を確認して、必要な変更をもう一度行ってください。`);
        },
        onError: () => {}
    });
}

// =====================
// 強制割り当てダイアログ
// =====================
function showForceAssignDialog(message, onConfirm) {
    const overlay = document.getElementById("modal-overlay-force-assign");
    document.getElementById("force-assign-message").innerText = message;
    overlay.classList.add("show");
    document.getElementById("btn-force-assign-ok").onclick = () => {
        overlay.classList.remove("show");
        onConfirm();
    };
    document.getElementById("btn-force-assign-cancel").onclick = () => {
        overlay.classList.remove("show");
    };
}

// =====================
// 利用者の有効期間・休止・キャンセル・臨時変更
// =====================
const CLIENT_COLLATOR = new Intl.Collator("ja", { sensitivity: "base", numeric: true });

function normalizeKanaForSort(value) {
    return (value || "")
        .normalize("NFKC")
        .replace(/[ァ-ヶ]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60))
        .replace(/[\s　]/g, "")
        .toLowerCase();
}

function sortClientsGojuon(items) {
    return [...items].sort((a, b) => {
        const ak = normalizeKanaForSort(a.kana || a.name);
        const bk = normalizeKanaForSort(b.kana || b.name);
        const byKana = CLIENT_COLLATOR.compare(ak, bk);
        return byKana !== 0 ? byKana : CLIENT_COLLATOR.compare(a.name || "", b.name || "");
    });
}

function getVisitDate(visit) {
    return visit.date || visit.day || "";
}

function isVisitForClient(visit, client, alternateName = "") {
    if (visit.clientMasterId && visit.clientMasterId === client.id) return true;
    if (!visit.clientMasterId) {
        return visit.clientName === client.name || (!!alternateName && visit.clientName === alternateName);
    }
    return false;
}

function isDateWithin(dateStr, startDate, endDate) {
    if (!dateStr || !startDate) return false;
    const end = endDate || startDate;
    return dateStr >= startDate && dateStr <= end;
}

function getClientRestriction(client, dateStr) {
    if (!client || !dateStr) return null;
    if (client.serviceEndDate && dateStr > client.serviceEndDate) {
        return { type: "ended", label: `利用終了後（終了日 ${client.serviceEndDate}）` };
    }

    const suspension = (client.suspensionPeriods || []).find(p =>
        isDateWithin(dateStr, p.startDate, p.endDate)
    );
    if (suspension) {
        const range = suspension.endDate && suspension.endDate !== suspension.startDate
            ? `${suspension.startDate}〜${suspension.endDate}` : suspension.startDate;
        return { type: "hospital", label: `${suspension.reason || "入院・休止"}（${range}）` };
    }

    const cancellation = (client.cancellationDates || []).find(c => c.date === dateStr);
    if (cancellation) {
        return { type: "cancel", label: `キャンセル${cancellation.reason ? `（${cancellation.reason}）` : ""}` };
    }
    return null;
}

function patternAppliesOnDate(pattern, dateStr) {
    if (!pattern || !dateStr) return false;
    const dayNames = ["日", "月", "火", "水", "木", "金", "土"];
    const dayName = dayNames[new Date(`${dateStr}T00:00:00`).getDay()];
    const weekdays = Array.isArray(pattern.weekdays) && pattern.weekdays.length > 0
        ? pattern.weekdays
        : (pattern.weekday ? [pattern.weekday] : []);
    if (weekdays.length > 0 && !weekdays.includes(dayName)) return false;
    if (pattern.biweekly && pattern.anchorDate) {
        const target = new Date(`${dateStr}T00:00:00`);
        const anchor = new Date(`${pattern.anchorDate}T00:00:00`);
        const diffDays = Math.floor((target - anchor) / 86400000);
        const diffWeeks = Math.floor(diffDays / 7);
        if (((diffWeeks % 2) + 2) % 2 !== 0) return false;
    }
    return true;
}

function isPatternMovedFromDate(client, pattern, dateStr) {
    return (client.temporaryChanges || []).some(change => {
        if (change.sourceDate !== dateStr) return false;
        if (change.sourcePatternId && pattern.id) return change.sourcePatternId === pattern.id;
        return change.sourceStartTime === pattern.startTime && change.sourceEndTime === pattern.endTime;
    });
}

function addClientVisitIfMissing(client, dateStr, pattern, extra = {}) {
    const startTime = formatTime(extra.startTime || pattern.startTime || "09:00");
    const endTime = formatTime(extra.endTime || pattern.endTime || "10:00");
    const temporaryChangeId = extra.temporaryChangeId || null;

    const exists = visits.some(v => {
        if (getVisitDate(v) !== dateStr || !isVisitForClient(v, client)) return false;
        if (temporaryChangeId && v.temporaryChangeId === temporaryChangeId) return true;
        return v.startTime === startTime && v.endTime === endTime;
    });
    if (exists) return false;

    const tempNote = extra.isTemporaryChange
        ? `【臨時変更 ${extra.sourceDate || ""}→${dateStr}】`
        : "";
    const remarks = [client.remarks || "", tempNote].filter(Boolean).join(" ");

    visits.push({
        id: `visit_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
        clientName: client.name,
        date: dateStr,
        helperId: extra.helperId || null,
        helper2Id: extra.helper2Id || null,
        startTime,
        endTime,
        remarks,
        clientMasterId: client.id,
        patternId: pattern.id || null,
        temporaryChangeId,
        isTemporaryChange: !!extra.isTemporaryChange
    });
    return true;
}

function ensureClientVisitsForDate(client, dateStr) {
    if (!client || getClientRestriction(client, dateStr)) return false;
    let added = false;

    (client.timePatterns || []).forEach(pattern => {
        if (!patternAppliesOnDate(pattern, dateStr)) return;
        if (isPatternMovedFromDate(client, pattern, dateStr)) return;
        if (addClientVisitIfMissing(client, dateStr, pattern)) added = true;
    });

    (client.temporaryChanges || [])
        .filter(change => change.newDate === dateStr)
        .forEach(change => {
            const sourcePattern = (client.timePatterns || []).find(p => p.id === change.sourcePatternId) || {
                id: change.sourcePatternId || null,
                startTime: change.sourceStartTime || change.startTime || "09:00",
                endTime: change.sourceEndTime || change.endTime || "10:00"
            };
            if (addClientVisitIfMissing(client, dateStr, sourcePattern, {
                startTime: change.startTime || sourcePattern.startTime,
                endTime: change.endTime || sourcePattern.endTime,
                temporaryChangeId: change.id,
                isTemporaryChange: true,
                sourceDate: change.sourceDate
            })) added = true;
        });

    return added;
}

function autoAddVisitsForDate(dateStr) {
    let added = false;
    clients.forEach(client => {
        if (ensureClientVisitsForDate(client, dateStr)) added = true;
    });
    if (added) saveState();
    return added;
}

// 指定日の曜日・臨時変更に一致する利用者を自動追加（重複なし）
function autoAddTodayVisits() {
    return autoAddVisitsForDate(currentDate);
}

function isHelperOffToday(helper, dateStr) {
    if (helper.requestedOffDays && helper.requestedOffDays.includes(dateStr)) return true;
    if (helper.extraWorkDays && helper.extraWorkDays.includes(dateStr)) return false;
    if (!helper.offDays) return false;
    const dateObj = new Date(dateStr);
    const dayNames = ["日", "月", "火", "水", "木", "金", "土"];
    const dayOfWeek = dayNames[dateObj.getDay()];
    return helper.offDays.includes(dayOfWeek);
}

// 「社員以上」の判定。
// 登録・パート・アルバイト・派遣・非常勤は対象外とし、社員・役職者を対象にする。
function isEmployeeOrAbove(helper) {
    const role = (helper.role || "").replace(/\s/g, "");
    if (!role) return false;
    if (/(登録|パート|アルバイト|派遣|非常勤|業務委託)/.test(role)) return false;
    return /(社員|正職員|常勤|主任|リーダー|サービス提供責任者|サ責|管理者|係長|課長|次長|部長|店長|副店長|役員)/.test(role);
}

function addDaysToDate(dateStr, amount) {
    const d = new Date(`${dateStr}T00:00:00`);
    d.setDate(d.getDate() + amount);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// 指定日を含む連続出勤期間を返す。休日出勤(extraWorkDays)も出勤として数える。
function getConsecutiveWorkInfo(helper, dateStr) {
    if (!isEmployeeOrAbove(helper) || isHelperOffToday(helper, dateStr)) {
        return { count: 0, startDate: null, endDate: null };
    }

    let before = 0;
    for (let i = 1; i <= 31; i++) {
        const target = addDaysToDate(dateStr, -i);
        if (isHelperOffToday(helper, target)) break;
        before++;
    }

    let after = 0;
    for (let i = 1; i <= 31; i++) {
        const target = addDaysToDate(dateStr, i);
        if (isHelperOffToday(helper, target)) break;
        after++;
    }

    return {
        count: before + 1 + after,
        startDate: addDaysToDate(dateStr, -before),
        endDate: addDaysToDate(dateStr, after)
    };
}

window.toggleHelperOffStatus = function(helperId, dateStr) {
    const helper = helpers.find(h => h.id === helperId);
    if (!helper) return;
    if (!helper.requestedOffDays) helper.requestedOffDays = [];
    if (!helper.extraWorkDays) helper.extraWorkDays = [];
    const isCurrentlyOff = isHelperOffToday(helper, dateStr);
    const dayOfWeek = ["日", "月", "火", "水", "木", "金", "土"][(new Date(dateStr)).getDay()];
    const isRegularOffDay = helper.offDays && helper.offDays.includes(dayOfWeek);
    if (isCurrentlyOff) {
        helper.requestedOffDays = helper.requestedOffDays.filter(d => d !== dateStr);
        if (isRegularOffDay && !helper.extraWorkDays.includes(dateStr)) {
            helper.extraWorkDays.push(dateStr);
        }
    } else {
        helper.extraWorkDays = helper.extraWorkDays.filter(d => d !== dateStr);
        if (!isRegularOffDay && !helper.requestedOffDays.includes(dateStr)) {
            helper.requestedOffDays.push(dateStr);
        }
    }
    saveState();
    render();
};

function copyVisitsFromLastWeek() {
    const lastWeekStr = addDaysToDate(currentDate, -7);
    const lastWeekVisits = visits.filter(v => getVisitDate(v) === lastWeekStr && !v.isTemporaryChange && !v.temporaryChangeId);
    if (lastWeekVisits.length === 0) {
        alert(`先週 (${lastWeekStr}) のデータがありません。`);
        return;
    }
    if (!confirm(`先週 (${lastWeekStr}) の利用者さん ${lastWeekVisits.length} 件を本日コピーしますか？`)) return;

    let copied = 0;
    let skipped = 0;
    lastWeekVisits.forEach(v => {
        const client = clients.find(c => c.id === v.clientMasterId) || clients.find(c => c.name === v.clientName);
        const pattern = client && (client.timePatterns || []).find(p => p.id === v.patternId);
        if (client && (getClientRestriction(client, currentDate) || (pattern && isPatternMovedFromDate(client, pattern, currentDate)))) {
            skipped++;
            return;
        }
        const duplicate = visits.some(x => getVisitDate(x) === currentDate && x.clientName === v.clientName && x.startTime === v.startTime && x.endTime === v.endTime);
        if (duplicate) {
            skipped++;
            return;
        }
        visits.push({
            id: `visit_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
            clientName: v.clientName,
            date: currentDate,
            helperId: v.helperId,
            helper2Id: v.helper2Id || null,
            startTime: v.startTime,
            endTime: v.endTime,
            remarks: v.remarks,
            clientMasterId: v.clientMasterId || null,
            patternId: v.patternId || null,
            temporaryChangeId: null,
            isTemporaryChange: false
        });
        copied++;
    });
    saveState();
    render();
    alert(`先週から ${copied} 件をコピーしました。${skipped ? `
休止・キャンセル・重複など ${skipped} 件は除外しました。` : ""}`);
}

function parseActiveHours(workHoursStr) {
    if (!workHoursStr) return [{ start: "08:00", end: "18:00" }];
    let s = workHoursStr
        .replace(/：/g, ':')
        .replace(/[－ー~〜]/g, '-')
        .replace(/[、，]/g, ',');
    const pairs = s.match(/(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/g);
    let shifts = [];
    if (pairs) {
        for (let p of pairs) {
            const m = p.match(/(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/);
            if (m) shifts.push({ start: formatTime(m[1]), end: formatTime(m[2]) });
        }
    }
    return shifts.length > 0 ? shifts : [{ start: "08:00", end: "18:00" }];
}

function isWithinActiveHours(visitStart, visitEnd, shifts) {
    return shifts.some(shift => visitStart >= shift.start && visitEnd <= shift.end);
}

// --- Event Listeners Setup ---
function setupEventListeners() {
    const dateInput = document.getElementById("current-date-input");
    dateInput.addEventListener("change", (e) => {
        currentDate = e.target.value;
        updateDateUI();
    });

    const dailyRemarks = document.getElementById("daily-remarks-input");
    if (dailyRemarks) dailyRemarks.addEventListener("input", (e) => saveDailyRemark(e.target.value));

    document.getElementById("btn-prev-day").addEventListener("click", () => {
        currentDate = addDaysToDate(currentDate, -1);
        updateDateUI();
    });

    document.getElementById("btn-next-day").addEventListener("click", () => {
        currentDate = addDaysToDate(currentDate, 1);
        updateDateUI();
    });

    document.getElementById("btn-copy-last-week").addEventListener("click", copyVisitsFromLastWeek);
    document.getElementById("search-pool-input").addEventListener("input", renderUnassignedPool);
    document.getElementById("search-master-input").addEventListener("input", renderMasterPool);
    document.getElementById("btn-auto-schedule").addEventListener("click", runAutoScheduler);
    document.getElementById("btn-auto-schedule-week").addEventListener("click", () => {
        if (confirm(`${currentDate} から1週間分のシフトを自動作成しますか？`)) runAutoScheduleWeek();
    });

    document.getElementById("btn-reset-data").addEventListener("click", () => {
        if (confirm(`${currentDate} のシフトをリセットしますか？`)) {
            visits = visits.filter(v => v.date !== currentDate && v.day !== currentDate);
            saveState();
            updateDateUI();
        }
    });

    // Helper modal
    document.getElementById("btn-add-helper").addEventListener("click", () => openHelperModal());
    document.getElementById("btn-close-helper-modal").addEventListener("click", closeHelperModal);
    document.getElementById("btn-cancel-helper").addEventListener("click", closeHelperModal);
    document.getElementById("btn-save-helper").addEventListener("click", saveHelperForm);
    document.getElementById("btn-delete-helper").addEventListener("click", deleteHelper);
    document.getElementById("helper-form-role").addEventListener("input", updateFixedClientGroupVisibility);

    // Visit modal (シフト用、当日分作成)
    document.getElementById("btn-close-visit-modal").addEventListener("click", closeVisitModal);
    document.getElementById("btn-cancel-visit").addEventListener("click", closeVisitModal);
    document.getElementById("btn-save-visit").addEventListener("click", saveVisitForm);
    document.getElementById("btn-delete-visit").addEventListener("click", deleteVisit);

    // Client master modal
    document.getElementById("btn-add-client-master").addEventListener("click", () => openClientModal());
    document.getElementById("btn-add-spot").addEventListener("click", openSpotVisitModal);
    document.getElementById("btn-ai-new-request").addEventListener("click", openAiRequestModal);
    document.getElementById("btn-show-suspended").addEventListener("click", openSuspendedModal);
    document.getElementById("btn-close-client-modal").addEventListener("click", closeClientModal);
    document.getElementById("btn-cancel-client").addEventListener("click", closeClientModal);
    document.getElementById("btn-save-client").addEventListener("click", saveClientForm);
    document.getElementById("btn-delete-client").addEventListener("click", deleteClient);
    document.getElementById("btn-add-time-pattern").addEventListener("click", addTimePatternRow);
    document.getElementById("btn-add-suspension-period").addEventListener("click", addSuspensionPeriodRow);
    document.getElementById("btn-add-cancellation-date").addEventListener("click", addCancellationDateRow);
    document.getElementById("btn-add-temporary-change").addEventListener("click", addTemporaryChangeRow);
    

    // Pool drag drop
    const poolList = document.getElementById("unassigned-pool-list");
    poolList.addEventListener("dragover", (e) => e.preventDefault());
    poolList.addEventListener("drop", (e) => {
        e.preventDefault();
        const visitId = e.dataTransfer.getData("text/plain");
        if (visitId) unassignVisit(visitId);
    });

    document.getElementById("btn-export-excel").addEventListener("click", printShiftTable);
    const btnSaveImg = document.getElementById("btn-save-image");
    if (btnSaveImg) btnSaveImg.addEventListener("click", saveCurrentDayAsImage);
    const btnPrintWeek = document.getElementById("btn-print-week");
    if (btnPrintWeek) btnPrintWeek.addEventListener("click", printWeekShiftTable);

    // カレンダー
    document.getElementById("btn-open-calendar").addEventListener("click", openCalendarModal);
    document.getElementById("btn-close-calendar").addEventListener("click", () => document.getElementById("modal-overlay-calendar").classList.remove("show"));
    document.getElementById("btn-cal-prev-month").addEventListener("click", () => { calViewDate.setMonth(calViewDate.getMonth() - 1); renderCalendar(); });
    document.getElementById("btn-cal-next-month").addEventListener("click", () => { calViewDate.setMonth(calViewDate.getMonth() + 1); renderCalendar(); });
    document.getElementById("btn-backup").addEventListener("click", backupData);
    document.getElementById("btn-restore-trigger").addEventListener("click", () => document.getElementById("restore-file-input").click());
    document.getElementById("restore-file-input").addEventListener("change", restoreData);

    // 一覧モーダル
    document.getElementById("btn-show-helper-list").addEventListener("click", openHelperListModal);
    document.getElementById("btn-close-helper-list").addEventListener("click", () => document.getElementById("modal-overlay-helper-list").classList.remove("show"));
    document.getElementById("btn-show-client-list").addEventListener("click", openClientListModal);
    document.getElementById("btn-close-client-list").addEventListener("click", () => document.getElementById("modal-overlay-client-list").classList.remove("show"));
    document.getElementById("btn-close-suspended").addEventListener("click", () => document.getElementById("modal-overlay-suspended").classList.remove("show"));
    document.getElementById("suspended-reference-date").addEventListener("change", renderSuspendedList);
    document.getElementById("suspended-filter").addEventListener("change", renderSuspendedList);
    document.getElementById("btn-close-ai-request").addEventListener("click", () => document.getElementById("modal-overlay-ai-request").classList.remove("show"));
    document.getElementById("btn-run-ai-recommend").addEventListener("click", renderAiRecommendations);


    const remarksToggle = document.getElementById("btn-toggle-daily-remarks");
    if (remarksToggle) remarksToggle.addEventListener("click", () => toggleCompactPanel("daily-remarks-panel", "btn-toggle-daily-remarks"));

    const warningsToggle = document.getElementById("btn-toggle-warnings");
    if (warningsToggle) warningsToggle.addEventListener("click", () => toggleCompactPanel("warnings-panel", "btn-toggle-warnings"));

    window.addEventListener("resize", fitHelperRowsToScreen);
}

// --- Renders ---
function render() {
    renderUnassignedPool();
    renderMasterPool();
    renderTimelineGrid();
    renderWarnings();
    applyHelperDisplayMode();
    if (window.lucide) lucide.createIcons();
    fitHelperRowsToScreen();
}

function applyHelperDisplayMode() {
    helperFitMode = true;
    document.body.classList.add("helper-fit-mode");
    const summary = document.getElementById("helper-visible-summary");
    if (summary) summary.textContent = "全員表示";
}

function toggleHelperDisplayMode() {
    return;
}

function toggleCompactPanel(panelId, buttonId) {
    const panel = document.getElementById(panelId);
    const button = document.getElementById(buttonId);
    if (!panel) return;
    const willOpen = panel.classList.contains("collapsed");
    panel.classList.toggle("collapsed", !willOpen);
    if (button) button.setAttribute("aria-expanded", String(willOpen));
    setTimeout(fitHelperRowsToScreen, 180);
}

function fitHelperRowsToScreen() {
    requestAnimationFrame(() => {
        const grid = document.getElementById("timeline-helper-grid");
        const summary = document.getElementById("helper-visible-summary");
        if (!grid) return;

        if (helpers.length === 0) {
            if (summary) summary.textContent = "0名";
            return;
        }

        const availableHeight = grid.clientHeight;
        if (!availableHeight) return;

        const naturalHeight = Math.floor(availableHeight / helpers.length);
        let rowHeight;
        if (helperFitMode) {
            rowHeight = Math.min(76, Math.max(48, naturalHeight));
        } else {
            rowHeight = Math.min(92, Math.max(44, naturalHeight));
            if (rowHeight * helpers.length > availableHeight + 2) {
                rowHeight = Math.max(40, naturalHeight);
            }
        }

        const allFit = rowHeight * helpers.length <= availableHeight + 2;
        grid.style.setProperty("--helper-row-height", `${rowHeight}px`);
        grid.classList.toggle("compact-fit", helperFitMode && rowHeight < 64);
        grid.classList.toggle("ultra-compact", helperFitMode && rowHeight < 52);
        grid.classList.toggle("standard-fit", !helperFitMode);
        grid.classList.toggle("standard-compact", !helperFitMode && rowHeight < 68);
        grid.classList.toggle("fit-all-helpers", allFit);
        grid.style.overflowY = allFit ? "hidden" : "auto";

        if (summary) {
            summary.textContent = allFit ? `${helpers.length}名・全員表示` : `${helpers.length}名・スクロール`;
        }
    });
}

// =====================
// Sidebar Tab Switch
// =====================
let currentTab = 'unassigned';

window.switchSidebarTab = function(tab) {
    currentTab = tab;
    document.getElementById("tab-unassigned").classList.toggle("active", tab === 'unassigned');
    document.getElementById("tab-masters").classList.toggle("active", tab === 'masters');
    document.getElementById("panel-unassigned").style.display = tab === 'unassigned' ? 'flex' : 'none';
    const masterPanel = document.getElementById("panel-masters");
    masterPanel.style.display = tab === 'masters' ? 'flex' : 'none';
    masterPanel.style.flexDirection = 'column';
    masterPanel.style.flex = '1';
    masterPanel.style.overflow = 'hidden';
    if (tab === 'masters') renderMasterPool();
};

function renderMasterPool() {
    const list = document.getElementById("master-pool-list");
    const searchVal = (document.getElementById("search-master-input").value || "").toLowerCase().trim();
    list.innerHTML = "";

    const filtered = sortClientsGojuon(clients.filter(c =>
        (c.name || "").toLowerCase().includes(searchVal) ||
        (c.kana || "").toLowerCase().includes(searchVal)
    ));
    document.getElementById("master-count").innerText = `${clients.length} 件`;

    if (filtered.length === 0) {
        list.innerHTML = `<div style="font-size:12px; color:var(--text-muted); text-align:center; padding:20px 0;">
            ${clients.length === 0 ? '「利用者追加」ボタンから登録してください。' : '該当する利用者さんがいません。'}
        </div>`;
        return;
    }

    filtered.forEach(client => {
        const restriction = getClientRestriction(client, currentDate);
        const patterns = (client.timePatterns && client.timePatterns.length > 0)
            ? client.timePatterns
            : [{ id: null, label: '', startTime: '09:00', endTime: '10:00' }];

        patterns.forEach(pat => {
            const card = document.createElement("div");
            card.className = `visit-card master-card${restriction ? ' is-client-blocked' : ''}`;
            card.draggable = !restriction;

            const patLabel = pat.label ? `<span class="visit-tag-pattern">${pat.label}</span>` : '';
            const availableLabel = (!client.availableHelperIds || client.availableHelperIds.length === 0)
                ? '' : `<span class="visit-tag-difficulty" style="background:#e8f5e9;color:#2e7d32;border-color:#a5d6a7;">対応: ${client.availableHelperIds.map(id => { const h = helpers.find(h=>h.id===id); return h?h.name:''; }).filter(Boolean).join('・')}</span>`;
            const patDays = (pat.weekdays && pat.weekdays.length) ? pat.weekdays.join('・') : (pat.weekday || '');
            const weekdayBadge = patDays ? `<span class="visit-tag-pattern" style="background:#e8f5e9;color:#2e7d32;border-color:#a5d6a7;">${patDays}${pat.biweekly ? '・隔週' : ''}</span>` : (pat.biweekly ? `<span class="visit-tag-pattern" style="background:#fff3e0;color:#e65100;border-color:#ffcc80;">隔週</span>` : '');
            const restrictionClass = restriction && restriction.type === "ended" ? "end" : (restriction ? restriction.type : "");
            const blockedBadge = restriction ? `<span class="client-status-badge client-status-${restrictionClass}">${restriction.label}</span>` : '';
            card.innerHTML = `
                <div class="visit-header">
                    <span class="client-name">${client.name}</span>
                    <span class="visit-time">${pat.startTime} - ${pat.endTime}</span>
                </div>
                <div class="visit-meta">
                    ${blockedBadge}
                    ${weekdayBadge}
                    ${patLabel}
                    ${availableLabel}
                    ${client.remarks ? `<span class="visit-remarks">${client.remarks}</span>` : ''}
                </div>
            `;

            if (!restriction) {
                card.addEventListener("dragstart", (e) => {
                    e.dataTransfer.effectAllowed = "move";
                    const payload = JSON.stringify({
                        type: 'master',
                        clientId: client.id,
                        patternId: pat.id,
                        startTime: pat.startTime,
                        endTime: pat.endTime,
                        clientName: client.name,
                        remarks: client.remarks || ''
                    });
                    e.dataTransfer.setData("text/plain", payload);
                    card.style.opacity = "0.4";
                });
                card.addEventListener("dragend", () => {
                    card.style.opacity = "1";
                    document.querySelectorAll(".timeline-row").forEach(row => row.classList.remove("drag-over"));
                });
            }
            card.addEventListener("dblclick", () => openClientModal(client.id));
            list.appendChild(card);
        });
    });
    lucide.createIcons();
}

function renderUnassignedPool() {
    const poolList = document.getElementById("unassigned-pool-list");
    const searchVal = document.getElementById("search-pool-input").value.toLowerCase().trim();
    poolList.innerHTML = "";

    const unassignedVisits = visits.filter(v => (v.date === currentDate || v.day === currentDate) && v.helperId === null);
    
    const filtered = unassignedVisits.filter(v => {
        return v.clientName.toLowerCase().includes(searchVal) || 
               (v.remarks || "").toLowerCase().includes(searchVal);
    });

    document.getElementById("unassigned-count").innerText = `${unassignedVisits.length} 件`;

    if (filtered.length === 0) {
        poolList.innerHTML = `<div class="info" style="font-size:12px; color:var(--text-muted); text-align:center; padding: 20px 0;">未割り当ての利用者さんはありません。</div>`;
        return;
    }

    filtered.forEach(v => {
        const card = document.createElement("div");
        card.className = "visit-card";
        card.draggable = true;
        card.id = v.id;
        
        const isDouble = v.helper2Id || (v.remarks && (v.remarks.includes("二人介助") || v.remarks.includes("ダブル")));

        let difficultyBadge = "";
        if (isDouble) {
            difficultyBadge = `<span class="visit-tag-difficulty" style="background:#e3f2fd; color:#0056b3;"><i data-lucide="link" size="10"></i> ダブル</span>`;
        }

        // パターン表示
        let patternLabel = "";
        if (v.clientMasterId) {
            const master = clients.find(c => c.id === v.clientMasterId);
            if (master && v.patternId && master.timePatterns) {
                const pat = master.timePatterns.find(p => p.id === v.patternId);
                if (pat && pat.label) patternLabel = `<span class="visit-tag-pattern">${pat.label}</span>`;
            }
        }

        card.innerHTML = `
            <div class="visit-header">
                <span class="client-name">${v.clientName}</span>
                <span class="visit-time">${v.startTime} - ${v.endTime}</span>
            </div>
            <div class="visit-meta">
                ${difficultyBadge}
                ${patternLabel}
                ${v.remarks ? `<span class="visit-remarks">${v.remarks}</span>` : ''}
            </div>
        `;

        card.addEventListener("dragstart", (e) => {
            dragSrcEl = card;
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", v.id);
            card.style.opacity = "0.4";
        });

        card.addEventListener("dragend", () => {
            card.style.opacity = "1";
            document.querySelectorAll(".timeline-row").forEach(row => row.classList.remove("drag-over"));
        });

        card.addEventListener("dblclick", () => openVisitModal(v));
        poolList.appendChild(card);
    });
}

function calculateTimelineBlockLayout(helperVisits) {
    const sorted = [...helperVisits].sort((a, b) =>
        timeToAbsoluteMinutes(a.startTime) - timeToAbsoluteMinutes(b.startTime) ||
        timeToAbsoluteMinutes(a.endTime) - timeToAbsoluteMinutes(b.endTime)
    );
    const result = new Map();
    const minVisualWidth = 5.0; // 短時間訪問でも利用者名が読める最低幅
    const visualGap = 0.35;
    let previousRight = -Infinity;

    sorted.forEach(v => {
        const startMin = timeToTimelineMinutes(v.startTime);
        const endMin = timeToTimelineMinutes(v.endTime);
        const displayStart = Math.max(0, startMin);
        const displayEnd = Math.min(TIMELINE_TOTAL_MINUTES, endMin);
        if (displayEnd <= displayStart) return;

        const rawLeft = (displayStart / TIMELINE_TOTAL_MINUTES) * 100;
        const rawWidth = ((displayEnd - displayStart) / TIMELINE_TOTAL_MINUTES) * 100;
        let width = Math.max(rawWidth, minVisualWidth);
        let left = rawLeft;
        let shifted = false;

        // 短時間訪問や実際の時間重複でカードが重なる場合、後の予定を右へずらして読めるようにする。
        if (left < previousRight + visualGap) {
            left = previousRight + visualGap;
            shifted = true;
        }
        if (left + width > 100) {
            if (left < 98) width = Math.max(2, 100 - left);
            else {
                left = Math.max(0, 100 - width);
                shifted = true;
            }
        }
        previousRight = Math.max(previousRight, left + width);
        result.set(v.id, { left, width, rawLeft, rawWidth, shifted });
    });
    return result;
}

function renderTimelineGrid() {
    const grid = document.getElementById("timeline-helper-grid");
    grid.innerHTML = "";

    // 当日公休のヘルパーは最下部へ。元の登録順は維持する。
    const displayHelpers = helpers.map((h, index) => ({ h, index, off: isHelperOffToday(h, currentDate) }))
        .sort((a, b) => Number(a.off) - Number(b.off) || a.index - b.index)
        .map(x => x.h);

    displayHelpers.forEach(h => {
        const isOff = isHelperOffToday(h, currentDate);
        const helperVisits = visits.filter(v =>
            (v.date === currentDate || v.day === currentDate) &&
            (v.helperId === h.id || v.helper2Id === h.id)
        );

        const row = document.createElement("div");
        row.className = `timeline-row ${isOff ? 'off-day-row' : ''}`;
        row.dataset.helperId = h.id;

        const toggleBadge = `
            <span class="toggle-off-badge helper-status-mini ${isOff ? 'is-off' : 'is-working'}" onclick="toggleHelperOffStatus('${h.id}', '${currentDate}'); event.stopPropagation();" title="${isOff ? '公休。クリックで出勤へ変更' : '出勤。クリックで公休へ変更'}">
                ${isOff ? '休' : '出'}
            </span>`;

        const helperTooltip = [
            h.name,
            `区分: ${h.role || '-'}`,
            `定休: ${h.offDays || '-'}`,
            `稼働: ${h.workHours || '-'}`,
            `住い: ${h.residence || '-'}`
        ].join('\n');

        row.innerHTML = `
            <div class="helper-card helper-card-name-only" onclick="editHelper('${h.id}')" style="cursor:pointer" title="${helperTooltip.replace(/"/g, '&quot;')}">
                <span class="helper-name">${h.name}</span>${toggleBadge}
            </div>
            <div class="timeline-content-area" data-helper-id="${h.id}">
                <div class="timeline-grid-lines">
                    ${Array(11).fill('<div class="grid-line-col"></div>').join('')}
                </div>
                <div class="visit-blocks-container" style="position:absolute;width:100%;height:100%;top:0;left:0;"></div>
            </div>`;

        const blocksContainer = row.querySelector(".visit-blocks-container");
        const helperWarnings = checkHelperDailyConflicts(h, helperVisits);
        const visualLayout = calculateTimelineBlockLayout(helperVisits);
        const visualVisits = [...helperVisits].sort((a,b) => timeToAbsoluteMinutes(a.startTime) - timeToAbsoluteMinutes(b.startTime));

        visualVisits.forEach(v => {
            const geom = visualLayout.get(v.id);
            if (!geom) return;
            const block = document.createElement("div");
            const isDouble = !!v.helper2Id;
            const isSecondHelper = (v.helper2Id === h.id && v.helperId !== h.id);

            block.className = "timeline-visit-block";
            if (isDouble) block.classList.add("is-double-visit");
            if (isSecondHelper) block.classList.add("is-second-helper");
            if (geom.shifted) block.classList.add("is-visual-shifted");
            if (v.isSpot) block.classList.add("is-spot-visit");

            block.style.left = `${geom.left}%`;
            block.style.width = `${geom.width}%`;
            block.dataset.visitId = v.id;

            const myWarnings = helperWarnings.filter(w => w.visitId === v.id);
            if (myWarnings.some(w => w.type === "error")) block.classList.add("has-error");
            else if (myWarnings.some(w => w.type === "warning")) block.classList.add("has-warning");

            const alertIcon = myWarnings.length > 0 ? `<span class="warning-indicator"><i data-lucide="alert-circle" size="14"></i></span>` : "";
            const doubleIcon = isDouble ? `<span style="color:#0056b3;font-size:10px;margin-left:3px;" title="ダブルヘルパー"><i data-lucide="users" size="10"></i></span>` : "";
            const secondLabel = isSecondHelper ? `<span class="second-helper-badge">副</span>` : "";
            const spotLabel = v.isSpot ? `<span class="spot-visit-badge">SPOT</span>` : "";

            block.title = `${v.clientName} ${v.startTime}〜${v.endTime}${geom.shifted ? '\n※見やすさのため表示位置のみ右へ調整' : ''}${v.remarks ? `\n${v.remarks}` : ''}`;
            block.innerHTML = `
                <div class="tv-time">${v.startTime}〜${v.endTime}${alertIcon}</div>
                <div class="tv-name">${spotLabel}${v.clientName}${doubleIcon}${secondLabel}</div>`;

            block.addEventListener("click", (e) => { e.stopPropagation(); openVisitModal(v); });
            block.setAttribute("draggable", "true");
            block.addEventListener("dragstart", (e) => {
                dragSrcEl = block;
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", v.id);
                block.style.opacity = "0.5";
            });
            block.addEventListener("dragend", () => {
                block.style.opacity = "1";
                document.querySelectorAll(".timeline-row").forEach(r => r.classList.remove("drag-over"));
            });
            blocksContainer.appendChild(block);
        });

        if (!isOff) {
            row.addEventListener("dragover", (e) => { e.preventDefault(); row.classList.add("drag-over"); });
            row.addEventListener("dragleave", () => row.classList.remove("drag-over"));
            row.addEventListener("drop", (e) => {
                e.preventDefault();
                row.classList.remove("drag-over");
                const raw = e.dataTransfer.getData("text/plain");
                let payload = null;
                try { payload = JSON.parse(raw); } catch(e) {}

                const clientMasterId = payload && payload.type === 'master'
                    ? payload.clientId
                    : (visits.find(v => v.id === raw) || {}).clientMasterId;
                const clientMaster = clients.find(c => c.id === clientMasterId);
                const availableIds = clientMaster && clientMaster.availableHelperIds && clientMaster.availableHelperIds.length > 0
                    ? clientMaster.availableHelperIds : null;
                const isAllowed = !availableIds || availableIds.includes(h.id);

                const doAssign = (helperId) => {
                    if (payload && payload.type === 'master') {
                        const existing = visits.find(v =>
                            (v.date === currentDate || v.day === currentDate) &&
                            v.clientMasterId === payload.clientId &&
                            v.startTime === payload.startTime &&
                            v.endTime === payload.endTime &&
                            v.helperId === null
                        );
                        if (existing) {
                            existing.helperId = helperId;
                        } else {
                            visits.push({
                                id: `visit_${Date.now()}_${Math.floor(Math.random()*10000)}`,
                                clientName: payload.clientName,
                                date: currentDate,
                                helperId,
                                helper2Id: null,
                                startTime: payload.startTime,
                                endTime: payload.endTime,
                                remarks: payload.remarks,
                                clientMasterId: payload.clientId,
                                patternId: payload.patternId,
                                temporaryChangeId: null,
                                isTemporaryChange: false,
                                isSpot: false
                            });
                        }
                    } else {
                        assignVisit(raw, helperId, null);
                    }
                    saveState();
                    render();
                };

                if (isAllowed) {
                    doAssign(h.id);
                } else {
                    const allowedNames = availableIds
                        .map(id => { const hh = helpers.find(x => x.id === id); return hh ? hh.name : ''; })
                        .filter(Boolean).join('・');
                    showForceAssignDialog(
                        `「${clientMaster.name}」の対応ヘルパーは ${allowedNames} です。\n「${h.name}」に割り当てますか？`,
                        () => doAssign(h.id)
                    );
                }
            });
        }
        grid.appendChild(row);
    });
}

function checkHelperDailyConflicts(helper, helperVisits) {
    const conflicts = [];
    const sorted = [...helperVisits].sort((a, b) => timeToAbsoluteMinutes(a.startTime) - timeToAbsoluteMinutes(b.startTime));

    for (let i = 0; i < sorted.length - 1; i++) {
        const gap = timeToAbsoluteMinutes(sorted[i + 1].startTime) - timeToAbsoluteMinutes(sorted[i].endTime);
        if (gap < 0) {
            // 時間が実際に重なっている場合のみエラー
            conflicts.push({ visitId: sorted[i].id, type: "error", message: `時間が重複しています` });
            conflicts.push({ visitId: sorted[i+1].id, type: "error", message: `時間が重複しています` });
        } else if (gap > 0 && gap < MIN_TRAVEL_TIME_MINUTES) {
            // gap===0（連続）は正常運用なので警告しない。半端な隙間(1〜14分)だけ注意
            conflicts.push({ visitId: sorted[i].id, type: "warning", message: `移動時間が短め (${gap}分)` });
        }
    }
    return conflicts;
}

function renderWarnings() {
    const list = document.getElementById("warnings-items-list");
    list.innerHTML = "";
    let totalWarnings = 0;

    // --- 未割り当ての警告（最優先で表示）---
    const dayVisitsW = visits.filter(v => (v.date === currentDate || v.day === currentDate));
    const unassignedW = dayVisitsW.filter(v => !v.helperId);
    const activeHelpersW = helpers.filter(h => !isHelperOffToday(h, currentDate));

    unassignedW.forEach(v => {
        const cm = clients.find(c => c.id === v.clientMasterId) || clients.find(c => c.name === v.clientName);
        const availIds = (cm && cm.availableHelperIds && cm.availableHelperIds.length > 0) ? cm.availableHelperIds : null;
        const vS = timeToAbsoluteMinutes(v.startTime);
        const vE = timeToAbsoluteMinutes(v.endTime);
        const freeHelpers = activeHelpersW.filter(h => {
            if (availIds && !availIds.includes(h.id)) return false;
            if (!isWithinActiveHours(v.startTime, v.endTime, parseActiveHours(h.workHours))) return false;
            const busy = dayVisitsW.some(cv =>
                (cv.helperId === h.id || cv.helper2Id === h.id) &&
                vS < timeToAbsoluteMinutes(cv.endTime) && vE > timeToAbsoluteMinutes(cv.startTime));
            return !busy;
        });
        const fixedHelperIds = getConfiguredFixedRouteHelperIdsForVisit(v, cm);
        if (fixedHelperIds.length > 0) {
            const fixedNames = fixedHelperIds.map(id => { const h = helpers.find(x => x.id === id); return h ? h.name : ""; }).filter(Boolean);
            const fixedFree = freeHelpers.filter(h => fixedHelperIds.includes(h.id));
            const item = document.createElement("div");
            if (fixedFree.length > 0) {
                item.className = "warning-item alert-warn";
                item.innerHTML = `<i data-lucide="lock-keyhole"></i> <span><strong>固定担当未割り当て:</strong> ${v.clientName} ${v.startTime}〜${v.endTime}　固定担当：${fixedNames.join("・")}</span>`;
            } else {
                item.className = "warning-item alert-error";
                item.innerHTML = `<i data-lucide="user-x"></i> <span><strong>固定担当要確認:</strong> ${v.clientName} ${v.startTime}〜${v.endTime}　固定担当（${fixedNames.join("・")}）が公休・時間重複・稼働時間外の可能性があります。AIは別担当へ変更していません。</span>`;
            }
            list.appendChild(item);
            totalWarnings++;
            return;
        }

        const item = document.createElement("div");
        if (freeHelpers.length === 0) {
            item.className = "warning-item alert-error";
            item.innerHTML = `<i data-lucide="user-x"></i> <span><strong>未割り当て(要手動):</strong> ${v.clientName} ${v.startTime}〜${v.endTime}　対応可能なヘルパーが全員ふさがっています</span>`;
        } else {
            item.className = "warning-item alert-warn";
            const names = freeHelpers.slice(0, 4).map(h => h.name).join("・");
            item.innerHTML = `<i data-lucide="user-plus"></i> <span><strong>未割り当て:</strong> ${v.clientName} ${v.startTime}〜${v.endTime}　（${names} が対応可）</span>`;
        }
        list.appendChild(item);
        totalWarnings++;
    });

    // --- 社員以上の6連勤警告（休日出勤を含む）---
    helpers.forEach(h => {
        const workInfo = getConsecutiveWorkInfo(h, currentDate);
        if (workInfo.count < 6) return;

        const item = document.createElement("div");
        item.className = "warning-item alert-error consecutive-work-warning";
        item.innerHTML = `<i data-lucide="calendar-warning"></i> <span><strong>${h.name}:</strong> ${workInfo.count}連勤です（${workInfo.startDate}〜${workInfo.endDate}）。休日出勤を含む勤務予定を確認してください。</span>`;
        list.appendChild(item);
        totalWarnings++;
    });

    helpers.forEach(h => {
        const helperVisits = visits.filter(v => 
            (v.date === currentDate || v.day === currentDate) && 
            (v.helperId === h.id || v.helper2Id === h.id)
        );
        const conflicts = checkHelperDailyConflicts(h, helperVisits);
        
        const uniqueMsg = [];
        const filteredConflicts = conflicts.filter(c => {
            const key = `${h.id}_${c.type}_${c.message}`;
            if (uniqueMsg.includes(key)) return false;
            uniqueMsg.push(key);
            return true;
        });

        totalWarnings += filteredConflicts.length;

        filteredConflicts.forEach(c => {
            const item = document.createElement("div");
            item.className = `warning-item ${c.type === 'warning' ? 'alert-warn' : 'alert-error'}`;
            item.innerHTML = `<i data-lucide="${c.type === 'error' ? 'slash' : 'alert-circle'}"></i> <span><strong>${h.name}:</strong> ${c.message}</span>`;
            list.appendChild(item);
        });
    });

    if (totalWarnings === 0) {
        list.innerHTML = `<div style="padding:8px 4px; color:var(--text-muted); font-size:13px;">問題なし。全員割り当て済みです。</div>`;
    }
    document.getElementById("warnings-count-badge").innerText = `${totalWarnings} 件`;
    const warningsPanel = document.querySelector(".warnings-panel");
    if (warningsPanel) {
        warningsPanel.classList.toggle("is-clear", totalWarnings === 0);
        warningsPanel.classList.toggle("has-warning", totalWarnings > 0);
    }
    if (window.lucide) lucide.createIcons();
}

function assignVisit(visitId, helperId, targetStartTimeStr = null) {
    const visit = visits.find(v => v.id === visitId);
    if (!visit) return;
    
    // ドラッグでは常にhelper1として割り当て（ダブル登録はモーダルから）
    visit.helperId = helperId;

    if (targetStartTimeStr) {
        let originalDuration = timeToAbsoluteMinutes(visit.endTime) - timeToAbsoluteMinutes(visit.startTime);
        let newStartM = timeToAbsoluteMinutes(targetStartTimeStr);
        let newEndM = newStartM + originalDuration;
        visit.startTime = `${String(Math.floor(newStartM / 60)).padStart(2, '0')}:${String(newStartM % 60).padStart(2, '0')}`;
        visit.endTime = `${String(Math.floor(newEndM / 60)).padStart(2, '0')}:${String(newEndM % 60).padStart(2, '0')}`;
    }
    saveState();
    render();
}

function unassignVisit(visitId) {
    const visit = visits.find(v => v.id === visitId);
    if (visit) {
        visit.helperId = null;
        visit.helper2Id = null;
        saveState();
        render();
    }
}

// =====================
// Helper Modal
// =====================
function editHelper(helperId) {
    const helper = helpers.find(h => h.id === helperId);
    if (helper) openHelperModal(helper);
}

function renderHelperFixedClientOptions(helper = null) {
    const container = document.getElementById("helper-fixed-client-checkboxes");
    if (!container) return;
    const selectedIds = new Set(helper && Array.isArray(helper.fixedClientIds) ? helper.fixedClientIds : []);
    const sortedClients = sortClientsGojuon(clients);
    container.innerHTML = "";

    if (sortedClients.length === 0) {
        container.innerHTML = `<span style="color:var(--text-muted); font-size:12px;">利用者が登録されていません</span>`;
        return;
    }

    sortedClients.forEach(client => {
        const label = document.createElement("label");
        label.className = "helper-checkbox-item fixed-client-checkbox-item";
        label.innerHTML = `<input type="checkbox" value="${client.id}" ${selectedIds.has(client.id) ? "checked" : ""}> ${escapeHtml(client.name)}`;
        container.appendChild(label);
    });
}

function updateFixedClientGroupVisibility() {
    const group = document.getElementById("helper-fixed-clients-group");
    if (!group) return;
    const role = document.getElementById("helper-form-role").value;
    group.style.display = isFixedRouteRole(role) ? "flex" : "none";
}

function openHelperModal(helper = null) {
    document.getElementById("helper-form-id").value = helper ? helper.id : "";
    document.getElementById("helper-form-name").value = helper ? helper.name : "";
    document.getElementById("helper-form-gender").value = helper ? helper.gender : "女性";
    document.getElementById("helper-form-role").value = helper ? helper.role : "社員";
    document.getElementById("helper-form-experience").value = helper ? helper.experience : "5年以上";
    document.getElementById("helper-form-residence").value = helper ? helper.residence : "";
    document.getElementById("helper-form-offdays").value = helper ? helper.offDays : "";
    document.getElementById("helper-form-workhours").value = helper ? helper.workHours : "8:00 - 17:00";
    renderHelperFixedClientOptions(helper);
    updateFixedClientGroupVisibility();
    document.getElementById("helper-modal-title").innerText = helper ? "ヘルパー情報の編集" : "新規ヘルパーの登録";
    document.getElementById("btn-delete-helper").style.display = helper ? "block" : "none";
    document.getElementById("modal-overlay-helper").classList.add("show");
}

function closeHelperModal() { document.getElementById("modal-overlay-helper").classList.remove("show"); }

function saveHelperForm() {
    const id = document.getElementById("helper-form-id").value;
    const name = document.getElementById("helper-form-name").value.trim();
    if (!name) return alert("名前を入力してください。");
    const role = document.getElementById("helper-form-role").value;
    const fixedClientIds = isFixedRouteRole(role)
        ? Array.from(document.querySelectorAll("#helper-fixed-client-checkboxes input[type=checkbox]:checked")).map(cb => cb.value)
        : [];
    const data = {
        id: id || `helper_${Date.now()}`,
        name,
        gender: document.getElementById("helper-form-gender").value,
        role,
        experience: document.getElementById("helper-form-experience").value,
        residence: document.getElementById("helper-form-residence").value.trim(),
        offDays: document.getElementById("helper-form-offdays").value.trim(),
        workHours: document.getElementById("helper-form-workhours").value.trim(),
        fixedClientIds,
        fixedClientIdsConfigured: isFixedRouteRole(role),
        requestedOffDays: [],
        extraWorkDays: []
    };
    if (id) {
        const idx = helpers.findIndex(h => h.id === id);
        if (idx !== -1) {
            data.requestedOffDays = helpers[idx].requestedOffDays || [];
            data.extraWorkDays = helpers[idx].extraWorkDays || [];
            helpers[idx] = data;
        }
    } else {
        helpers.push(data);
    }
    saveState(); closeHelperModal(); render();
}

function deleteHelper() {
    const id = document.getElementById("helper-form-id").value;
    if (id && confirm("削除しますか？")) {
        visits.forEach(v => {
            if (v.helperId === id) v.helperId = null;
            if (v.helper2Id === id) v.helper2Id = null;
        });
        helpers = helpers.filter(h => h.id !== id);
        saveState(); closeHelperModal(); render();
    }
}

// =====================
// Visit Modal (当日シフト)
// =====================
function openSpotVisitModal() {
    openVisitModal(null, { spot: true });
    document.getElementById("visit-form-client").placeholder = "スポット利用者名";
}

function openVisitModal(visit = null, options = {}) {
    spotEntryMode = !!(options.spot || (visit && visit.isSpot));
    const helperSelect = document.getElementById("visit-form-helper");
    const helper2Select = document.getElementById("visit-form-helper2");

    // この利用者の対応可能ヘルパーを特定
    let availableIds = null;
    let clientMaster = null;
    if (visit) {
        clientMaster = clients.find(c => c.id === visit.clientMasterId) ||
                       clients.find(c => c.name === visit.clientName);
        if (clientMaster && clientMaster.availableHelperIds && clientMaster.availableHelperIds.length > 0) {
            availableIds = clientMaster.availableHelperIds;
        }
    }

    helperSelect.innerHTML = `<option value="">-- 未割り当て --</option>`;
    helper2Select.innerHTML = `<option value="">-- なし --</option>`;
    helpers.forEach(h => {
        let label = h.name;
        if (availableIds) {
            label = availableIds.includes(h.id) ? `★ ${h.name}` : `${h.name}（対応外）`;
        }
        helperSelect.innerHTML += `<option value="${h.id}">${label}</option>`;
        helper2Select.innerHTML += `<option value="${h.id}">${label}</option>`;
    });

    // 対応可能ヘルパー表示ボックス
    const box = document.getElementById("visit-available-helpers");
    if (availableIds) {
        const names = availableIds.map(id => {
            const h = helpers.find(x => x.id === id);
            return h ? h.name : "";
        }).filter(Boolean).join("・");
        const remarkTxt = (clientMaster && clientMaster.remarks) ? clientMaster.remarks : "";
        box.innerHTML = `<div class="ah-title"><i data-lucide="user-check" size="13"></i> 対応可能ヘルパー</div>
            <div class="ah-names">${names}</div>
            ${remarkTxt ? `<div class="ah-remark">${remarkTxt}</div>` : ''}`;
        box.style.display = "block";
    } else if (visit) {
        box.innerHTML = `<div class="ah-title"><i data-lucide="users" size="13"></i> 対応可能ヘルパー: <span style="font-weight:400;">全員</span></div>`;
        box.style.display = "block";
    } else {
        box.style.display = "none";
    }

    document.getElementById("visit-form-id").value = visit ? visit.id : "";
    document.getElementById("visit-form-client").value = visit ? visit.clientName : "";
    document.getElementById("visit-form-day").value = visit ? (visit.date || visit.day) : currentDate;
    document.getElementById("visit-form-helper").value = visit ? (visit.helperId || "") : "";
    document.getElementById("visit-form-helper2").value = visit ? (visit.helper2Id || "") : "";
    document.getElementById("visit-form-start").value = visit ? visit.startTime : "09:00";
    document.getElementById("visit-form-end").value = visit ? visit.endTime : "10:00";
    document.getElementById("visit-form-remarks").value = visit ? (visit.remarks || "") : "";

    document.getElementById("visit-modal-title").innerText = visit
        ? (visit.isSpot ? "スポット利用の編集" : "利用者さん情報の編集")
        : (spotEntryMode ? "スポット利用者の追加" : "新規シフトの追加");
    document.getElementById("btn-delete-visit").style.display = visit ? "block" : "none";
    document.getElementById("modal-overlay-visit").classList.add("show");
    if (window.lucide) lucide.createIcons();
}

function closeVisitModal() { document.getElementById("modal-overlay-visit").classList.remove("show"); spotEntryMode = false; }

function saveVisitForm() {
    const id = document.getElementById("visit-form-id").value;
    const clientName = document.getElementById("visit-form-client").value.trim();
    if (!clientName) return alert("利用者名を入力してください。");

    const existing = id ? visits.find(v => v.id === id) : null;
    const dateValue = document.getElementById("visit-form-day").value;
    const clientMaster = (!existing && spotEntryMode)
        ? null
        : ((existing && clients.find(c => c.id === existing.clientMasterId)) || clients.find(c => c.name === clientName));
    const restriction = getClientRestriction(clientMaster, dateValue);
    if (restriction) {
        return alert(`${clientName}さんは ${dateValue} が「${restriction.label}」のため、シフトへ登録できません。`);
    }

    const helper2Val = document.getElementById("visit-form-helper2").value || null;
    const helper1Val = document.getElementById("visit-form-helper").value || null;
    const data = {
        id: id || `visit_${Date.now()}`,
        clientName,
        date: dateValue,
        helperId: helper1Val,
        helper2Id: helper2Val !== helper1Val ? helper2Val : null,
        startTime: formatTime(document.getElementById("visit-form-start").value),
        endTime: formatTime(document.getElementById("visit-form-end").value),
        remarks: document.getElementById("visit-form-remarks").value.trim(),
        clientMasterId: existing ? (existing.clientMasterId || null) : (spotEntryMode ? null : (clientMaster ? clientMaster.id : null)),
        patternId: existing ? (existing.patternId || null) : null,
        temporaryChangeId: existing ? (existing.temporaryChangeId || null) : null,
        isTemporaryChange: existing ? !!existing.isTemporaryChange : false,
        isSpot: existing ? !!existing.isSpot : (spotEntryMode || !clientMaster)
    };

    if (data.endTime <= data.startTime) return alert("終了時間は開始時間より後にしてください。");
    if (id) {
        const idx = visits.findIndex(v => v.id === id);
        if (idx !== -1) visits[idx] = data;
    } else {
        visits.push(data);
    }
    saveState(); closeVisitModal(); render();
}

function deleteVisit() {
    const id = document.getElementById("visit-form-id").value;
    if (id && confirm("削除しますか？")) {
        visits = visits.filter(v => v.id !== id);
        saveState(); closeVisitModal(); render();
    }
}

// =====================
// Client Master Modal
// =====================
let editingClientId = null;
let tempPatterns = [];
const WEEKDAYS = ["月", "火", "水", "木", "金", "土", "日"];

function escapeHtml(value) {
    return String(value || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

function openClientModal(clientId = null) {
    editingClientId = clientId;
    const client = clientId ? clients.find(c => c.id === clientId) : null;

    document.getElementById("client-form-name").value = client ? client.name : "";
    document.getElementById("client-form-kana").value = client ? (client.kana || "") : "";
    document.getElementById("client-form-address").value = client ? (client.address || "") : "";
    document.getElementById("client-form-end-date").value = client ? (client.serviceEndDate || "") : "";
    document.getElementById("client-form-remarks").value = client ? (client.remarks || "") : "";

    document.getElementById("client-modal-title").innerText = client ? "利用者情報の編集" : "新規利用者の登録";
    document.getElementById("btn-delete-client").style.display = client ? "block" : "none";

    const checkboxContainer = document.getElementById("client-helper-checkboxes");
    checkboxContainer.innerHTML = "";
    const savedHelpers = client ? (client.availableHelperIds || []) : [];
    helpers.forEach(h => {
        const checked = savedHelpers.length === 0 || savedHelpers.includes(h.id) ? "checked" : "";
        const label = document.createElement("label");
        label.className = "helper-checkbox-item";
        label.innerHTML = `<input type="checkbox" value="${h.id}" ${checked}> ${h.name}`;
        checkboxContainer.appendChild(label);
    });
    if (helpers.length === 0) {
        checkboxContainer.innerHTML = `<span style="color:var(--text-muted); font-size:12px;">ヘルパーが登録されていません</span>`;
    }

    tempPatterns = client ? JSON.parse(JSON.stringify(client.timePatterns || [])) : [];
    tempSuspensionPeriods = client ? JSON.parse(JSON.stringify(client.suspensionPeriods || [])) : [];
    tempCancellationDates = client ? JSON.parse(JSON.stringify(client.cancellationDates || [])) : [];
    tempTemporaryChanges = client ? JSON.parse(JSON.stringify(client.temporaryChanges || [])) : [];

    renderPatternRows();
    renderSuspensionPeriodRows();
    renderCancellationDateRows();
    renderTemporaryChangeRows();

    document.getElementById("modal-overlay-client").classList.add("show");
    if (window.lucide) lucide.createIcons();
}

function closeClientModal() {
    document.getElementById("modal-overlay-client").classList.remove("show");
    if (returnToClientListAfterEdit) {
        returnToClientListAfterEdit = false;
        setTimeout(openClientListModal, 0);
    } else if (returnToSuspendedAfterEdit) {
        returnToSuspendedAfterEdit = false;
        setTimeout(openSuspendedModal, 0);
    }
}

function renderPatternRows() {
    const container = document.getElementById("time-patterns-container");
    container.innerHTML = "";
    if (tempPatterns.length === 0) {
        container.innerHTML = `<div style="text-align:center; color:var(--text-muted); font-size:12px; padding:12px;">「行追加」ボタンで訪問スケジュールを登録できます</div>`;
        renderTemporaryChangeRows();
        return;
    }

    tempPatterns.forEach((p, i) => {
        if (!Array.isArray(p.weekdays)) p.weekdays = p.weekday ? [p.weekday] : [];
        const row = document.createElement("div");
        row.className = "pattern-row pattern-row-multi";
        const weekdayChecks = WEEKDAYS.map(d => `
            <label class="pattern-weekday-chip ${p.weekdays.includes(d) ? 'selected' : ''}">
                <input type="checkbox" ${p.weekdays.includes(d) ? 'checked' : ''}
                    onchange="togglePatternWeekday(${i}, '${d}', this.checked)">${d}
            </label>`).join('');
        row.innerHTML = `
            <div class="pattern-weekday-multi" title="同じ時間で複数曜日を一括選択できます">${weekdayChecks}</div>
            <input type="time" class="form-control pattern-time-input" value="${p.startTime || '09:00'}"
                onchange="updateTempPattern(${i}, 'startTime', this.value)">
            <span style="color:var(--text-muted); flex-shrink:0;">〜</span>
            <input type="time" class="form-control pattern-time-input" value="${p.endTime || '10:00'}"
                onchange="updateTempPattern(${i}, 'endTime', this.value)">
            <label class="pattern-biweekly-label">
                <input type="checkbox" ${p.biweekly ? 'checked' : ''}
                    onchange="tempPatterns[${i}].biweekly = this.checked; renderPatternRows();">隔週
            </label>
            ${p.biweekly ? `<input type="date" class="form-control" value="${p.anchorDate || ''}" title="基準日（この週に訪問→2週おき）"
                onchange="tempPatterns[${i}].anchorDate = this.value" style="width:140px; flex-shrink:0; font-size:11px;">` : ''}
            <button class="btn btn-danger btn-icon-only" onclick="removePattern(${i})" type="button" style="flex-shrink:0; padding:6px 8px; margin-left:auto;"><i data-lucide="trash-2" size="14"></i></button>
        `;
        container.appendChild(row);
    });
    renderTemporaryChangeRows();
    if (window.lucide) lucide.createIcons();
}

window.togglePatternWeekday = function(index, day, checked) {
    const p = tempPatterns[index];
    if (!p) return;
    if (!Array.isArray(p.weekdays)) p.weekdays = p.weekday ? [p.weekday] : [];
    if (checked && !p.weekdays.includes(day)) p.weekdays.push(day);
    if (!checked) p.weekdays = p.weekdays.filter(d => d !== day);
    p.weekday = p.weekdays[0] || "";
    renderPatternRows();
};

window.updateTempPattern = function(index, field, value) {
    if (!tempPatterns[index]) return;
    tempPatterns[index][field] = value;
    renderTemporaryChangeRows();
};

function addTimePatternRow() {
    tempPatterns.push({ id: `pat_${Date.now()}_${Math.floor(Math.random() * 1000)}`, weekday: "", weekdays: [], startTime: "09:00", endTime: "10:00" });
    renderPatternRows();
}

window.removePattern = function(index) {
    const removed = tempPatterns[index];
    tempPatterns.splice(index, 1);
    if (removed && removed.id) {
        tempTemporaryChanges = tempTemporaryChanges.filter(c => c.sourcePatternId !== removed.id);
    }
    renderPatternRows();
};

function renderSuspensionPeriodRows() {
    const container = document.getElementById("suspension-periods-container");
    container.innerHTML = "";
    if (tempSuspensionPeriods.length === 0) {
        container.innerHTML = `<div class="client-rule-empty">入院・休止期間は登録されていません</div>`;
        return;
    }
    tempSuspensionPeriods.forEach((period, i) => {
        const row = document.createElement("div");
        row.className = "client-rule-row";
        row.innerHTML = `
            <span class="rule-label">開始</span><input type="date" class="form-control" value="${period.startDate || ''}" onchange="tempSuspensionPeriods[${i}].startDate=this.value">
            <span class="rule-label">終了</span><input type="date" class="form-control" value="${period.endDate || ''}" onchange="tempSuspensionPeriods[${i}].endDate=this.value">
            <input type="text" class="form-control" value="${escapeHtml(period.reason || '入院')}" placeholder="理由（例：入院）" onchange="tempSuspensionPeriods[${i}].reason=this.value">
            <button class="btn btn-danger btn-icon-only" type="button" onclick="removeSuspensionPeriod(${i})"><i data-lucide="trash-2" size="14"></i></button>`;
        container.appendChild(row);
    });
    if (window.lucide) lucide.createIcons();
}

function addSuspensionPeriodRow() {
    tempSuspensionPeriods.push({ id: `susp_${Date.now()}_${Math.floor(Math.random() * 1000)}`, startDate: currentDate, endDate: addDaysToDate(currentDate, 6), reason: "入院" });
    renderSuspensionPeriodRows();
}
window.removeSuspensionPeriod = function(index) {
    tempSuspensionPeriods.splice(index, 1);
    renderSuspensionPeriodRows();
};

function renderCancellationDateRows() {
    const container = document.getElementById("cancellation-dates-container");
    container.innerHTML = "";
    if (tempCancellationDates.length === 0) {
        container.innerHTML = `<div class="client-rule-empty">事前キャンセル日は登録されていません</div>`;
        return;
    }
    tempCancellationDates.forEach((cancel, i) => {
        const row = document.createElement("div");
        row.className = "client-rule-row";
        row.innerHTML = `
            <span class="rule-label">日付</span><input type="date" class="form-control" value="${cancel.date || ''}" onchange="tempCancellationDates[${i}].date=this.value">
            <input type="text" class="form-control" value="${escapeHtml(cancel.reason || '')}" placeholder="理由（任意）" onchange="tempCancellationDates[${i}].reason=this.value">
            <button class="btn btn-danger btn-icon-only" type="button" onclick="removeCancellationDate(${i})"><i data-lucide="trash-2" size="14"></i></button>`;
        container.appendChild(row);
    });
    if (window.lucide) lucide.createIcons();
}

function addCancellationDateRow() {
    tempCancellationDates.push({ id: `cancel_${Date.now()}_${Math.floor(Math.random() * 1000)}`, date: currentDate, reason: "" });
    renderCancellationDateRows();
}
window.removeCancellationDate = function(index) {
    tempCancellationDates.splice(index, 1);
    renderCancellationDateRows();
};

function temporaryPatternOptions(selectedId) {
    if (tempPatterns.length === 0) return `<option value="">訪問スケジュール未登録</option>`;
    return `<option value="">対象パターンを選択</option>` + tempPatterns.map(p => {
        const label = `${((p.weekdays && p.weekdays.length) ? p.weekdays.join('・') : (p.weekday || '-'))} ${p.startTime || '09:00'}〜${p.endTime || '10:00'}${p.biweekly ? '（隔週）' : ''}`;
        return `<option value="${p.id}" ${p.id === selectedId ? 'selected' : ''}>${label}</option>`;
    }).join('');
}

function renderTemporaryChangeRows() {
    const container = document.getElementById("temporary-changes-container");
    if (!container) return;
    container.innerHTML = "";
    if (tempTemporaryChanges.length === 0) {
        container.innerHTML = `<div class="client-rule-empty">その週だけの曜日変更は登録されていません</div>`;
        return;
    }

    tempTemporaryChanges.forEach((change, i) => {
        const row = document.createElement("div");
        row.className = "client-rule-row";
        row.innerHTML = `
            <span class="rule-label">元の日</span><input type="date" class="form-control" value="${change.sourceDate || ''}" onchange="tempTemporaryChanges[${i}].sourceDate=this.value">
            <span class="rule-label">変更先</span><input type="date" class="form-control" value="${change.newDate || ''}" onchange="tempTemporaryChanges[${i}].newDate=this.value">
            <select class="form-control" onchange="selectTemporaryPattern(${i}, this.value)">${temporaryPatternOptions(change.sourcePatternId)}</select>
            <span class="rule-label">変更後時間</span><input type="time" class="form-control" value="${change.startTime || '09:00'}" onchange="tempTemporaryChanges[${i}].startTime=this.value">
            <span>〜</span><input type="time" class="form-control" value="${change.endTime || '10:00'}" onchange="tempTemporaryChanges[${i}].endTime=this.value">
            <button class="btn btn-danger btn-icon-only" type="button" onclick="removeTemporaryChange(${i})"><i data-lucide="trash-2" size="14"></i></button>`;
        container.appendChild(row);
    });
    if (window.lucide) lucide.createIcons();
}

function addTemporaryChangeRow() {
    const firstPattern = tempPatterns[0] || null;
    const sourceDate = currentDate;
    const newDate = addDaysToDate(currentDate, 1);
    tempTemporaryChanges.push({
        id: `move_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
        sourceDate,
        newDate,
        sourcePatternId: firstPattern ? firstPattern.id : "",
        sourceStartTime: firstPattern ? firstPattern.startTime : "09:00",
        sourceEndTime: firstPattern ? firstPattern.endTime : "10:00",
        startTime: firstPattern ? firstPattern.startTime : "09:00",
        endTime: firstPattern ? firstPattern.endTime : "10:00"
    });
    renderTemporaryChangeRows();
}

window.selectTemporaryPattern = function(index, patternId) {
    const change = tempTemporaryChanges[index];
    if (!change) return;
    change.sourcePatternId = patternId;
    const pattern = tempPatterns.find(p => p.id === patternId);
    if (pattern) {
        change.sourceStartTime = pattern.startTime;
        change.sourceEndTime = pattern.endTime;
        change.startTime = pattern.startTime;
        change.endTime = pattern.endTime;
    }
    renderTemporaryChangeRows();
};
window.removeTemporaryChange = function(index) {
    tempTemporaryChanges.splice(index, 1);
    renderTemporaryChangeRows();
};

function normalizeClientRules() {
    tempPatterns.forEach(p => {
        if (!p.id) p.id = `pat_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
        if (!Array.isArray(p.weekdays)) p.weekdays = p.weekday ? [p.weekday] : [];
        p.weekdays = [...new Set(p.weekdays.filter(Boolean))];
        p.weekday = p.weekdays[0] || "";
        p.startTime = formatTime(p.startTime || "09:00");
        p.endTime = formatTime(p.endTime || "10:00");
    });

    tempSuspensionPeriods = tempSuspensionPeriods
        .filter(p => p.startDate)
        .map(p => {
            let startDate = p.startDate;
            let endDate = p.endDate || p.startDate;
            if (endDate < startDate) [startDate, endDate] = [endDate, startDate];
            return { id: p.id || `susp_${Date.now()}_${Math.random()}`, startDate, endDate, reason: (p.reason || "入院").trim() };
        });

    const cancellationMap = new Map();
    tempCancellationDates.filter(c => c.date).forEach(c => {
        cancellationMap.set(c.date, { id: c.id || `cancel_${Date.now()}_${Math.random()}`, date: c.date, reason: (c.reason || "").trim() });
    });
    tempCancellationDates = [...cancellationMap.values()];

    tempTemporaryChanges = tempTemporaryChanges.filter(c => c.sourceDate && c.newDate && c.sourcePatternId).map(c => {
        const pattern = tempPatterns.find(p => p.id === c.sourcePatternId);
        return {
            id: c.id || `move_${Date.now()}_${Math.random()}`,
            sourceDate: c.sourceDate,
            newDate: c.newDate,
            sourcePatternId: c.sourcePatternId,
            sourceStartTime: pattern ? pattern.startTime : (c.sourceStartTime || c.startTime),
            sourceEndTime: pattern ? pattern.endTime : (c.sourceEndTime || c.endTime),
            startTime: formatTime(c.startTime || (pattern && pattern.startTime) || "09:00"),
            endTime: formatTime(c.endTime || (pattern && pattern.endTime) || "10:00")
        };
    });
}

function expandPeriodDates(periods, maxDays = 370) {
    const result = [];
    (periods || []).forEach(period => {
        if (!period.startDate) return;
        let date = period.startDate;
        const end = period.endDate || period.startDate;
        let guard = 0;
        while (date <= end && guard < maxDays) {
            result.push(date);
            date = addDaysToDate(date, 1);
            guard++;
        }
    });
    return result;
}

function visitMatchesPattern(visit, pattern) {
    if (!pattern) return false;
    if (visit.patternId && pattern.id) return visit.patternId === pattern.id;
    return visit.startTime === pattern.startTime && visit.endTime === pattern.endTime;
}

function syncClientScheduleRules(oldClient, newClient) {
    const oldName = oldClient ? oldClient.name : "";
    const assignmentByChange = new Map();

    (newClient.temporaryChanges || []).forEach(change => {
        const pattern = (newClient.timePatterns || []).find(p => p.id === change.sourcePatternId);
        const existingTemp = visits.find(v => isVisitForClient(v, newClient, oldName) && v.temporaryChangeId === change.id);
        const sourceVisit = visits.find(v => isVisitForClient(v, newClient, oldName) && getVisitDate(v) === change.sourceDate && visitMatchesPattern(v, pattern));
        const assigned = existingTemp || sourceVisit;
        if (assigned) assignmentByChange.set(change.id, { helperId: assigned.helperId || null, helper2Id: assigned.helper2Id || null });
    });

    visits.forEach(v => {
        if (isVisitForClient(v, newClient, oldName)) v.clientName = newClient.name;
    });

    visits = visits.filter(v => {
        if (!isVisitForClient(v, newClient, oldName)) return true;
        if (v.temporaryChangeId) return false;
        const dateStr = getVisitDate(v);
        if (getClientRestriction(newClient, dateStr)) return false;
        const pattern = (newClient.timePatterns || []).find(p => visitMatchesPattern(v, p));
        if (pattern && isPatternMovedFromDate(newClient, pattern, dateStr)) return false;
        return true;
    });

    (newClient.temporaryChanges || []).forEach(change => {
        if (getClientRestriction(newClient, change.newDate)) return;
        const pattern = (newClient.timePatterns || []).find(p => p.id === change.sourcePatternId) || {
            id: change.sourcePatternId,
            startTime: change.sourceStartTime,
            endTime: change.sourceEndTime
        };
        const assignment = assignmentByChange.get(change.id) || {};
        addClientVisitIfMissing(newClient, change.newDate, pattern, {
            startTime: change.startTime,
            endTime: change.endTime,
            temporaryChangeId: change.id,
            isTemporaryChange: true,
            sourceDate: change.sourceDate,
            helperId: assignment.helperId,
            helper2Id: assignment.helper2Id
        });
    });

    const affectedDates = new Set([currentDate]);
    [oldClient, newClient].filter(Boolean).forEach(c => {
        (c.cancellationDates || []).forEach(x => affectedDates.add(x.date));
        (c.temporaryChanges || []).forEach(x => { affectedDates.add(x.sourceDate); affectedDates.add(x.newDate); });
        expandPeriodDates(c.suspensionPeriods || []).forEach(d => affectedDates.add(d));
    });
    affectedDates.forEach(dateStr => {
        if (dateStr) ensureClientVisitsForDate(newClient, dateStr);
    });
}

function saveClientForm() {
    const name = document.getElementById("client-form-name").value.trim();
    if (!name) return alert("利用者名を入力してください。");

    normalizeClientRules();
    for (const change of tempTemporaryChanges) {
        if (change.sourceDate === change.newDate) return alert("その週だけ曜日変更は、元の日と変更先の日を別の日にしてください。");
        if (change.endTime <= change.startTime) return alert("その週だけ曜日変更の終了時間は開始時間より後にしてください。");
    }

    const checkboxes = document.querySelectorAll("#client-helper-checkboxes input[type=checkbox]");
    const allChecked = Array.from(checkboxes).every(cb => cb.checked);
    const availableHelperIds = allChecked ? [] : Array.from(checkboxes).filter(cb => cb.checked).map(cb => cb.value);
    const visitWeekdays = [...new Set(tempPatterns.flatMap(p => (p.weekdays && p.weekdays.length ? p.weekdays : [p.weekday]).filter(Boolean)))];
    const oldClient = editingClientId ? clients.find(c => c.id === editingClientId) : null;

    const data = {
        id: editingClientId || `client_${Date.now()}`,
        name,
        kana: document.getElementById("client-form-kana").value.trim(),
        address: document.getElementById("client-form-address").value.trim(),
        serviceEndDate: document.getElementById("client-form-end-date").value || "",
        remarks: document.getElementById("client-form-remarks").value.trim(),
        availableHelperIds,
        visitWeekdays,
        timePatterns: JSON.parse(JSON.stringify(tempPatterns)),
        suspensionPeriods: JSON.parse(JSON.stringify(tempSuspensionPeriods)),
        cancellationDates: JSON.parse(JSON.stringify(tempCancellationDates)),
        temporaryChanges: JSON.parse(JSON.stringify(tempTemporaryChanges))
    };

    if (editingClientId) {
        const idx = clients.findIndex(c => c.id === editingClientId);
        if (idx !== -1) clients[idx] = data;
    } else {
        clients.push(data);
    }

    syncClientScheduleRules(oldClient, data);
    saveState();
    closeClientModal();
    render();
}

function deleteClient() {
    if (!editingClientId) return;
    const client = clients.find(c => c.id === editingClientId);
    if (!client) return;
    const message = `この利用者を完全削除しますか？
過去のシフト履歴は残し、本日以降の関連シフトを削除します。
利用終了の場合は、削除せず『利用終了日』の登録がおすすめです。`;
    if (!confirm(message)) return;

    visits = visits.filter(v => {
        if (!isVisitForClient(v, client)) return true;
        return getVisitDate(v) < currentDate;
    });
    clients = clients.filter(c => c.id !== editingClientId);
    helpers.forEach(h => {
        if (Array.isArray(h.fixedClientIds)) {
            h.fixedClientIds = h.fixedClientIds.filter(id => id !== editingClientId);
        }
    });
    saveState();
    closeClientModal();
    render();
}


// =====================
// Auto Scheduler
// =====================
// 自動シフト割り当て（見本の考え方を再現）
// 優先: ①対応可能ヘルパー厳守 ②担当継続性 ③一緒に支援 ④連続配置 ⑤負荷平準化
// 二人介助・隔週・一緒に支援(曜日限定)に対応
// =====================

const DAY_NAMES_JP = ["日","月","火","水","木","金","土"];

// remarksから「一緒に支援」の対象曜日を抽出（例:「政枝様の木曜日と一緒に支援」→["木"]）
// 曜日指定がなければnull（=全曜日対象）
function parseLinkedWeekdays(remarks) {
    if (!remarks || !remarks.includes("一緒に支援")) return undefined; // 連携なし
    const found = [];
    ["月","火","水","木","金","土","日"].forEach(d => {
        if (remarks.includes(d + "曜")) found.push(d);
    });
    return found.length > 0 ? found : null; // null = 全曜日
}

// 指定日の未割り当てvisitを1日分割り当て。割り当てた件数を返す
function autoScheduleForDate(targetDate) {
    let count = 0;
    const dayVisits = visits.filter(v => (v.date === targetDate || v.day === targetDate) && v.helperId === null);
    dayVisits.sort((a, b) => timeToAbsoluteMinutes(a.startTime) - timeToAbsoluteMinutes(b.startTime));
    const activeHelpers = helpers.filter(h => !isHelperOffToday(h, targetDate));
    const todayDayName = DAY_NAMES_JP[new Date(targetDate).getDay()];

    // 各ヘルパーの当日の稼働可能分(分)を事前計算（充足率ベースの平準化用）
    const capacityMap = {};
    activeHelpers.forEach(h => {
        let cap = 0;
        parseActiveHours(h.workHours).forEach(s => {
            cap += timeToAbsoluteMinutes(s.end) - timeToAbsoluteMinutes(s.start);
        });
        capacityMap[h.id] = cap > 0 ? cap : 480;
    });

    // 過去実績（対象日より前の全日、同一曜日は重み2倍）
    const historyMap = {};
    visits.forEach(v => {
        const vDate = v.date || v.day;
        if (!vDate || vDate >= targetDate) return;
        const clientKey = v.clientMasterId || v.clientName;
        const dayName = DAY_NAMES_JP[new Date(vDate).getDay()];
        const w = dayName === todayDayName ? 2 : 1;
        if (v.helperId) {
            const k = `${clientKey}__${v.helperId}`;
            historyMap[k] = (historyMap[k] || 0) + w;
        }
        if (v.helper2Id) {
            const k2 = `${clientKey}__${v.helper2Id}`;
            historyMap[k2] = (historyMap[k2] || 0) + w;
        }
    });

    // 李さん(管理者・唯一の男性)のID
    const managerId = (helpers.find(h => h.name === "李　聖" || h.name === "李 聖" || (h.role || "").includes("管理")) || {}).id;

    // 各訪問の「対応可能な出勤ヘルパー数(希少度)」を算出。
    // 李さんが対応できない訪問で、対応可能な出勤者が少ない(=女性枠が逼迫)ものを検出。
    // → こういう訪問が多い日ほど、李さんに男性OK訪問を回して女性枠を空ける必要がある
    function availableActiveCount(vv) {
        const cm = clients.find(c => c.id === vv.clientMasterId) || clients.find(c => c.name === vv.clientName);
        const ids = (cm && cm.availableHelperIds && cm.availableHelperIds.length > 0) ? cm.availableHelperIds : null;
        return activeHelpers.filter(h => {
            if (ids && !ids.includes(h.id)) return false;
            return canAutoAssignHelperToVisit(h, vv, cm);
        }).length;
    }
    // 「李さんが対応不可 かつ 対応可能出勤者が少ない逼迫訪問」の時間帯を収集
    const tightTimeRanges = dayVisits.filter(vv => {
        const cm = clients.find(c => c.id === vv.clientMasterId) || clients.find(c => c.name === vv.clientName);
        const ids = (cm && cm.availableHelperIds && cm.availableHelperIds.length > 0) ? cm.availableHelperIds : null;
        const managerCanDo = !ids || (managerId && ids.includes(managerId));
        return !managerCanDo && availableActiveCount(vv) <= 3;
    }).map(vv => ({ s: timeToAbsoluteMinutes(vv.startTime), e: timeToAbsoluteMinutes(vv.endTime), ids: (() => {
        const cm = clients.find(c => c.id === vv.clientMasterId) || clients.find(c => c.name === vv.clientName);
        return (cm && cm.availableHelperIds && cm.availableHelperIds.length > 0) ? cm.availableHelperIds : null;
    })() }));
    const hasTightFemaleOnly = tightTimeRanges.length > 0;

    dayVisits.forEach(v => {
        const clientKey = v.clientMasterId || v.clientName;
        const clientMaster = clients.find(c => c.id === v.clientMasterId);
        const availableIds = (clientMaster && clientMaster.availableHelperIds && clientMaster.availableHelperIds.length > 0)
            ? clientMaster.availableHelperIds : null;

        const needsDouble = (v.remarks || "").includes("二人介助") || (v.remarks || "").includes("ダブル");
        // 固定訪問先に登録されている利用者は、AIではその登録さんだけを主担当候補にする。
        // 固定担当が公休・時間重複などで入れない場合は、社員へ勝手に変更せず未割り当てで残す。
        const fixedPrimaryHelperIds = getConfiguredFixedRouteHelperIdsForVisit(v, clientMaster);
        const hasFixedPrimary = fixedPrimaryHelperIds.length > 0;

        // 一緒に支援: この曜日が連携対象か判定
        const linkedWeekdays = parseLinkedWeekdays(v.remarks);
        const isLinkedToday = linkedWeekdays !== undefined &&
            (linkedWeekdays === null || linkedWeekdays.includes(todayDayName));

        const vStart = timeToAbsoluteMinutes(v.startTime);
        const vEnd = timeToAbsoluteMinutes(v.endTime);

        const candidates = [];
        let bestHelper = null;
        let bestScore = -Infinity;

        activeHelpers.forEach(h => {
            if (availableIds && !availableIds.includes(h.id)) return;
            // 登録・バイト等は固定訪問先以外にAIで割り当てない。手動変更は従来どおり可能。
            if (!canAutoAssignHelperToVisit(h, v, clientMaster)) return;
            const shifts = parseActiveHours(h.workHours);
            if (!isWithinActiveHours(v.startTime, v.endTime, shifts)) return;

            const currentAssigned = visits.filter(cv =>
                (cv.date === targetDate || cv.day === targetDate) &&
                (cv.helperId === h.id || cv.helper2Id === h.id));

            let overlaps = false;
            let minGap = Infinity;
            for (let cv of currentAssigned) {
                const cs = timeToAbsoluteMinutes(cv.startTime);
                const ce = timeToAbsoluteMinutes(cv.endTime);
                if (vStart < ce && vEnd > cs) { overlaps = true; break; }
                const gap = vStart >= ce ? vStart - ce : cs - vEnd;
                if (gap < minGap) minGap = gap;
            }
            if (overlaps) return;

            let score = 0;

            // ② 担当継続性
            const hist = historyMap[`${clientKey}__${h.id}`] || 0;
            score += Math.min(hist, 20) * 100;

            // 同じ日に同じ利用者を既に担当していれば強く優先
            if (currentAssigned.some(cv => (cv.clientMasterId || cv.clientName) === clientKey)) score += 150;

            // ③ 一緒に支援: 該当曜日で、隣接する相方と同じヘルパーに寄せる
            if (isLinkedToday) {
                const adjacentLinked = currentAssigned.some(cv => {
                    const cvLinked = parseLinkedWeekdays(cv.remarks);
                    const cvIsLinkedToday = cvLinked !== undefined &&
                        (cvLinked === null || cvLinked.includes(todayDayName));
                    if (!cvIsLinkedToday) return false;
                    const cs = timeToAbsoluteMinutes(cv.startTime);
                    const ce = timeToAbsoluteMinutes(cv.endTime);
                    const gap = vStart >= ce ? vStart - ce : cs - vEnd;
                    return gap <= 30;
                });
                if (adjacentLinked) score += 300;
            }

            // ④ 連続配置
            if (currentAssigned.length > 0 && minGap !== Infinity) {
                if (minGap <= 30) score += 80;
                else if (minGap <= 60) score += 50;
                else if (minGap <= 120) score += 20;
            }

            // ⑤ 負荷平準化（充足率ベース）: 稼働可能時間に対して空いているヘルパーを優先
            //    見本のように登録ヘルパーも遊ばせず、稼働枠に合う訪問を回す
            let mins = 0;
            currentAssigned.forEach(cv => { mins += timeToAbsoluteMinutes(cv.endTime) - timeToAbsoluteMinutes(cv.startTime); });
            const fillRate = mins / capacityMap[h.id]; // 0〜1
            score -= fillRate * 250; // 充足率が高い(埋まってる)ほど減点 → 空きに回す
            score -= mins * 0.05;    // 微調整

            // 固定訪問先に一致する登録・バイト等は最優先で維持する。
            // 固定先以外は候補から除外済みなので、AI都合で担当先が変わることはない。
            if (isFixedRouteHelper(h)) {
                score += 5000;
                if (currentAssigned.length === 0) score += 40;
            }

            // 李聖(管理者・唯一の男性)の使い方:
            // 通常は控えめ(-600)。ただし「女性しか対応できない逼迫訪問」がある日は、
            // 李さんが対応できる男性OK訪問を積極的に李さんへ回し、女性ヘルパーを空ける。
            // （= 手動でやっていた「李さんに男性OKを回して女性枠を確保」を自動化）
            if (h.name === "李　聖" || h.name === "李 聖" || (h.role || "").includes("管理")) {
                // 逼迫訪問と同時間帯の男性OK訪問なら、李さんが取って女性枠を空ける
                const overlapsTight = tightTimeRanges.some(t => vStart < t.e && vEnd > t.s);
                if (overlapsTight) {
                    score += 300;   // 女性枠を空けるため優先（過剰にしない）
                } else {
                    score -= 600;   // 通常は控えめ（女性しか対応不可の訪問を空けておく）
                }
            }

            candidates.push({ helper: h, score });
            const canBePrimary = !hasFixedPrimary || fixedPrimaryHelperIds.includes(h.id);
            if (canBePrimary && score > bestScore) { bestScore = score; bestHelper = h; }
        });

        if (bestHelper) {
            v.helperId = bestHelper.id;
            count++;
            // 二人介助: 候補（重複チェック済み）から2人目を選ぶ
            if (needsDouble) {
                candidates.sort((a, b) => b.score - a.score);
                const second = candidates.find(c => c.helper.id !== bestHelper.id);
                if (second) v.helper2Id = second.helper.id;
            }
        }
    });

    return count;
}

function runAutoScheduler() {
    const total = autoScheduleForDate(currentDate);
    if (total > 0) {
        saveState(); render();
        alert(`${total} 件を自動割り当てしました。`);
    } else {
        alert("自動割り当て可能な利用者さんがいません。");
    }
}

// 1週間（currentDateから7日間）を自動作成
function runAutoScheduleWeek() {
    let total = 0;
    let daysProcessed = 0;
    const base = new Date(currentDate);
    for (let i = 0; i < 7; i++) {
        const d = new Date(base);
        d.setDate(base.getDate() + i);
        const dateStr = d.toISOString().split('T')[0];
        // その日の通常予定・臨時変更を未割り当てへ追加
        autoAddVisitsForDate(dateStr);
        total += autoScheduleForDate(dateStr);
        daysProcessed++;
    }
    if (total > 0) {
        saveState(); render();
        alert(`${daysProcessed}日間で ${total} 件を自動割り当てしました。`);
    } else {
        alert("自動割り当て可能な利用者さんがいませんでした。");
    }
}


// =====================
// 一覧モーダル
// =====================
function openHelperListModal() {
    const tbody = document.getElementById("helper-list-body");
    tbody.innerHTML = "";
    if (helpers.length === 0) {
        tbody.innerHTML = `<tr><td colspan="9" style="text-align:center; color:var(--text-muted); padding:24px;">ヘルパーが登録されていません</td></tr>`;
    } else {
        helpers.forEach(h => {
            const fixedNames = isFixedRouteHelper(h)
                ? (h.fixedClientIds || []).map(id => { const c = clients.find(x => x.id === id); return c ? c.name : ""; }).filter(Boolean)
                : [];
            const fixedLabel = isFixedRouteHelper(h)
                ? (fixedNames.length > 0 ? fixedNames.join("・") : "未設定（AI割当なし）")
                : "-";
            const tr = document.createElement("tr");
            tr.innerHTML = `
                <td><strong>${h.name}</strong></td>
                <td>${h.gender || "-"}</td>
                <td>${h.role || "-"}</td>
                <td>${fixedLabel}</td>
                <td>${h.offDays || "-"}</td>
                <td>${h.workHours || "-"}</td>
                <td>${h.residence || "-"}</td>
                <td>${h.experience || "-"}</td>
                <td><button class="btn btn-icon-only" onclick="editHelper('${h.id}'); document.getElementById('modal-overlay-helper-list').classList.remove('show')" title="編集"><i data-lucide="pencil" size="14"></i></button></td>
            `;
            tbody.appendChild(tr);
        });
    }
    document.getElementById("modal-overlay-helper-list").classList.add("show");
    lucide.createIcons();
}

function getClientStatusBadges(client) {
    const badges = [];
    const restriction = getClientRestriction(client, currentDate);
    if (restriction) {
        const cls = restriction.type === "ended" ? "end" : restriction.type;
        badges.push(`<span class="client-status-badge client-status-${cls}">${restriction.label}</span>`);
    } else {
        badges.push(`<span class="client-status-badge client-status-active">利用中</span>`);
    }
    if (client.serviceEndDate && currentDate <= client.serviceEndDate) {
        badges.push(`<span class="client-status-badge client-status-end">終了予定 ${client.serviceEndDate}</span>`);
    }
    if ((client.suspensionPeriods || []).length > 0) {
        badges.push(`<span class="client-status-badge client-status-hospital">休止 ${(client.suspensionPeriods || []).length}件</span>`);
    }
    if ((client.cancellationDates || []).length > 0) {
        badges.push(`<span class="client-status-badge client-status-cancel">キャンセル ${(client.cancellationDates || []).length}件</span>`);
    }
    if ((client.temporaryChanges || []).length > 0) {
        badges.push(`<span class="client-status-badge client-status-move">臨時変更 ${(client.temporaryChanges || []).length}件</span>`);
    }
    return badges.join(" ");
}

function openClientModalFromList(clientId = null) {
    returnToClientListAfterEdit = true;
    document.getElementById("modal-overlay-client-list").classList.remove("show");
    openClientModal(clientId);
}

function openClientListModal() {
    const tbody = document.getElementById("client-list-body");
    tbody.innerHTML = "";
    if (clients.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; color:var(--text-muted); padding:24px;">利用者が登録されていません</td></tr>`;
    } else {
        sortClientsGojuon(clients).forEach(c => {
            const availableLabel = (!c.availableHelperIds || c.availableHelperIds.length === 0)
                ? "全員"
                : c.availableHelperIds.map(id => { const h = helpers.find(h => h.id === id); return h ? h.name : ""; }).filter(Boolean).join("・");
            const weekdays = (c.visitWeekdays && c.visitWeekdays.length > 0) ? c.visitWeekdays.join("・") : "-";
            const flags = [];
            if ((c.timePatterns || []).some(p => p.biweekly)) flags.push('<span style="background:#fff3e0;color:#e65100;padding:1px 5px;border-radius:3px;font-size:11px;">隔週</span>');
            if ((c.remarks || "").includes("二人介助") || (c.remarks || "").includes("ダブル")) flags.push('<span style="background:#e3f2fd;color:#0056b3;padding:1px 5px;border-radius:3px;font-size:11px;">二人介助</span>');
            if ((c.remarks || "").includes("一緒に支援")) flags.push('<span style="background:#f3e8ff;color:#7c3aed;padding:1px 5px;border-radius:3px;font-size:11px;">一緒に支援</span>');
            const tr = document.createElement("tr");
            tr.innerHTML = `
                <td><strong>${c.name}</strong>${c.kana ? `<div style="font-size:10px;color:var(--text-muted);">${c.kana}</div>` : ''}</td>
                <td>${c.address || "-"}</td>
                <td>${weekdays}</td>
                <td>${getClientStatusBadges(c)}</td>
                <td>${availableLabel}</td>
                <td>${flags.join(" ") || (c.remarks || "-")}</td>
                <td><button class="btn btn-icon-only" onclick="openClientModalFromList('${c.id}')" title="編集"><i data-lucide="pencil" size="14"></i></button></td>
            `;
            tbody.appendChild(tr);
        });
    }
    document.getElementById("modal-overlay-client-list").classList.add("show");
    lucide.createIcons();
}

// =====================
// カレンダー
// =====================
let calViewDate = new Date();

function openCalendarModal() {
    calViewDate = new Date(currentDate);
    renderCalendar();
    document.getElementById("modal-overlay-calendar").classList.add("show");
    lucide.createIcons();
}

function renderCalendar() {
    const year = calViewDate.getFullYear();
    const month = calViewDate.getMonth();
    const dayNames = ["日","月","火","水","木","金","土"];

    document.getElementById("cal-month-label").innerText = `${year}年 ${month + 1}月`;

    const grid = document.getElementById("cal-days-grid");
    grid.innerHTML = "";

    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();

    // 空白マス
    for (let i = 0; i < firstDay; i++) {
        const blank = document.createElement("div");
        blank.className = "cal-day cal-day-blank";
        grid.appendChild(blank);
    }

    for (let d = 1; d <= daysInMonth; d++) {
        const dateStr = `${year}-${String(month + 1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
        const dayOfWeek = new Date(year, month, d).getDay();

        // その日にシフトがあるか
        const hasShift = visits.some(v => (v.date === dateStr || v.day === dateStr) && v.helperId !== null);
        const isToday = dateStr === new Date().toISOString().split('T')[0];
        const isSelected = dateStr === currentDate;

        const cell = document.createElement("div");
        cell.className = "cal-day" + 
            (isSelected ? " cal-day-selected" : "") +
            (isToday ? " cal-day-today" : "") +
            (dayOfWeek === 0 ? " cal-day-sun" : dayOfWeek === 6 ? " cal-day-sat" : "");

        cell.innerHTML = `<span class="cal-day-num">${d}</span>${hasShift ? '<span class="cal-shift-dot"></span>' : ''}`;

        cell.addEventListener("click", () => {
            currentDate = dateStr;
            updateDateUI();
            document.getElementById("modal-overlay-calendar").classList.remove("show");
        });
        grid.appendChild(cell);
    }
    lucide.createIcons();
}

// =====================
// バックアップ / 復元
// =====================
function backupData() {
    const data = {
        version: 2,
        exportedAt: new Date().toISOString(),
        helpers,
        visits,
        clients,
        dailyRemarks: getDailyRemarksStore()
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `SmartShiftCare_backup_${new Date().toISOString().slice(0,10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
}

function restoreData(e) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
        try {
            const data = JSON.parse(ev.target.result);
            if (!data.helpers && !data.clients) {
                alert('ファイルの形式が正しくありません。');
                return;
            }
            if (!confirm('データを取り込みますか？\n（ファイルに含まれる項目のみ上書きされます）')) return;

            // 利用者は取り込みデータの空欄を既存データで補完（住所・備考・対応可能ヘルパーが消えるのを防ぐ）
            if (data.clients !== undefined) {
                const existingByName = {};
                clients.forEach(cc => { existingByName[cc.name] = cc; });
                data.clients.forEach(nc => {
                    const oldc = existingByName[nc.name];
                    if (!oldc) return;
                    if (!(nc.address || "").trim() && (oldc.address || "").trim()) nc.address = oldc.address;
                    if (!(nc.remarks || "").trim() && (oldc.remarks || "").trim()) nc.remarks = oldc.remarks;
                    if ((!nc.availableHelperIds || nc.availableHelperIds.length === 0) &&
                        oldc.availableHelperIds && oldc.availableHelperIds.length > 0) {
                        nc.availableHelperIds = oldc.availableHelperIds;
                    }
                });
                clients = data.clients;
            }
            if (data.helpers !== undefined) helpers = data.helpers;
            if (data.visits !== undefined) visits = data.visits;
            if (data.dailyRemarks !== undefined) setDailyRemarksStore(data.dailyRemarks || {});
            normalizeDataStructures();
            saveState();
            updateDateUI();
            alert('復元が完了しました！');
        } catch(err) {
            alert('ファイルの読み込みに失敗しました。');
        }
    };
    reader.readAsText(file);
    e.target.value = '';
}

// =====================
// 印刷用シフト表
// =====================
function printShiftTable() {
    const dailyRemarkText = loadDailyRemark();
    const dayNames = ["日","月","火","水","木","金","土"];
    const dateObj = new Date(currentDate);
    const dateLabel = `${currentDate} (${dayNames[dateObj.getDay()]})`;

    // 時間軸: 7:30〜18:30
    const startAbsMin = 7 * 60 + 30;
    const endAbsMin = 18 * 60 + 30;
    const totalMin = endAbsMin - startAbsMin;

    // 時間ヘッダー行（7:30, 8:30 ... 18:30）
    let timeHeaders = '';
    for (let m = startAbsMin; m <= endAbsMin; m += 60) {
        const left = ((m - startAbsMin) / totalMin * 100).toFixed(2);
        const hh = Math.floor(m / 60);
        const mm = String(m % 60).padStart(2, '0');
        timeHeaders += `<div class="ph-time-label" style="left:${left}%">${hh}:${mm}</div>`;
    }

    // ヘルパー行
    let helperRows = '';
    helpers.forEach(h => {
        const isOff = isHelperOffToday(h, currentDate);
        const hVisits = visits
            .filter(v => (v.date === currentDate || v.day === currentDate) && (v.helperId === h.id || v.helper2Id === h.id))
            .sort((a, b) => timeToAbsoluteMinutes(a.startTime) - timeToAbsoluteMinutes(b.startTime));

        let blocks = '';
        hVisits.forEach(v => {
            const startMin = timeToAbsoluteMinutes(v.startTime) - startAbsMin;
            const endMin = timeToAbsoluteMinutes(v.endTime) - startAbsMin;
            const left = Math.max(0, startMin / totalMin * 100).toFixed(2);
            const width = Math.min(100 - left, (endMin - startMin) / totalMin * 100).toFixed(2);
            const isDouble = !!v.helper2Id;
            const isSecond = v.helper2Id === h.id && v.helperId !== h.id;
            const bgColor = isDouble ? '#dbeafe' : '#c7f2d8';
            const borderColor = isDouble ? '#3b82f6' : '#16a34a';
            const doubleIcon = isDouble ? ' 👥' : '';
            const secondLabel = isSecond ? ' <副>' : '';
            blocks += `
                <div class="ph-block" style="left:${left}%;width:${width}%;background:${bgColor};border-left:3px solid ${borderColor};">
                    <div class="ph-tv-time">${v.startTime}〜</div>
                    <div class="ph-tv-time">${v.endTime}</div>
                    <div class="ph-tv-name">${v.clientName}${doubleIcon}${secondLabel}</div>
                </div>`;
        });

        const offLabel = isOff ? '<span class="ph-off-badge">公休</span>' : '';
        helperRows += `
            <div class="ph-row ${isOff ? 'ph-off' : ''}">
                <div class="ph-helper-cell">
                    <div class="ph-helper-name">${h.name} <span class="ph-gender">${h.gender || ''}</span> ${offLabel}</div>
                    <div class="ph-helper-sub">${h.role || ''} 休:${h.offDays || '-'} 住:${h.residence || '-'}</div>
                    <div class="ph-helper-sub">${h.workHours || ''}</div>
                </div>
                <div class="ph-timeline">
                    ${blocks}
                    ${Array(11).fill(0).map((_, i) => `<div class="ph-grid-line" style="left:${(i+1)*60/totalMin*100}%"></div>`).join('')}
                </div>
            </div>`;
    });

    const html = `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<title>シフト表 ${dateLabel}</title>
<style>
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: 'Hiragino Kaku Gothic ProN', 'Meiryo', sans-serif; background: #fff; color: #111; font-size: 10px; }
.ph-header { text-align: center; padding: 6px 0 4px; border-bottom: 2px solid #333; margin-bottom: 4px; }
.ph-header h1 { font-size: 16px; font-weight: bold; }
.ph-header p { font-size: 11px; color: #555; margin-top: 2px; }
.ph-container { padding: 0 8px 8px; }
.ph-top-row { display: flex; }
.ph-time-bar { position: relative; height: 20px; flex: 1; border-bottom: 1px solid #ccc; margin-bottom: 2px; }
.ph-time-label { position: absolute; transform: translateX(-50%); font-size: 9px; color: #666; top: 3px; }
.ph-row { display: flex; align-items: stretch; border-bottom: 1px solid #e5e7eb; min-height: 60px; }
.ph-row.ph-off { background: #f3f4f6; }
.ph-helper-cell { width: 130px; min-width: 130px; padding: 4px 6px; border-right: 2px solid #d1d5db; display: flex; flex-direction: column; justify-content: center; gap: 1px; }
.ph-helper-name { font-weight: 700; font-size: 11px; display: flex; align-items: center; gap: 3px; flex-wrap: nowrap; white-space: nowrap; overflow: hidden; }
.ph-gender { font-size: 9px; padding: 1px 3px; border-radius: 3px; background: #fce7f3; color: #be185d; flex-shrink: 0; }
.ph-helper-sub { font-size: 9px; color: #6b7280; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ph-off-badge { background: #fee2e2; color: #dc2626; font-size: 9px; padding: 1px 4px; border-radius: 3px; font-weight: 600; flex-shrink: 0; }
.ph-timeline { flex: 1; position: relative; overflow: hidden; }
.ph-grid-line { position: absolute; top: 0; bottom: 0; width: 1px; background: #e5e7eb; z-index: 0; }
.ph-block { z-index: 1; }
.ph-block { position: absolute; top: 2px; bottom: 2px; border-radius: 3px; padding: 2px 4px; overflow: hidden; display: flex; flex-direction: column; justify-content: center; gap: 1px; }
.ph-tv-time { font-size: 7px; font-weight: 600; color: #444; white-space: nowrap; line-height: 1.1; flex-shrink: 0; overflow: hidden; text-overflow: clip; letter-spacing: -0.3px; }
.ph-tv-name { font-size: 10px; font-weight: 700; white-space: normal; word-break: break-all; line-height: 1.3; }
.ph-daily-remarks { margin-top: 6px; padding: 6px 8px; border: 1px solid #ccc; border-radius: 4px; font-size: 10px; line-height: 1.6; } .ph-daily-remarks strong { color: #333; }
.ph-legend { display: flex; gap: 12px; padding: 6px 8px; font-size: 10px; border-top: 1px solid #e5e7eb; margin-top: 4px; }
.ph-legend-item { display: flex; align-items: center; gap: 4px; }
.ph-legend-color { width: 12px; height: 12px; border-radius: 2px; }
@media print {
    body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    @page { margin: 8mm; size: A4 landscape; }
}
</style>
</head>
<body>
<div class="ph-header">
    <h1>訪問介護シフト表</h1>
    <p>${dateLabel}</p>
</div>
<div class="ph-container">
    <div style="display:flex;">
        <div style="width:130px; min-width:130px;"></div>
        <div class="ph-time-bar" style="flex:1; margin-left:0;">${timeHeaders}</div>
    </div>
    ${helperRows}
    ${dailyRemarkText ? `<div class="ph-daily-remarks"><strong>▽ 備考・注意事項</strong><div>${dailyRemarkText.replace(/</g,'&lt;').replace(/\n/g,'<br>')}</div></div>` : ''}
    <div class="ph-legend">
        <div class="ph-legend-item"><div class="ph-legend-color" style="background:#c7f2d8;border-left:3px solid #16a34a;"></div> 通常訪問</div>
        <div class="ph-legend-item"><div class="ph-legend-color" style="background:#dbeafe;border-left:3px solid #3b82f6;"></div> ダブルヘルパー</div>
    </div>
</div>
<script>window.onload = () => window.print();<\/script>
</body>
</html>`;

    const win = window.open('', '_blank');
    win.document.write(html);
    win.document.close();
}

// 印刷/画像で共通利用するスタイル
function shiftTableStyles() {
    return `* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: 'Hiragino Kaku Gothic ProN', 'Meiryo', sans-serif; background: #fff; color: #111; font-size: 10px; }
.ph-header { text-align: center; padding: 6px 0 4px; border-bottom: 2px solid #333; margin-bottom: 4px; }
.ph-header h1 { font-size: 16px; font-weight: bold; }
.ph-header p { font-size: 11px; color: #555; margin-top: 2px; }
.ph-day-title { font-size: 14px; font-weight: bold; background: #eef2ff; color: #3730a3; padding: 5px 10px; border-radius: 4px; margin: 10px 8px 4px; }
.ph-container { padding: 0 8px 8px; }
.ph-time-bar { position: relative; height: 20px; flex: 1; border-bottom: 1px solid #ccc; margin-bottom: 2px; }
.ph-time-label { position: absolute; transform: translateX(-50%); font-size: 9px; color: #666; top: 3px; }
.ph-row { display: flex; align-items: stretch; border-bottom: 1px solid #e5e7eb; min-height: 60px; }
.ph-row.ph-off { background: #f3f4f6; }
.ph-helper-cell { width: 130px; min-width: 130px; padding: 4px 6px; border-right: 2px solid #d1d5db; display: flex; flex-direction: column; justify-content: center; gap: 1px; }
.ph-helper-name { font-weight: 700; font-size: 11px; display: flex; align-items: center; gap: 3px; flex-wrap: nowrap; white-space: nowrap; overflow: hidden; }
.ph-gender { font-size: 9px; padding: 1px 3px; border-radius: 3px; background: #fce7f3; color: #be185d; flex-shrink: 0; }
.ph-helper-sub { font-size: 9px; color: #6b7280; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ph-off-badge { background: #fee2e2; color: #dc2626; font-size: 9px; padding: 1px 4px; border-radius: 3px; font-weight: 600; flex-shrink: 0; }
.ph-timeline { flex: 1; position: relative; overflow: hidden; }
.ph-grid-line { position: absolute; top: 0; bottom: 0; width: 1px; background: #e5e7eb; z-index: 0; }
.ph-block { z-index: 1; position: absolute; top: 2px; bottom: 2px; border-radius: 3px; padding: 2px 4px; overflow: hidden; display: flex; flex-direction: column; justify-content: center; gap: 1px; }
.ph-tv-time { font-size: 7px; font-weight: 600; color: #444; white-space: nowrap; line-height: 1.1; flex-shrink: 0; overflow: hidden; text-overflow: clip; letter-spacing: -0.3px; }
.ph-tv-name { font-size: 10px; font-weight: 700; white-space: normal; word-break: break-all; line-height: 1.3; }
.ph-daily-remarks { margin: 6px 8px 0; padding: 6px 8px; border: 1px solid #ccc; border-radius: 4px; font-size: 10px; line-height: 1.6; }
.ph-daily-remarks strong { color: #333; }`;
}

// 指定日1日分のシフト表HTML（見出し＋タイムライン＋備考）を返す
function buildDayShiftHTML(dateStr, withDayTitle) {
    const dayNames = ["日","月","火","水","木","金","土"];
    const dObj = new Date(dateStr);
    const label = `${dateStr} (${dayNames[dObj.getDay()]})`;
    const startAbsMin = 7 * 60 + 30;
    const endAbsMin = 18 * 60 + 30;
    const totalMin = endAbsMin - startAbsMin;

    let timeHeaders = '';
    for (let m = startAbsMin; m <= endAbsMin; m += 60) {
        const left = ((m - startAbsMin) / totalMin * 100).toFixed(2);
        const hh = Math.floor(m / 60);
        const mm = String(m % 60).padStart(2, '0');
        timeHeaders += `<div class="ph-time-label" style="left:${left}%">${hh}:${mm}</div>`;
    }

    let helperRows = '';
    helpers.forEach(h => {
        const isOff = isHelperOffToday(h, dateStr);
        const hVisits = visits
            .filter(v => (v.date === dateStr || v.day === dateStr) && (v.helperId === h.id || v.helper2Id === h.id))
            .sort((a, b) => timeToAbsoluteMinutes(a.startTime) - timeToAbsoluteMinutes(b.startTime));
        let blocks = '';
        hVisits.forEach(v => {
            const sM = timeToAbsoluteMinutes(v.startTime) - startAbsMin;
            const eM = timeToAbsoluteMinutes(v.endTime) - startAbsMin;
            const left = Math.max(0, sM / totalMin * 100).toFixed(2);
            const width = Math.min(100 - left, (eM - sM) / totalMin * 100).toFixed(2);
            const isDouble = !!v.helper2Id;
            const isSecond = v.helper2Id === h.id && v.helperId !== h.id;
            const bg = isDouble ? '#dbeafe' : '#c7f2d8';
            const bd = isDouble ? '#3b82f6' : '#16a34a';
            const dIcon = isDouble ? ' 👥' : '';
            const sLabel = isSecond ? ' <副>' : '';
            blocks += `<div class="ph-block" style="left:${left}%;width:${width}%;background:${bg};border-left:3px solid ${bd};">
                <div class="ph-tv-time">${v.startTime}〜</div>
                <div class="ph-tv-time">${v.endTime}</div>
                <div class="ph-tv-name">${v.clientName}${dIcon}${sLabel}</div>
            </div>`;
        });
        const offLabel = isOff ? '<span class="ph-off-badge">公休</span>' : '';
        helperRows += `<div class="ph-row ${isOff ? 'ph-off' : ''}">
            <div class="ph-helper-cell">
                <div class="ph-helper-name">${h.name} <span class="ph-gender">${h.gender || ''}</span> ${offLabel}</div>
                <div class="ph-helper-sub">${h.role || ''} 休:${h.offDays || '-'}</div>
                <div class="ph-helper-sub">${h.workHours || ''}</div>
            </div>
            <div class="ph-timeline">
                ${blocks}
                ${Array(11).fill(0).map((_, i) => `<div class="ph-grid-line" style="left:${(i+1)*60/totalMin*100}%"></div>`).join('')}
            </div>
        </div>`;
    });

    // 日別備考
    const store = getDailyRemarksStore();
    const remarkTxt = store[dateStr] || '';

    return `${withDayTitle ? `<div class="ph-day-title">${label}</div>` : ''}
    <div class="ph-container">
        <div style="display:flex;">
            <div style="width:130px; min-width:130px;"></div>
            <div class="ph-time-bar" style="flex:1; margin-left:0;">${timeHeaders}</div>
        </div>
        ${helperRows}
        ${remarkTxt ? `<div class="ph-daily-remarks"><strong>▽ 備考・注意事項</strong><div>${remarkTxt.replace(/</g,'&lt;').replace(/\n/g,'<br>')}</div></div>` : ''}
    </div>`;
}

// 選択中の1日分を画像として保存（LINE添付用）
async function saveCurrentDayAsImage() {
    if (typeof html2canvas === 'undefined') {
        alert('画像化ライブラリを読み込めませんでした。ネット接続を確認してください。');
        return;
    }

    autoAddVisitsForDate(currentDate);
    const dayNames = ["日", "月", "火", "水", "木", "金", "土"];
    const base = new Date(`${currentDate}T00:00:00`);
    const dateLabel = `${currentDate}（${dayNames[base.getDay()]}）`;
    const dayHTML = buildDayShiftHTML(currentDate, false);

    const holder = document.createElement('div');
    holder.style.position = 'fixed';
    holder.style.left = '-99999px';
    holder.style.top = '0';
    holder.style.width = '900px';
    holder.style.background = '#fff';
    holder.innerHTML = `<style>${shiftTableStyles()}</style>
        <div id="day-capture-target" style="width:900px; background:#fff; padding:12px;">
            <div class="ph-header">
                <h1>訪問介護シフト表</h1>
                <p>${dateLabel}</p>
            </div>
            ${dayHTML}
            <div style="text-align:center; font-size:9px; color:#999; padding:8px;">SmartShift Care</div>
        </div>`;
    document.body.appendChild(holder);

    const btn = document.getElementById("btn-save-image");
    const origText = btn ? btn.innerHTML : '';
    if (btn) { btn.disabled = true; btn.innerHTML = '画像を生成中...'; }

    try {
        const target = holder.querySelector('#day-capture-target');
        const canvas = await html2canvas(target, {
            scale: 2, backgroundColor: '#ffffff', useCORS: true, logging: false
        });
        const link = document.createElement('a');
        link.download = `シフト表_${currentDate}_1日.png`;
        link.href = canvas.toDataURL('image/png');
        link.click();
    } catch(err) {
        alert('画像の生成に失敗しました: ' + err.message);
    } finally {
        document.body.removeChild(holder);
        if (btn) { btn.disabled = false; btn.innerHTML = origText; }
        if (window.lucide) lucide.createIcons();
    }
}

// 1週間分をまとめて印刷（各日をA4横1枚に改ページ）
function printWeekShiftTable() {
    const dayNames = ["日","月","火","水","木","金","土"];
    const base = new Date(currentDate);
    const endDate = new Date(base); endDate.setDate(base.getDate() + 6);
    const fmt = (dt) => `${dt.getMonth()+1}/${dt.getDate()}`;
    const rangeLabel = `${base.getFullYear()}年 ${fmt(base)}（${dayNames[base.getDay()]}）〜 ${fmt(endDate)}（${dayNames[endDate.getDay()]}）`;

    let pages = '';
    for (let i = 0; i < 7; i++) {
        const dt = new Date(base); dt.setDate(base.getDate() + i);
        const dateStr = dt.toISOString().split('T')[0];
        const dayHTML = buildDayShiftHTML(dateStr, false);
        const dayLabel = `${dateStr} (${dayNames[dt.getDay()]})`;
        pages += `<div class="ph-page">
            <div class="ph-header">
                <h1>訪問介護シフト表</h1>
                <p>${dayLabel}</p>
            </div>
            ${dayHTML}
            <div class="ph-legend">
                <div class="ph-legend-item"><div class="ph-legend-color" style="background:#c7f2d8;border-left:3px solid #16a34a;"></div> 通常訪問</div>
                <div class="ph-legend-item"><div class="ph-legend-color" style="background:#dbeafe;border-left:3px solid #3b82f6;"></div> ダブルヘルパー</div>
                <div class="ph-legend-item"><div class="ph-legend-color" style="background:#fef3c7;border-left:3px solid #d97706;"></div> スポット</div>
            </div>
        </div>`;
    }

    const html = `<!DOCTYPE html>
<html lang="ja"><head><meta charset="UTF-8">
<title>シフト表（1週間） ${rangeLabel}</title>
<style>
${shiftTableStyles()}
.ph-legend { display: flex; gap: 12px; padding: 6px 8px; font-size: 10px; border-top: 1px solid #e5e7eb; margin-top: 4px; }
.ph-legend-item { display: flex; align-items: center; gap: 4px; }
.ph-legend-color { width: 12px; height: 12px; border-radius: 2px; }
.ph-page { page-break-after: always; }
.ph-page:last-child { page-break-after: auto; }
@media print {
    body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    @page { margin: 8mm; size: A4 landscape; }
}
</style></head>
<body>
${pages}
<script>window.onload = () => window.print();<\/script>
</body></html>`;

    const win = window.open('', '_blank');
    win.document.write(html);
    win.document.close();
}



// ============================================================
// 2026-08 改善：入院・休止管理 / 新規相談AI / スポット利用
// ============================================================
function patternWeekdayLabel(pattern) {
    const days = (pattern && Array.isArray(pattern.weekdays) && pattern.weekdays.length)
        ? pattern.weekdays
        : (pattern && pattern.weekday ? [pattern.weekday] : []);
    return days.length ? days.join("・") : "曜日未設定";
}

function formatClientRegularSchedule(client) {
    const rows = (client.timePatterns || []).map(p =>
        `${patternWeekdayLabel(p)} ${p.startTime || "--:--"}〜${p.endTime || "--:--"}${p.biweekly ? " 隔週" : ""}`
    );
    return rows.length ? rows.join(" / ") : "未登録";
}

function getClientWeeklyMinutes(client) {
    return (client.timePatterns || []).reduce((sum, p) => {
        const days = (p.weekdays && p.weekdays.length) ? p.weekdays.length : (p.weekday ? 1 : 0);
        const duration = Math.max(0, timeToAbsoluteMinutes(p.endTime || "00:00") - timeToAbsoluteMinutes(p.startTime || "00:00"));
        return sum + duration * days;
    }, 0);
}

function openSuspendedModal() {
    const dateInput = document.getElementById("suspended-reference-date");
    if (dateInput) dateInput.value = currentDate;
    const filter = document.getElementById("suspended-filter");
    if (filter && !filter.value) filter.value = "current";
    renderSuspendedList();
    document.getElementById("modal-overlay-suspended").classList.add("show");
    if (window.lucide) lucide.createIcons();
}

function openClientModalFromSuspended(clientId) {
    returnToSuspendedAfterEdit = true;
    document.getElementById("modal-overlay-suspended").classList.remove("show");
    openClientModal(clientId);
}

function renderSuspendedList() {
    const tbody = document.getElementById("suspended-list-body");
    const summary = document.getElementById("suspended-summary");
    if (!tbody) return;
    const referenceDate = (document.getElementById("suspended-reference-date") || {}).value || currentDate;
    const filter = (document.getElementById("suspended-filter") || {}).value || "current";
    const rows = [];

    sortClientsGojuon(clients).forEach(client => {
        (client.suspensionPeriods || []).forEach(period => {
            if (!period.startDate) return;
            const endDate = period.endDate || period.startDate;
            const isCurrent = referenceDate >= period.startDate && referenceDate <= endDate;
            const isFuture = period.startDate > referenceDate;
            if (filter === "current" && !isCurrent) return;
            if (filter === "future" && !isFuture) return;
            rows.push({ client, period, isCurrent, isFuture });
        });
    });

    rows.sort((a,b) => {
        if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
        return a.period.startDate.localeCompare(b.period.startDate) || CLIENT_COLLATOR.compare(a.client.name, b.client.name);
    });

    tbody.innerHTML = "";
    if (rows.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:28px;">該当する入院・休止登録はありません。</td></tr>`;
    } else {
        rows.forEach(({client, period, isCurrent}) => {
            const tr = document.createElement("tr");
            const endDate = period.endDate || period.startDate;
            tr.innerHTML = `
                <td><strong>${escapeHtml(client.name)}</strong>${client.kana ? `<div class="list-subtext">${escapeHtml(client.kana)}</div>` : ""}</td>
                <td><span class="client-status-badge ${isCurrent ? 'client-status-hospital' : 'client-status-move'}">${isCurrent ? '休止中' : '休止予定'}</span></td>
                <td>${period.startDate}${endDate !== period.startDate ? `〜${endDate}` : ""}</td>
                <td>${escapeHtml(period.reason || "入院・休止")}</td>
                <td class="suspended-schedule-cell">${escapeHtml(formatClientRegularSchedule(client))}</td>
                <td>${escapeHtml(client.address || "-")}</td>
                <td><button class="btn btn-icon-only" onclick="openClientModalFromSuspended('${client.id}')" title="利用者情報を編集"><i data-lucide="pencil" size="14"></i></button></td>`;
            tbody.appendChild(tr);
        });
    }

    const uniqueCurrentClients = new Map();
    rows.filter(r => r.isCurrent).forEach(r => uniqueCurrentClients.set(r.client.id, r.client));
    const weeklyMinutes = [...uniqueCurrentClients.values()].reduce((sum,c) => sum + getClientWeeklyMinutes(c), 0);
    if (summary) {
        if (filter === "current") {
            summary.textContent = `${referenceDate} 時点：休止中 ${uniqueCurrentClients.size}名 / 通常予定 約${(weeklyMinutes / 60).toFixed(1)}時間/週`;
        } else {
            summary.textContent = `${rows.length}件の休止登録を表示中`;
        }
    }
    if (window.lucide) lucide.createIcons();
}

function normalizeAreaText(value) {
    return String(value || "")
        .normalize("NFKC")
        .replace(/[\s　]/g, "")
        .replace(/^.{2,4}[都道府県]/, "")
        .replace(/[0-9０-９]+(?:丁目|番地|番|号)?/g, "")
        .replace(/[\-ー−]/g, "");
}

function extractAreaTokens(value) {
    const text = normalizeAreaText(value);
    if (!text) return [];
    const tokens = new Set();
    const patterns = [
        /[^市区町村]{1,12}市/g,
        /[^市区町村]{1,12}区/g,
        /[^市区町村]{1,12}町/g,
        /[^市区町村]{1,12}村/g
    ];
    patterns.forEach(re => {
        const matches = text.match(re) || [];
        matches.forEach(m => tokens.add(m));
    });
    return [...tokens];
}

function commonPrefixLength(a, b) {
    const len = Math.min(a.length, b.length);
    let i = 0;
    while (i < len && a[i] === b[i]) i++;
    return i;
}

function areaSimilarity(a, b) {
    const aa = normalizeAreaText(a);
    const bb = normalizeAreaText(b);
    if (!aa || !bb) return 0;
    if (aa.includes(bb) || bb.includes(aa)) return 100;
    const ta = extractAreaTokens(aa);
    const tb = new Set(extractAreaTokens(bb));
    const commonTokens = ta.filter(t => tb.has(t));
    if (commonTokens.some(t => t.endsWith("区") || t.endsWith("町"))) return 90;
    if (commonTokens.some(t => t.endsWith("市"))) return 70;
    const prefix = commonPrefixLength(aa, bb);
    if (prefix >= 8) return 85;
    if (prefix >= 5) return 65;
    if (prefix >= 3) return 40;
    return 0;
}

function getVisitClientAddress(visit) {
    const client = clients.find(c => c.id === visit.clientMasterId) || clients.find(c => c.name === visit.clientName);
    return client ? (client.address || "") : "";
}

function helperWorkloadMinutesOnDate(helperId, dateStr) {
    return visits.filter(v => getVisitDate(v) === dateStr && (v.helperId === helperId || v.helper2Id === helperId))
        .reduce((sum, v) => sum + Math.max(0, timeToAbsoluteMinutes(v.endTime) - timeToAbsoluteMinutes(v.startTime)), 0);
}

function getAdjacentVisitsForHelper(helperId, dateStr, startTime, endTime) {
    const start = timeToAbsoluteMinutes(startTime);
    const end = timeToAbsoluteMinutes(endTime);
    const dayVisits = visits.filter(v => getVisitDate(v) === dateStr && (v.helperId === helperId || v.helper2Id === helperId));
    let previous = null;
    let next = null;
    dayVisits.forEach(v => {
        const s = timeToAbsoluteMinutes(v.startTime);
        const e = timeToAbsoluteMinutes(v.endTime);
        if (e <= start && (!previous || e > timeToAbsoluteMinutes(previous.endTime))) previous = v;
        if (s >= end && (!next || s < timeToAbsoluteMinutes(next.startTime))) next = v;
    });
    return { previous, next };
}

function buildNewRequestRecommendations({dateStr, startTime, endTime, address, femaleOnly, experienced}) {
    const start = timeToAbsoluteMinutes(startTime);
    const end = timeToAbsoluteMinutes(endTime);
    const candidates = [];

    helpers.forEach(h => {
        if (isHelperOffToday(h, dateStr)) return;
        // 登録・パート等は固定訪問先を守るため、新規相談AIでは候補にしない。
        if (isFixedRouteHelper(h)) return;
        if (femaleOnly && h.gender === "男性") return;
        if (!isWithinActiveHours(startTime, endTime, parseActiveHours(h.workHours))) return;

        const assigned = visits.filter(v => getVisitDate(v) === dateStr && (v.helperId === h.id || v.helper2Id === h.id));
        const overlap = assigned.some(v => start < timeToAbsoluteMinutes(v.endTime) && end > timeToAbsoluteMinutes(v.startTime));
        if (overlap) return;

        let score = 100;
        const reasons = ["希望時間に空きあり"];
        const adjacent = getAdjacentVisitsForHelper(h.id, dateStr, startTime, endTime);
        let proximity = areaSimilarity(address, h.residence || "");
        let proximitySource = proximity > 0 ? `居住地「${h.residence}」` : "";

        [adjacent.previous, adjacent.next].filter(Boolean).forEach(v => {
            const sim = areaSimilarity(address, getVisitClientAddress(v));
            if (sim > proximity) {
                proximity = sim;
                proximitySource = `${v.startTime} ${v.clientName}の訪問先`;
            }
        });

        if (proximity >= 80) {
            score += 70;
            reasons.push(`エリア近接度A（${proximitySource}と近い）`);
        } else if (proximity >= 55) {
            score += 45;
            reasons.push(`エリア近接度B（${proximitySource}と同一市区レベル）`);
        } else if (proximity > 0) {
            score += 20;
            reasons.push("エリア近接度C");
        } else if (address) {
            reasons.push("住所一致情報は少なめ");
        }

        if (adjacent.previous) {
            const gap = start - timeToAbsoluteMinutes(adjacent.previous.endTime);
            if (gap >= 30) score += 12;
            else if (gap < MIN_TRAVEL_TIME_MINUTES && proximity < 55) {
                score -= 35;
                reasons.push(`直前訪問から${gap}分（移動要確認）`);
            }
        }
        if (adjacent.next) {
            const gap = timeToAbsoluteMinutes(adjacent.next.startTime) - end;
            if (gap >= 30) score += 12;
            else if (gap < MIN_TRAVEL_TIME_MINUTES && proximity < 55) {
                score -= 35;
                reasons.push(`次の訪問まで${gap}分（移動要確認）`);
            }
        }

        const workload = helperWorkloadMinutesOnDate(h.id, dateStr);
        score -= workload / 12;
        if (workload <= 180) reasons.push("当日の負荷に余裕");
        if (experienced) {
            if (h.experience === "5年以上") { score += 30; reasons.push("経験5年以上"); }
            else if (h.experience === "1年〜5年") { score += 12; reasons.push("経験1年以上"); }
        }

        candidates.push({ helper: h, score, proximity, reasons, workload, adjacent });
    });

    return candidates.sort((a,b) => b.score - a.score || a.workload - b.workload).slice(0, 6);
}

function openAiRequestModal() {
    document.getElementById("ai-request-date").value = currentDate;
    document.getElementById("ai-request-start").value = "09:00";
    document.getElementById("ai-request-end").value = "10:00";
    document.getElementById("ai-recommend-results").innerHTML = `<div class="ai-empty">希望条件を入力して「担当候補を推薦」を押してください。</div>`;
    document.getElementById("modal-overlay-ai-request").classList.add("show");
    if (window.lucide) lucide.createIcons();
}

function renderAiRecommendations() {
    const dateStr = document.getElementById("ai-request-date").value;
    const startTime = formatTime(document.getElementById("ai-request-start").value);
    const endTime = formatTime(document.getElementById("ai-request-end").value);
    const address = document.getElementById("ai-request-address").value.trim();
    const femaleOnly = document.getElementById("ai-request-female-only").checked;
    const experienced = document.getElementById("ai-request-experienced").checked;
    const results = document.getElementById("ai-recommend-results");
    if (!dateStr || !startTime || !endTime) return alert("利用希望日と時間を入力してください。");
    if (endTime <= startTime) return alert("終了時間は開始時間より後にしてください。");

    const candidates = buildNewRequestRecommendations({dateStr, startTime, endTime, address, femaleOnly, experienced});
    if (!candidates.length) {
        results.innerHTML = `<div class="ai-empty ai-empty-warn">条件に合う空きヘルパーが見つかりませんでした。時間帯・条件の変更をご検討ください。</div>`;
        return;
    }

    results.innerHTML = candidates.map((c, idx) => {
        const areaLabel = c.proximity >= 80 ? "近接A" : c.proximity >= 55 ? "近接B" : c.proximity > 0 ? "近接C" : "距離情報少";
        return `<div class="ai-result-card ${idx === 0 ? 'top' : ''}">
            <div class="ai-rank">${idx + 1}</div>
            <div class="ai-result-main">
                <div class="ai-result-name">${escapeHtml(c.helper.name)} <span>${escapeHtml(c.helper.role || "")}</span></div>
                <div class="ai-result-tags"><span>${areaLabel}</span><span>当日 ${(c.workload/60).toFixed(1)}h</span><span>${escapeHtml(c.helper.experience || "経験未設定")}</span></div>
                <div class="ai-result-reasons">${c.reasons.map(r => `<span>・${escapeHtml(r)}</span>`).join("")}</div>
            </div>
            <button class="btn btn-secondary ai-spot-btn" onclick="openSpotFromAi('${c.helper.id}')">この担当でスポット追加</button>
        </div>`;
    }).join("");
}

function openSpotFromAi(helperId) {
    const name = document.getElementById("ai-request-name").value.trim();
    const dateStr = document.getElementById("ai-request-date").value;
    const start = document.getElementById("ai-request-start").value;
    const end = document.getElementById("ai-request-end").value;
    const address = document.getElementById("ai-request-address").value.trim();
    document.getElementById("modal-overlay-ai-request").classList.remove("show");
    openVisitModal(null, { spot: true });
    document.getElementById("visit-form-client").value = name || "新規スポット";
    document.getElementById("visit-form-day").value = dateStr;
    document.getElementById("visit-form-start").value = start;
    document.getElementById("visit-form-end").value = end;
    document.getElementById("visit-form-helper").value = helperId;
    document.getElementById("visit-form-remarks").value = address ? `新規相談：${address}` : "新規相談";
}

// ============================================================
// 2026-08 改善：印刷・画像の表示も 7:30〜18:30 / 氏名のみ / 重なり回避
// ============================================================
function shiftTableStyles() {
    return `* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: 'Hiragino Kaku Gothic ProN', 'Meiryo', sans-serif; background:#fff; color:#111; font-size:10px; }
.ph-header { text-align:center; padding:6px 0 4px; border-bottom:2px solid #333; margin-bottom:4px; }
.ph-header h1 { font-size:16px; font-weight:bold; }
.ph-header p { font-size:11px; color:#555; margin-top:2px; }
.ph-day-title { font-size:14px; font-weight:bold; background:#eef2ff; color:#3730a3; padding:5px 10px; border-radius:4px; margin:10px 8px 4px; }
.ph-container { padding:0 8px 8px; }
.ph-time-bar { position:relative; height:20px; flex:1; border-bottom:1px solid #ccc; margin-bottom:2px; }
.ph-time-label { position:absolute; transform:translateX(-50%); font-size:9px; color:#666; top:3px; }
.ph-row { display:flex; align-items:stretch; border-bottom:1px solid #e5e7eb; min-height:56px; }
.ph-row.ph-off { background:#f3f4f6; }
.ph-helper-cell { width:105px; min-width:105px; padding:5px 7px; border-right:2px solid #d1d5db; display:flex; align-items:flex-start; }
.ph-helper-name { font-weight:800; font-size:11px; line-height:1.25; word-break:break-word; }
.ph-timeline { flex:1; position:relative; overflow:hidden; }
.ph-grid-line { position:absolute; top:0; bottom:0; width:1px; background:#e5e7eb; z-index:0; }
.ph-block { z-index:1; position:absolute; top:3px; bottom:3px; border-radius:3px; padding:2px 4px; overflow:hidden; display:flex; flex-direction:column; justify-content:center; gap:1px; }
.ph-block.ph-shifted { box-shadow:0 0 0 1px rgba(234,88,12,.25); }
.ph-tv-time { font-size:7px; font-weight:600; color:#444; white-space:nowrap; line-height:1.1; overflow:hidden; }
.ph-tv-name { font-size:9px; font-weight:700; white-space:normal; word-break:break-all; line-height:1.2; }
.ph-spot { font-size:6px; background:#fef3c7; color:#92400e; padding:0 2px; border-radius:2px; margin-right:2px; }
.ph-daily-remarks { margin:6px 8px 0; padding:6px 8px; border:1px solid #ccc; border-radius:4px; font-size:10px; line-height:1.6; }
.ph-daily-remarks strong { color:#333; }
.ph-legend { display:flex; gap:12px; padding:6px 8px; font-size:10px; border-top:1px solid #e5e7eb; margin-top:4px; }
.ph-legend-item { display:flex; align-items:center; gap:4px; }
.ph-legend-color { width:12px; height:12px; border-radius:2px; }`;
}

function buildTimelineHeaderLabels() {
    let html = '';
    const start = Math.round(TIMELINE_START_HOUR * 60);
    const end = Math.round(TIMELINE_END_HOUR * 60);
    for (let m = start; m <= end; m += 60) {
        const left = ((m - start) / (end - start) * 100).toFixed(2);
        const hh = String(Math.floor(m / 60)).padStart(2, '0');
        const mm = String(m % 60).padStart(2, '0');
        html += `<div class="ph-time-label" style="left:${left}%">${hh}:${mm}</div>`;
    }
    return html;
}

function buildDayShiftHTML(dateStr, withDayTitle) {
    const dayNames = ["日","月","火","水","木","金","土"];
    const dObj = new Date(`${dateStr}T00:00:00`);
    const label = `${dateStr} (${dayNames[dObj.getDay()]})`;
    const timeHeaders = buildTimelineHeaderLabels();
    const displayHelpers = helpers.map((h,index) => ({h,index,off:isHelperOffToday(h,dateStr)}))
        .sort((a,b) => Number(a.off) - Number(b.off) || a.index - b.index)
        .map(x => x.h);

    let helperRows = '';
    displayHelpers.forEach(h => {
        const isOff = isHelperOffToday(h, dateStr);
        const hVisits = visits
            .filter(v => getVisitDate(v) === dateStr && (v.helperId === h.id || v.helper2Id === h.id))
            .sort((a,b) => timeToAbsoluteMinutes(a.startTime) - timeToAbsoluteMinutes(b.startTime));
        const layout = calculateTimelineBlockLayout(hVisits);
        let blocks = '';
        hVisits.forEach(v => {
            const geom = layout.get(v.id);
            if (!geom) return;
            const isDouble = !!v.helper2Id;
            const isSecond = v.helper2Id === h.id && v.helperId !== h.id;
            const bg = isDouble ? '#dbeafe' : (v.isSpot ? '#fef3c7' : '#c7f2d8');
            const bd = isDouble ? '#3b82f6' : (v.isSpot ? '#d97706' : '#16a34a');
            blocks += `<div class="ph-block ${geom.shifted ? 'ph-shifted' : ''}" style="left:${geom.left.toFixed(2)}%;width:${geom.width.toFixed(2)}%;background:${bg};border-left:3px solid ${bd};" title="${escapeHtml(v.startTime)}〜${escapeHtml(v.endTime)}">
                <div class="ph-tv-time">${escapeHtml(v.startTime)}〜${escapeHtml(v.endTime)}</div>
                <div class="ph-tv-name">${v.isSpot ? '<span class="ph-spot">SPOT</span>' : ''}${escapeHtml(v.clientName)}${isSecond ? ' <副>' : ''}</div>
            </div>`;
        });
        helperRows += `<div class="ph-row ${isOff ? 'ph-off' : ''}">
            <div class="ph-helper-cell"><div class="ph-helper-name">${escapeHtml(h.name)}</div></div>
            <div class="ph-timeline">
                ${blocks}
                ${Array(11).fill(0).map((_,i) => `<div class="ph-grid-line" style="left:${((i+1)/11*100).toFixed(4)}%"></div>`).join('')}
            </div>
        </div>`;
    });

    let store = {};
    try { store = JSON.parse(localStorage.getItem("care_daily_remarks") || "{}"); } catch(e) {}
    const remarkTxt = store[dateStr] || '';
    return `${withDayTitle ? `<div class="ph-day-title">${label}</div>` : ''}
    <div class="ph-container">
        <div style="display:flex;"><div style="width:105px;min-width:105px;"></div><div class="ph-time-bar">${timeHeaders}</div></div>
        ${helperRows}
        ${remarkTxt ? `<div class="ph-daily-remarks"><strong>▽ 備考・注意事項</strong><div>${escapeHtml(remarkTxt).replace(/\n/g,'<br>')}</div></div>` : ''}
    </div>`;
}

function printShiftTable() {
    const dayNames = ["日","月","火","水","木","金","土"];
    const dateObj = new Date(`${currentDate}T00:00:00`);
    const dateLabel = `${currentDate} (${dayNames[dateObj.getDay()]})`;
    const html = `<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><title>シフト表 ${dateLabel}</title>
    <style>${shiftTableStyles()}
    @media print { body{-webkit-print-color-adjust:exact;print-color-adjust:exact;} @page{margin:8mm;size:A4 landscape;} }
    </style></head><body>
    <div class="ph-header"><h1>訪問介護シフト表</h1><p>${dateLabel}</p></div>
    ${buildDayShiftHTML(currentDate, false)}
    <div class="ph-legend"><div class="ph-legend-item"><div class="ph-legend-color" style="background:#c7f2d8;border-left:3px solid #16a34a;"></div>通常訪問</div><div class="ph-legend-item"><div class="ph-legend-color" style="background:#dbeafe;border-left:3px solid #3b82f6;"></div>ダブル</div><div class="ph-legend-item"><div class="ph-legend-color" style="background:#fef3c7;border-left:3px solid #d97706;"></div>スポット</div></div>
    <script>window.onload=()=>window.print();<\/script></body></html>`;
    const win = window.open('', '_blank');
    win.document.write(html);
    win.document.close();
}
