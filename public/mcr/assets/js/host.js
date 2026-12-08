/**
 * ============================================================================
 * ORBIZ MCR SYSTEM - DYNAMIC HOST APPLICATION
 * Architected & Developed by : S. Hasbi Hazli Raihan (haz;labs)
 * ============================================================================
 */

let isSafeClose = false;
let isMicMonitoringActive = false;
let audioCtx, analyser, source, currentStream;

const mainBtn = document.getElementById('mainBtn'); const studioID = document.getElementById('studioID');
const micID = document.getElementById('micID'); 
const statusMsg = document.getElementById('statusMsg'); const setupHeader = document.getElementById('setup-header');
const canvas = document.getElementById('waveform'); const canvasCtx = canvas.getContext('2d');
const pipBtn = document.getElementById('pipBtn'); const widgetUI = document.getElementById('widget-ui');
const lvlDebug = document.getElementById('audioLevelDebug');

let silenceStartTime = 0, talkingStartTime = 0, isMicAlertActive = false, currentAlertCause = "", visualizerColor = "#334155"; 
let currentBrand = "IDLE_MODE"; 
let globalConfig = { silenceSecs: 10, maxHelp: 3 };
let currentHelpCount = 0;

let fidsSchedules = [];
let studioRegistry = []; // MENYIMPAN DAFTAR STUDIO DARI FIREBASE

const _hostBranch = window.MCR_BRANCH || 'Jakarta';
const _hostBranchSel = document.getElementById('mcrBranchSelect');
if (_hostBranchSel) _hostBranchSel.value = _hostBranch;
const _regStudioStorageKey = `orbiz_registered_studio_${_hostBranch}`;

function getSavedRegisteredStudio() {
    return localStorage.getItem(_regStudioStorageKey) || (_hostBranch === 'Jakarta' ? localStorage.getItem('orbiz_registered_studio') : null);
}

function populateStudioDropdown() {
    if (isMicMonitoringActive) return;
    const currentVal = studioID.value || getSavedRegisteredStudio();
    studioID.innerHTML = '';

    if (studioRegistry.length === 0) {
        studioID.innerHTML = '<option value="">Registry Studio Kosong</option>';
    } else {
        studioRegistry.forEach(std => {
            const opt = document.createElement('option');
            opt.value = std.id;        // e.g "Studio 7" (BDG) / "STUDIO 1" (JKT)
            opt.text = `${std.id} (${_hostBranch === 'Bandung' ? 'BDG' : 'JKT'})`;
            studioID.appendChild(opt);
        });
        if (currentVal && studioRegistry.some(s => s.id === currentVal)) {
            studioID.value = currentVal;
        } else {
            loadRegisteredStudio();
        }
    }
}

// MENGAMBIL DAFTAR STUDIO DINAMIS (dengan fallback read-only untuk Bandung)
db.ref('orbiz_help_system/studio_registry').on('value', snap => {
    const data = snap.val();
    if (data && Object.keys(data).length > 0) {
        studioRegistry = Object.values(data).sort((a, b) => a.id.localeCompare(b.id, undefined, {numeric: true}));
        populateStudioDropdown();
    } else {
        db.ref('orbiz_help_system').once('value', sysSnap => {
            studioRegistry = typeof window.deriveStudioRegistryFromHelpSystem === 'function'
                ? window.deriveStudioRegistryFromHelpSystem(sysSnap.val() || {}, _hostBranch)
                : [];
            populateStudioDropdown();
        });
    }
});

db.ref('fids_data').on('value', snap => {
    const data = snap.val();
    if(data) fidsSchedules = JSON.parse(data);
});

function timeToMin(t) { if(!t) return 0; let [h, m] = t.split(':').map(Number); return (h || 0) * 60 + (m || 0); }

db.ref('orbiz_help_system/global_config').on('value', snap => {
    if(snap.exists()) {
        const data = snap.val();
        globalConfig.silenceSecs = data.silenceThreshold || 10;
        globalConfig.maxHelp = data.maxHelpPerSession || 3;
    }
});

canvas.width = 400; canvas.height = 100;

function loadRegisteredStudio() {
    const val = getSavedRegisteredStudio();
    if (val && studioID.querySelector(`option[value="${val}"]`)) {
        studioID.value = val;
        studioID.style.pointerEvents = 'none';
        studioID.style.opacity = '0.5';
    }
}

function saveRegisteredStudio() {
    localStorage.setItem(_regStudioStorageKey, studioID.value);
    if (_hostBranch === 'Jakarta') localStorage.setItem('orbiz_registered_studio', studioID.value);
}

function resetRegisteredStudio() {
    localStorage.removeItem(_regStudioStorageKey);
    if (_hostBranch === 'Jakarta') localStorage.removeItem('orbiz_registered_studio');
    studioID.style.pointerEvents = 'auto'; studioID.style.opacity = '1';
    toggleSettings(); alert("Studio Lock dilepas! Silakan pilih studio baru.");
}

function toggleSettings() {
    const panel = document.getElementById('settingsPanel');
    panel.style.display = panel.style.display === 'flex' ? 'none' : 'flex';
}

function changeOpacity(val) {
    const alphaValue = val / 100;
    document.documentElement.style.setProperty('--bg-alpha', alphaValue);
}

window.addEventListener('beforeunload', function (e) { 
    if (!isSafeClose && isMicMonitoringActive) { e.preventDefault(); e.returnValue = ''; } 
});

window.addEventListener('online', () => {
    if(isMicMonitoringActive) {
        db.ref(`orbiz_help_system/${studioID.value}`).update({ networkStatus: 'ONLINE' });
        pushHostLog("[SYSTEM] KONEKSI LAN TERHUBUNG KEMBALI.");
    }
});

window.addEventListener('offline', () => {
    if(isMicMonitoringActive) {
        db.ref(`orbiz_help_system/${studioID.value}`).update({ networkStatus: 'OFFLINE' });
        pushHostLog("[SYSTEM] PERINGATAN: KONEKSI LAN TERPUTUS!");
    }
});

const threatOverlay = document.getElementById('threatOverlay');
document.addEventListener('mouseleave', (e) => {
    if (e.clientY < 35 && isMicMonitoringActive && !isSafeClose) threatOverlay.style.display = 'flex';
});
document.addEventListener('mouseenter', () => { threatOverlay.style.display = 'none'; });

async function getMicrophones() {
    try {
        const tempStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        tempStream.getTracks().forEach(track => track.stop());

        const devices = await navigator.mediaDevices.enumerateDevices();
        const audioInputs = devices.filter(device => device.kind === 'audioinput');
        
        const currentSelection = micID.value;
        micID.innerHTML = ''; 
        audioInputs.forEach((device, index) => {
            const option = document.createElement('option');
            option.value = device.deviceId;
            option.text = device.label || `Microphone ${index + 1}`; 
            micID.appendChild(option);
        });

        if (currentSelection && [...micID.options].some(opt => opt.value === currentSelection)) {
            micID.value = currentSelection;
        }
    } catch (e) {
        console.log("Error loading mics: ", e);
        micID.innerHTML = '<option value="">Default System Microphone</option>';
    }
}
getMicrophones();
navigator.mediaDevices.addEventListener('devicechange', getMicrophones);

// === FUNGSI PUSHLOG DENGAN DYNAMIC FIDS MATCHING ===
function pushHostLog(actionMsg) {
    const now = new Date();
    const ddNum = now.getDate(); const mmNum = now.getMonth() + 1; const yyStr = String(now.getFullYear()).slice(-2);
    const dmyy = `${parseInt(ddNum, 10)}${parseInt(mmNum, 10)}${yyStr}`; 
    const ddStr = String(ddNum).padStart(2, '0'); const mmStr = String(mmNum).padStart(2, '0');
    const dateStr = `${ddStr}/${mmStr}/${yyStr}`; const timeStr = now.toLocaleTimeString('en-US', { hour12: false });
    
    const studioName = studioID.value; 
    const regData = studioRegistry.find(s => s.id === studioName);
    const targetStudioFids = regData ? regData.fidsId : `STD-${studioName.replace('Studio ','')}`;
    
    const timeNow = now.getHours() * 60 + now.getMinutes();
    const todayStr = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;
    
    let session = fidsSchedules.find(s => {
        if (s.date !== todayStr || s.studio !== targetStudioFids) return false;
        let sStart = timeToMin(s.time); let sEnd = sStart + parseInt(s.duration);
        return timeNow >= sStart && timeNow < sEnd;
    });

    if(!session && !currentBrand.includes("IDLE") && currentBrand !== "-") {
        session = fidsSchedules.find(s => s.date === todayStr && s.studio === targetStudioFids && s.brand === currentBrand);
    }

    let bUpper = currentBrand.toUpperCase();
    if (session) bUpper = session.brand.toUpperCase();

    let platformCode = "UN"; 
    if (session && session.platform) {
        let fidsP = session.platform.toUpperCase();
        const hasTt = fidsP.includes('TIKTOK');
        const hasSp = fidsP.includes('SHOPEE');
        if ((hasTt && hasSp) || fidsP.includes('MULTI') || fidsP.includes('MIRROR') || fidsP === 'ST') platformCode = 'ST';
        else if (hasTt) platformCode = 'TT';
        else if (hasSp) platformCode = 'SP';
    } else {
        const hasTt = bUpper.includes('TIKTOK');
        const hasSp = bUpper.includes('SHOPEE');
        if (hasTt && hasSp) platformCode = "ST";
        else if (hasTt) platformCode = "TT";
        else if (hasSp) platformCode = "SP";
    }

    const shopIdMap = {
        "GREENFIELDS": "STGRE", "MAMYPOKO ROYALSOFT": "TTMRS", "MOMYPOKO": "TTMRS", "PSL": "SPPSL", 
        "BETADINE": "TTBET", "PHILIPS JAKARTA": "SPJKT", "FONTERRA": "TTFON", "QUAKER SHOPEE": "SPQUA", "QUAKER TIKTOK": "TTQUA",
        "PROBABY": "TTPRO", "PRO BABY": "TTPRO", "UFS TIKTOK": "TTUFS", "UFS SHOPEE": "SPUFS", 
        "I-MEAL": "STIME", "IMEAL": "STIME", "TWININGS": "STTWI",
        "DETTOL HEALTHY HOME TIKTOK": "TTDHH", "DETTOL HEALTHY HOME SHOPEE": "SPDHH", 
        "VEET SHOPEE": "SPVEE","VEET TIKTOK": "TTVEE", "DETTOL SHOPEE": "SPDET", "DETTOL TIKTOK": "TTDET", "DUREX SHOPEE": "SPDUR"
    };
    
    let shopId = "UNKNOWN";
    for (let key in shopIdMap) { if (bUpper.includes(key)) { shopId = shopIdMap[key]; break; } }
    if (shopId === "UNKNOWN" && bUpper !== "-" && !bUpper.includes("IDLE")) {
        let cleanBrand = bUpper.replace(/TIKTOK|SHOPEE/gi, '').trim();
        shopId = platformCode + cleanBrand.replace(/[^A-Z0-9]/gi, '').substring(0, 3);
    }
    
    let hhmm = "0000";
    if (session) {
        const [startH, startM] = session.time.split(':').map(Number);
        const endH = (startH + Math.floor((startM + parseInt(session.duration)) / 60)) % 24;
        hhmm = `${String(startH).padStart(2, '0')}${String(endH).padStart(2, '0')}`;
        currentBrand = session.brand; 
    } else {
         const nowH = now.getHours(); hhmm = `${String(nowH).padStart(2, '0')}${String((nowH+2)%24).padStart(2, '0')}`;
    }
    
    let liveId = currentBrand.includes("IDLE") ? "-" : `${dmyy}_${hhmm}_${shopId}`;
    
    db.ref(`orbiz_help_system/${studioName}/host`).once('value', snap => {
        let hostName = snap.val() || "-";
        if (session && (hostName === "-" || hostName === "")) hostName = session.host;
        
        let advancedMsg = "";
        if (liveId !== "-") { advancedMsg = `[${liveId}] ${currentBrand} ${studioName} ${actionMsg}`; } 
        else { advancedMsg = `${studioName} ${actionMsg}`; }

        db.ref('orbiz_help_logs').push({
            date: dateStr, time: timeStr, msg: advancedMsg, host: hostName, brand: currentBrand, liveId: liveId, timestamp: Date.now()
        });
    });
}

// === SILENT ZERO-INCIDENT SESSION RECORDER (FOR SHEET SYNC ONLY) ===
// Writes 1 idempotent record per active live session into isolated `orbiz_mcr_sessions/{date}/{key}`.
// Never writes to `orbiz_help_logs` and fails silently so live hosts/operators are never disrupted.
let mcrSessionRecordDisabled = false;
let recordedMcrSessionDate = "";
const recordedMcrSessionSigs = new Set();

function sanitizeMcrSessionPart(raw, maxLen = 40) {
    return String(raw || '')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, maxLen) || 'NA';
}

function formatMcrScheduleRange(startTime, durationMin) {
    const m = String(startTime || '').trim().match(/^(\d{1,2})[:.](\d{2})/);
    if (!m) return '';
    const sh = Math.min(23, Math.max(0, parseInt(m[1], 10)));
    const sm = Math.min(59, Math.max(0, parseInt(m[2], 10)));
    const dur = Number.isFinite(Number(durationMin)) && Number(durationMin) > 0 ? Math.round(Number(durationMin)) : 60;
    const endTotal = Math.min(24 * 60, sh * 60 + sm + dur);
    const eh = Math.floor(endTotal / 60);
    const em = endTotal % 60;
    return `${String(sh).padStart(2, '0')}:${String(sm).padStart(2, '0')} - ${String(eh).padStart(2, '0')}:${String(em).padStart(2, '0')}`;
}

function buildMcrSessionKey(studioFidsId, scheduleRange, brand) {
    const stdPart = sanitizeMcrSessionPart(studioFidsId, 16);
    const timePart = sanitizeMcrSessionPart(String(scheduleRange || '').replace(/[:\s]/g, ''), 16);
    const brandPart = sanitizeMcrSessionPart(brand, 44);
    return `${stdPart}__${timePart}__${brandPart}`;
}

function recordActiveMcrSession(studioName) {
    try {
        if (mcrSessionRecordDisabled || !isMicMonitoringActive || !studioName) return;
        const now = new Date();
        const ddNum = now.getDate(); const mmNum = now.getMonth() + 1; const yyStr = String(now.getFullYear()).slice(-2);
        const dmyy = `${parseInt(ddNum, 10)}${parseInt(mmNum, 10)}${yyStr}`;
        const todayStr = `${now.getFullYear()}-${String(mmNum).padStart(2, '0')}-${String(ddNum).padStart(2, '0')}`;
        if (recordedMcrSessionDate !== todayStr) {
            recordedMcrSessionDate = todayStr;
            recordedMcrSessionSigs.clear();
        }

        const regData = studioRegistry.find(s => s.id === studioName);
        const targetStudioFids = regData ? regData.fidsId : `STD-${String(studioName).replace(/studio\s*/i, '').trim()}`;
        const timeNow = now.getHours() * 60 + now.getMinutes();

        let session = fidsSchedules.find(s => {
            if (s.date !== todayStr || s.studio !== targetStudioFids) return false;
            const sStart = timeToMin(s.time);
            const sEnd = sStart + (parseInt(s.duration, 10) || 60);
            return timeNow >= sStart && timeNow < sEnd;
        });
        if (!session && currentBrand && !currentBrand.includes("IDLE") && currentBrand !== "-" && currentBrand !== "SYNCING...") {
            session = fidsSchedules.find(s => s.date === todayStr && s.studio === targetStudioFids && String(s.brand || '').trim().toUpperCase() === currentBrand);
        }

        const effectiveBrand = String((session && session.brand) || currentBrand || '').trim();
        const bUpper = effectiveBrand.toUpperCase();
        if (!effectiveBrand || effectiveBrand === "-" || bUpper.includes("IDLE") || bUpper.includes("SYNCING") || bUpper === "NO SCHEDULE") {
            return;
        }

        let platformCode = "UN";
        let platformLabel = "-";
        if (session && session.platform) {
            platformLabel = String(session.platform).trim();
            const fidsP = platformLabel.toUpperCase();
            const hasTt = fidsP.includes('TIKTOK');
            const hasSp = fidsP.includes('SHOPEE');
            if ((hasTt && hasSp) || fidsP.includes('MULTI') || fidsP.includes('MIRROR') || fidsP === 'ST') platformCode = 'ST';
            else if (hasTt) platformCode = 'TT';
            else if (hasSp) platformCode = 'SP';
        } else {
            const hasTt = bUpper.includes('TIKTOK');
            const hasSp = bUpper.includes('SHOPEE');
            if (hasTt && hasSp) { platformCode = "ST"; platformLabel = "Shopee, Tiktok"; }
            else if (hasTt) { platformCode = "TT"; platformLabel = "Tiktok"; }
            else if (hasSp) { platformCode = "SP"; platformLabel = "Shopee"; }
        }

        const scheduleRange = session ? formatMcrScheduleRange(session.time, session.duration) : '';
        let hhmm = "0000";
        if (session && session.time) {
            const [startH, startM] = session.time.split(':').map(Number);
            const endH = (startH + Math.floor((startM + (parseInt(session.duration, 10) || 60)) / 60)) % 24;
            hhmm = `${String(startH).padStart(2, '0')}${String(endH).padStart(2, '0')}`;
        } else {
            const nowH = now.getHours();
            hhmm = `${String(nowH).padStart(2, '0')}${String((nowH + 2) % 24).padStart(2, '0')}`;
        }
        const cleanBrandCode = bUpper.replace(/TIKTOK|SHOPEE/gi, '').replace(/[^A-Z0-9]/gi, '').substring(0, 3) || 'LIV';
        const liveId = `${dmyy}_${hhmm}_${platformCode}${cleanBrandCode}`;
        const sessionKey = buildMcrSessionKey(targetStudioFids, scheduleRange || hhmm, effectiveBrand);

        db.ref(`orbiz_help_system/${studioName}/host`).once('value').then(snap => {
            try {
                let hostName = String((snap && snap.val()) || "").trim();
                if ((!hostName || hostName === "-") && session && session.host) {
                    hostName = String(session.host).trim();
                }
                if (!hostName || hostName === "-") return;

                const dedupeSig = `${todayStr}|${sessionKey}|${hostName.toUpperCase()}|${platformLabel.toUpperCase()}`;
                if (recordedMcrSessionSigs.has(dedupeSig)) return;
                recordedMcrSessionSigs.add(dedupeSig);

                const payload = {
                    date: todayStr,
                    scheduleTime: scheduleRange || '',
                    studio: studioName,
                    studioFidsId: targetStudioFids,
                    brand: effectiveBrand,
                    platform: platformLabel,
                    host: hostName,
                    liveId: liveId,
                    branch: _hostBranch,
                    location: _hostBranch,
                    group: (session && session.group) || (regData && regData.group) || (_hostBranch === 'Bandung' ? 'ORCA' : 'ORBIZ'),
                    status: 'MONITORED_OK',
                    source: 'mcr_session',
                    recordedBy: 'host',
                    timestamp: Date.now(),
                    updatedAt: Date.now()
                };

                db.ref(`orbiz_mcr_sessions/${todayStr}/${sessionKey}`).update(payload).catch(err => {
                    const msg = String(err && err.message ? err.message : err || '');
                    if (/PERMISSION_DENIED/i.test(msg)) {
                        mcrSessionRecordDisabled = true;
                    } else {
                        recordedMcrSessionSigs.delete(dedupeSig);
                    }
                });
            } catch (_) {}
        }).catch(() => {});
    } catch (_) {}
}

function updateUIState(state, btnText, msgText) {
    mainBtn.className = `help-button state-${state}`; mainBtn.innerHTML = btnText; statusMsg.innerText = msgText;
    if(state === 'active') { statusMsg.style.color = "var(--color-cyan)"; statusMsg.style.textShadow = "0 0 5px var(--color-cyan)"; visualizerColor = "#22d3ee"; canvas.style.borderColor = "var(--color-cyan)"; } 
    else if(state === 'alert') { statusMsg.style.color = "var(--color-red)"; statusMsg.style.textShadow = "0 0 5px var(--color-red)"; visualizerColor = "#ef4444"; canvas.style.borderColor = "var(--color-red)"; } 
    else if(state === 'otw') { statusMsg.style.color = "var(--color-orange)"; statusMsg.style.textShadow = "0 0 5px var(--color-orange)"; visualizerColor = "#f97316"; canvas.style.borderColor = "var(--color-orange)"; } 
    else if(state === 'done') { statusMsg.style.color = "var(--color-green)"; statusMsg.style.textShadow = "0 0 5px var(--color-green)"; visualizerColor = "#4ade80"; canvas.style.borderColor = "var(--color-green)"; }
    else if(state === 'initial') { statusMsg.style.color = "#9ca3af"; statusMsg.style.textShadow = "none"; visualizerColor = "#334155"; canvas.style.borderColor = "var(--color-slate)"; }
}

function setupFirebaseListener(studioName) {
    db.ref('orbiz_help_system/' + studioName).on('value', (snapshot) => {
        const data = snapshot.val(); if (!data) return;
        currentBrand = data.brand ? data.brand.trim().toUpperCase() : "IDLE_MODE";
        currentHelpCount = data.helpCount || 0;

        if (data.status === 'acknowledged') updateUIState('otw', 'STANDBY', 'ASSISTANCE EN ROUTE.\nPLEASE STANDBY.');
        if (data.status === 'resolved') {
            updateUIState('done', 'RESOLVED', 'ISSUE RESOLVED.'); 
            setTimeout(() => { 
                isMicAlertActive = false; currentAlertCause = ""; 
                const isActive = currentBrand !== "" && currentBrand !== "-" && !currentBrand.includes("IDLE") && currentBrand !== "SYNCING...";
                if (isActive) { updateUIState('active', 'HELP', 'SYSTEM ACTIVE\nAUDIO: MONITORING'); } 
                else { updateUIState('initial', 'PAUSED', 'SYSTEM CONNECTED\nNO ACTIVE SCHEDULE (IDLE)'); }
                db.ref('orbiz_help_system/' + studioName).update({ status: 'idle' }); 
            }, 4000);
        }
    });
}

// === ELECTRON IPC: GHOST WINDOW LISTENER ===
function listenForCustomMessages(studioName) {
    const msgRef = db.ref(`orbiz_help_system/${studioName}/operatorMsg`);
    msgRef.on('value', (snapshot) => {
        const msgData = snapshot.val();
        if (msgData && msgData.text && msgData.status === 'unread') {
            if ((Date.now() - msgData.timestamp) < 60000) {
                if (typeof require !== 'undefined') {
                    if (!window.lastGhostMsg || window.lastGhostMsg !== msgData.text) {
                        require('electron').ipcRenderer.send('trigger-screen-alert', msgData.text);
                        window.lastGhostMsg = msgData.text; 
                    }
                }
            }
        } else {
            window.lastGhostMsg = null;
        }
    });
}

if (typeof require !== 'undefined') {
    require('electron').ipcRenderer.on('forward-ack', () => {
        const std = document.getElementById('studioID').value;
        db.ref(`orbiz_help_system/${std}/operatorMsg`).update({ status: 'read' });
    });
}

// === PENGINGAT CHECKOUT 5 MENIT (DENGAN DYNAMIC FIDS) ===
let lastCheckoutAlertLiveId = "";
function checkCheckoutReminder() {
    if (!isMicMonitoringActive) return;
    const targetStudio = document.getElementById('studioID').value;
    const regData = studioRegistry.find(s => s.id === targetStudio);
    const cleanTargetStudio = regData ? regData.fidsId : `STD-${targetStudio.replace('Studio ','')}`;
    
    const timeNow = new Date().getHours() * 60 + new Date().getMinutes();
    const todayStr = `${new Date().getFullYear()}-${String(new Date().getMonth()+1).padStart(2,'0')}-${String(new Date().getDate()).padStart(2,'0')}`;
    
    const activeSession = fidsSchedules.find(s => {
        if (s.date !== todayStr || s.studio !== cleanTargetStudio) return false;
        let sStart = timeToMin(s.time);
        let sEnd = sStart + parseInt(s.duration);
        return timeNow >= sStart && timeNow < sEnd;
    });

    if (activeSession && !currentBrand.includes("IDLE")) {
        let sStart = timeToMin(activeSession.time);
        let sEnd = sStart + parseInt(activeSession.duration);
        let remaining = sEnd - timeNow;
        let sessionUniqueId = `${activeSession.date}_${activeSession.time}_${activeSession.studio}`;

        if (remaining <= 5 && remaining > 0) {
            if (lastCheckoutAlertLiveId !== sessionUniqueId) {
                if (typeof require !== 'undefined') {
                    const alertMsg = `<div style="color: #ef4444; font-weight: 900; font-size: 1.5em; text-shadow: 0 0 30px #ef4444; animation: flash-red 0.5s infinite alternate;">⏱️ JANGAN LUPA HOST CHECKOUT FORM! ⏱️</div><style>@keyframes flash-red { 0% { opacity: 1; transform: scale(1); } 100% { opacity: 0.4; transform: scale(1.05); } }</style>`;
                    require('electron').ipcRenderer.send('trigger-screen-alert', alertMsg);
                }
                lastCheckoutAlertLiveId = sessionUniqueId;
            }
        }
    }
}
setInterval(checkCheckoutReminder, 10000);

micID.addEventListener('change', async () => {
    if (!isMicMonitoringActive) return; 
    try {
        const selectedDeviceId = micID.value;
        const audioConstraints = selectedDeviceId ? { deviceId: { exact: selectedDeviceId } } : true;
        const newStream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
        
        if (currentStream) currentStream.getTracks().forEach(track => track.stop());
        currentStream = newStream;
        
        if (source) source.disconnect();
        source = audioCtx.createMediaStreamSource(currentStream);
        source.connect(analyser);
        
        pushHostLog("[SYSTEM] Microphone input diubah secara dinamis.");
        const originalText = statusMsg.innerText; statusMsg.innerText = "MIC INPUT DIUBAH...";
        setTimeout(() => { if (statusMsg.innerText === "MIC INPUT DIUBAH...") statusMsg.innerText = originalText; }, 2000);
    } catch (e) { alert("Gagal memindahkan input Mic!"); }
});

mainBtn.addEventListener('click', async () => {
    if(!studioID.value) return alert("Pilih Studio terlebih dahulu!");
    if (mainBtn.classList.contains('state-otw') || mainBtn.classList.contains('state-done')) return;
    
    if (!isMicMonitoringActive) {
        const targetStudio = studioID.value;
        try {
            const snap = await db.ref(`orbiz_help_system/${targetStudio}/online`).once('value');
            if (snap.exists() && snap.val() === true) {
                alert(`🚨 KONEKSI DITOLAK!\n\n${targetStudio} saat ini SEDANG AKTIF di perangkat lain.`);
                return;
            }
        } catch (e) { console.error(e); }

        try {
            const selectedDeviceId = micID.value;
            const audioConstraints = selectedDeviceId ? { deviceId: { exact: selectedDeviceId } } : true;
            
            currentStream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
            audioCtx = new (window.AudioContext || window.webkitAudioContext)();
            analyser = audioCtx.createAnalyser(); 
            source = audioCtx.createMediaStreamSource(currentStream); 
            source.connect(analyser);
            
            analyser.fftSize = 2048; 
            const bufferLength = analyser.frequencyBinCount;
            const dataArrayFreq = new Uint8Array(bufferLength); 
            const dataArrayTime = new Uint8Array(bufferLength); 

            updateUIState('active', 'HELP', 'SYSTEM ACTIVE\nAUDIO: MONITORING');
            setupHeader.style.display = 'none'; isMicMonitoringActive = true; 
            canvas.style.display = 'block'; pipBtn.style.display = 'flex';

            setupFirebaseListener(targetStudio);
            listenForCustomMessages(targetStudio); 
            saveRegisteredStudio(); 

            db.ref('orbiz_help_system/' + targetStudio).update({ status: 'idle', type: '', msg: '', networkStatus: 'ONLINE', updatedAt: Date.now() });

            const connectedRef = db.ref(".info/connected");
            connectedRef.on("value", (snap) => {
                if (snap.val() === true && isMicMonitoringActive) {
                    const presenceRef = db.ref(`orbiz_help_system/${targetStudio}/online`);
                    presenceRef.onDisconnect().set(false);
                    presenceRef.set(true); 
                }
            });

            drawWaveform(analyser, dataArrayTime, bufferLength);
            setInterval(() => autoMonitor(analyser, dataArrayFreq), 100);

            setTimeout(() => recordActiveMcrSession(targetStudio), 3000);
            setInterval(() => {
                if (isMicMonitoringActive) {
                    db.ref(`orbiz_help_system/${targetStudio}`).update({ lastBeat: Date.now() });
                    recordActiveMcrSession(targetStudio);
                }
            }, 30000);

        } catch (e) { alert("Sistem gagal mengakses Mikrofon!"); }
    } else {
        if (currentHelpCount >= globalConfig.maxHelp) {
            alert(`MAXIMUM HELP REQUEST REACHED!\nBatas (${globalConfig.maxHelp}x) penekanan tercapai.`);
            return;
        }

        currentAlertCause = "MANUAL";
        db.ref('orbiz_help_system/' + studioID.value).update({ status: 'alert', type: 'MANUAL', msg: 'MANUAL ASSISTANCE REQUIRED', updatedAt: Date.now() });
        pushHostLog("[MANUAL HELP] Triggered."); 
        
        const originalText = mainBtn.innerText; updateUIState('alert', 'CALLING', 'TRANSMITTING DISTRESS SIGNAL...');
        setTimeout(() => { if(mainBtn.innerText === "CALLING") updateUIState('alert', 'HELP', 'AWAITING OPERATOR\nACKNOWLEDGEMENT...'); }, 2000);
    }
});

// WIDGET PIP MODE
pipBtn.addEventListener('click', async () => {
    if (typeof require !== 'undefined') {
        const { ipcRenderer } = require('electron');
        ipcRenderer.send('toggle-pip'); 
        if (pipBtn.innerText.includes("↗")) {
            pipBtn.innerText = "↙"; pipBtn.title = "Return to Main Window"; document.getElementById('hardwareContainer').style.display = 'none'; 
        } else {
            pipBtn.innerText = "↗"; pipBtn.title = "Detach to Widget Mode"; document.getElementById('hardwareContainer').style.display = 'flex'; 
        }
    } else {
        try {
            const pipWindow = await documentPictureInPicture.requestWindow({ width: 220, height: 350 });
            [...document.styleSheets].forEach((styleSheet) => {
                try { const cssRules = [...styleSheet.cssRules].map((rule) => rule.cssText).join(''); const style = document.createElement('style'); style.textContent = cssRules; pipWindow.document.head.appendChild(style); } 
                catch (e) { const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = styleSheet.href; pipWindow.document.head.appendChild(link); }
            });
            pipWindow.document.body.style.backgroundColor = "#111111"; pipWindow.document.body.style.margin = "0";
            
            const pipScanlines = document.createElement('div'); pipScanlines.className = 'scanlines'; pipWindow.document.body.appendChild(pipScanlines); 
            pipWindow.document.body.appendChild(widgetUI);

            pipBtn.style.display = 'none'; document.getElementById('hardwareContainer').style.display = 'none'; 
            
            const pipActiveMsg = document.createElement('div'); pipActiveMsg.id = 'pipPlaceholderMsg';
            pipActiveMsg.style.cssText = 'text-align:center; padding: 40px; z-index: 20; position: relative; width: 100%;';
            pipActiveMsg.innerHTML = `<h2 style="color:var(--color-cyan); font-size:42px; font-family:'VT323', monospace; text-shadow:0 0 10px var(--color-cyan); letter-spacing: 2px;">WIDGET ACTIVE</h2><p style="color:#9ca3af; font-size:24px; font-family:'VT323', monospace;">Monitoring interface has been detached.<br><b style="color:var(--theme-accent);">⚠️ DO NOT CLOSE THIS BROWSER TAB!</b></p>`;
            document.body.appendChild(pipActiveMsg);

            const pipThreat = document.createElement('div');
            pipThreat.style.cssText = 'position:fixed; inset:0; background:rgba(185,28,28,0.95); z-index:100000; display:none; flex-direction:column; justify-content:center; align-items:center; text-align:center; padding:10px; box-shadow:inset 0 0 50px rgba(0,0,0,0.8);';
            pipThreat.innerHTML = `<h1 style="color:#fff; font-family:'VT323', monospace; font-size:36px; margin:0; animation:shake 0.5s infinite;">⚠️ WARNING ⚠️</h1><p style="color:#000; font-family:'Inter', sans-serif; font-size:12px; font-weight:900; background:#fff; padding:5px; border-radius:3px; margin-top:10px; text-transform:uppercase;">STREAM WILL DISCONNECT!</p>`;
            pipWindow.document.body.appendChild(pipThreat);

            pipWindow.document.addEventListener('mouseleave', (e) => { if (e.clientY < 10 && isMicMonitoringActive && !isSafeClose) pipThreat.style.display = 'flex'; });
            pipWindow.document.addEventListener('mouseenter', () => { pipThreat.style.display = 'none'; });
            
            pipWindow.addEventListener('pagehide', () => { 
                document.body.appendChild(widgetUI);
                const placeholder = document.getElementById('pipPlaceholderMsg'); if (placeholder) placeholder.remove();
                pipBtn.style.display = 'flex'; document.getElementById('hardwareContainer').style.display = 'flex';
            });
        } catch (error) { alert("Browser Anda belum mendukung Web PIP API."); }
    }
});

function autoMonitor(analyser, dataArrayFreq) {
    analyser.getByteFrequencyData(dataArrayFreq); let sum = 0;
    for(let i=0; i<dataArrayFreq.length; i++) sum += dataArrayFreq[i]; let avg = sum / dataArrayFreq.length;
    if(lvlDebug) lvlDebug.innerText = 'MIC LVL: ' + Math.round(avg);

    const isActive = currentBrand !== "" && currentBrand !== "-" && !currentBrand.includes("IDLE") && currentBrand !== "SYNCING...";

    if (!isActive) {
        if (silenceStartTime !== 0) silenceStartTime = 0;
        talkingStartTime = 0; 
        if (!isMicAlertActive && currentAlertCause === "") {
            if (mainBtn.innerText !== "PAUSED" && mainBtn.innerText !== "RESOLVED") { updateUIState('initial', 'PAUSED', 'SYSTEM CONNECTED\nNO ACTIVE SCHEDULE (IDLE)'); }
        }
    } else {
        if (!isMicAlertActive && currentAlertCause === "" && mainBtn.innerText === "PAUSED") { updateUIState('active', 'HELP', 'SYSTEM ACTIVE\nAUDIO: MONITORING'); }

        if (avg < 5) { 
            talkingStartTime = 0; 
            if (silenceStartTime === 0) silenceStartTime = Date.now(); 
            
            if (Date.now() - silenceStartTime >= (globalConfig.silenceSecs * 1000) && !isMicAlertActive && currentAlertCause !== "MANUAL") {
                db.ref('orbiz_help_system/' + studioID.value).update({ status: 'alert', type: 'MIC ALERT', msg: `CRITICAL: MIC SILENCE DETECTED (>${globalConfig.silenceSecs}s)`, updatedAt: Date.now() });
                isMicAlertActive = true; currentAlertCause = "MIC"; updateUIState('alert', 'HELP', 'CRITICAL:\nAUDIO INPUT LOST');
                
                if (typeof require !== 'undefined') {
                    const alertMsg = `<div style="color: #ef4444; font-weight: 900; font-size: 1.5em; text-shadow: 0 0 30px #ef4444; animation: flash-red 0.5s infinite alternate;">⚠️ MIC SILENCE - WAKE UP / CEK KABEL! ⚠️</div><style>@keyframes flash-red { 0% { opacity: 1; transform: scale(1); } 100% { opacity: 0.4; transform: scale(1.05); } }</style>`;
                    require('electron').ipcRenderer.send('trigger-screen-alert', alertMsg);
                }
            }
        } else {
            if (silenceStartTime !== 0) {
                if (talkingStartTime === 0) talkingStartTime = Date.now();
                if (Date.now() - talkingStartTime >= 2500) {
                    const totalSilenceSec = Math.floor((talkingStartTime - silenceStartTime) / 1000);
                    if (isMicAlertActive) {
                        db.ref('orbiz_help_system/' + studioID.value).update({ status: 'mic_resolved', updatedAt: Date.now() });
                        isMicAlertActive = false;
                        if (currentAlertCause === "MIC") {
                            currentAlertCause = ""; updateUIState('active', 'HELP', 'SYSTEM ACTIVE\nAUDIO: MONITORING (AUTO-RESTORED)');
                            pushHostLog(`[MIC SILENCE] Restored. Total Silence: ${totalSilenceSec} Secs.`);
                        }
                    } else if (totalSilenceSec > globalConfig.silenceSecs) {
                        pushHostLog(`[MIC SILENCE] Audio finally restored. Total Silence: ${totalSilenceSec} Secs.`);
                    }
                    silenceStartTime = 0; talkingStartTime = 0;
                }
            }
        }
    }
}

function drawWaveform(analyser, dataArrayTime, bufferLength) {
    requestAnimationFrame(() => drawWaveform(analyser, dataArrayTime, bufferLength));
    analyser.getByteTimeDomainData(dataArrayTime); canvasCtx.clearRect(0, 0, canvas.width, canvas.height); 
    canvasCtx.lineWidth = 6; canvasCtx.strokeStyle = visualizerColor; canvasCtx.beginPath();
    canvasCtx.shadowBlur = 10; canvasCtx.shadowColor = visualizerColor;
    const sliceWidth = canvas.width * 1.0 / bufferLength; let x = 0;
    for (let i = 0; i < bufferLength; i++) {
        const v = dataArrayTime[i] / 128.0; const y = v * canvas.height / 2;
        if (i === 0) { canvasCtx.moveTo(x, y); } else { canvasCtx.lineTo(x, y); } x += sliceWidth;
    }
    canvasCtx.lineTo(canvas.width, canvas.height / 2); canvasCtx.stroke();
}

// SENSOR JARINGAN HOST (BANDWIDTH MBPS)
setInterval(() => {
    if (isMicMonitoringActive && navigator.connection) {
        const targetStudio = document.getElementById('studioID').value;
        const mbpsValue = navigator.connection.downlink || 0; 
        if (mbpsValue > 0) {
            db.ref(`orbiz_help_system/${targetStudio}`).update({ ping: mbpsValue });
        }
    }
}, 5000);