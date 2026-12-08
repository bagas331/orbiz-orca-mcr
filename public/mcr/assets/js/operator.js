/**
 * ============================================================================
 * ORBIZ MCR SYSTEM - DYNAMIC REGISTRY (JAKARTA EDITION)
 * Architected & Developed by : S. Hasbi Hazli Raihan (haz;labs)
 * ============================================================================
 */

const MASTER_PIN = "123456"; 
let isViewMode = false;
let currentChatStudioId = null;
let chatListenerRef = null;

let allLogs = []; 
let filteredLogsData = [];
let fidsSchedules = []; 
let activeFidsSessions = {}; 
let studioIntervals = {}; 
let manualIntervals = {}; 
let notifiedStudios = new Set(); 
let lastStudiosData = null; 

let studioRegistry = []; 

const audioElMic = document.getElementById('alertSoundMic'); const audioSrcMic = document.getElementById('audioSourceMic');
const audioElManual = document.getElementById('alertSoundManual'); const audioSrcManual = document.getElementById('audioSourceManual');

async function preBoot() {
    loadSettings();
    const curBranch = window.MCR_BRANCH || 'Jakarta';
    const bSel = document.getElementById('mcrBranchSelect');
    const oSel = document.getElementById('overlayBranchSelect');
    const bBadge = document.getElementById('branchBadge');
    if (bSel) bSel.value = curBranch;
    if (oSel) oSel.value = curBranch;
    if (bBadge) bBadge.innerText = curBranch.toUpperCase();
    const bootText = document.getElementById('boot-text');
    const lines = [`> INITIALIZING SECURE CONNECTION [${curBranch.toUpperCase()}]...`, "> LOADING DYNAMIC REGISTRY MODULES...", "> AWAITING AUTHORIZATION..."];
    for (const line of lines) { 
        const d = document.createElement('div'); d.innerHTML = line; bootText.appendChild(d); 
        await new Promise(r => setTimeout(r, 150)); 
    }
    document.getElementById('auth-panel').style.display = 'flex';
}
preBoot();

function loginFull() {
    if(document.getElementById('pinInput').value === MASTER_PIN) { isViewMode = false; initSystem(); } 
    else {
        const err = document.getElementById('pinError'); err.style.opacity = 1;
        document.getElementById('pinInput').value = ""; setTimeout(() => err.style.opacity = 0, 2000);
    }
}

function loginGuest() { isViewMode = true; initSystem(); }

function initSystem() {
    document.getElementById('startOverlay').style.display = 'none'; 
    audioElMic.play().then(() => audioElMic.pause()); audioElManual.play().then(() => audioElManual.pause());
    
    if (isViewMode) {
        document.getElementById('btnStudioManager').style.display = 'none';
        document.getElementById('btnSettings').style.display = 'none';
        document.getElementById('btnClearLogs').style.display = 'none';
        document.getElementById('modeIndicator').style.display = 'inline-block';
    }

    db.ref('orbiz_help_system/studio_registry').on('value', snap => {
        const data = snap.val();
        if (data && Object.keys(data).length > 0) {
            studioRegistry = Object.values(data).sort((a, b) => a.id.localeCompare(b.id, undefined, {numeric: true}));
            updateFilterGroups(); renderCards(); syncScheduleWithUI();
        } else {
            // Read-only fallback for branches without studio_registry (e.g. Bandung: Studio 1..Studio 30)
            db.ref('orbiz_help_system').once('value', sysSnap => {
                const derived = typeof window.deriveStudioRegistryFromHelpSystem === 'function'
                    ? window.deriveStudioRegistryFromHelpSystem(sysSnap.val() || {}, window.MCR_BRANCH)
                    : [];
                studioRegistry = derived;
                updateFilterGroups(); renderCards(); syncScheduleWithUI();
            });
        }
    });

    listenToFIDS(); listenToStudios(); listenToLogs();
}

// === STUDIO MANAGER ===
function openStudioManager() {
    if (isViewMode) return;
    document.getElementById('studioManagerModal').style.display = 'flex';
    renderStudioList();
}

function renderStudioList() {
    const container = document.getElementById('studioListContainer');
    container.innerHTML = '';
    if(studioRegistry.length === 0) { container.innerHTML = '<div style="color:#555; text-align:center; padding: 20px;">Belum ada studio terdaftar.</div>'; return; }

    studioRegistry.forEach(std => {
        container.innerHTML += `<div class="studio-row"><div class="studio-row-info"><span class="s-name">${std.id} (${std.name})</span><span class="s-id">FIDS: ${std.fidsId} | Group: ${std.group}</span></div><button onclick="deleteStudio('${std.id}')" class="btn-delete-studio">HAPUS</button></div>`;
    });
}

function addNewStudio() {
    const id = document.getElementById('newStdId').value.trim(); 
    const fidsId = document.getElementById('newStdFids').value.trim(); 
    const name = document.getElementById('newStdName').value.trim(); 
    const group = document.getElementById('newStdGroup').value;

    if(!id || !fidsId || !name) return alert("Semua kolom harus diisi!");
    db.ref(`orbiz_help_system/studio_registry/${id}`).set({ id: id, fidsId: fidsId, name: name, group: group }).then(() => {
        document.getElementById('newStdId').value = ""; document.getElementById('newStdFids').value = ""; document.getElementById('newStdName').value = "";
        pushLog(`[SYSTEM] Menambahkan studio baru: ${id}`, "-");
    });
}

function deleteStudio(id) {
    if(confirm(`Yakin ingin menghapus ${id} dari Registry?`)) { db.ref(`orbiz_help_system/studio_registry/${id}`).remove(); pushLog(`[SYSTEM] Menghapus studio: ${id}`, "-"); }
}

function updateFilterGroups() {
    const groupSet = new Set(); studioRegistry.forEach(s => groupSet.add(s.group));
    const filterEl = document.getElementById('filterGroup');
    filterEl.innerHTML = '<option value="all">ALL_MANAGEMENT</option>';
    groupSet.forEach(g => { filterEl.innerHTML += `<option value="${g}">${g}_ONLY</option>`; });
}

// === CHAT SYSTEM ===
function openChatModal(id) {
    if (isViewMode) return; 
    currentChatStudioId = id; document.getElementById('chatStudioTitle').innerText = id.toUpperCase();
    document.getElementById('chatInput').value = ""; document.getElementById('chatModal').style.display = 'flex';
    
    const historyBox = document.getElementById('chatHistory');
    historyBox.innerHTML = "<div style='color:#555; text-align:center;'>Menyambungkan ke satelit...</div>";

    if(chatListenerRef) chatListenerRef.off();
    chatListenerRef = db.ref(`orbiz_help_system/${id}`);
    
    chatListenerRef.on('value', snap => {
        const data = snap.val() || {}; const history = data.chatHistory || {}; const activeMsg = data.operatorMsg || {};
        historyBox.innerHTML = ''; let hasMessages = false;
        
        Object.values(history).forEach(h => {
            hasMessages = true; const date = new Date(h.timestamp); const timeStr = date.toLocaleTimeString('en-US', {hour12:false, hour:'2-digit', minute:'2-digit'});
            let statusHtml = '<span style="color:var(--color-green)">DIBACA ✓</span>';
            if (activeMsg.timestamp === h.timestamp) { statusHtml = activeMsg.status === 'read' ? '<span style="color:var(--color-green)">DIBACA ✓</span>' : '<span style="color:var(--color-orange)">TERKIRIM...</span>'; }
            historyBox.innerHTML += `<div style="align-self: flex-end; max-width: 85%;"><div class="chat-msg-box">${h.text}</div><div class="chat-msg-status">${timeStr} | ${statusHtml}</div></div>`;
        });
        if(!hasMessages) historyBox.innerHTML = "<div style='color:#555; text-align:center; margin-top:20px;'>Belum ada riwayat transmisi hari ini.</div>";
        historyBox.scrollTop = historyBox.scrollHeight;
    });
}
function closeChatModal() { document.getElementById('chatModal').style.display = 'none'; if(chatListenerRef) chatListenerRef.off(); currentChatStudioId = null; }
function sendChatMessage() {
    if(!currentChatStudioId) return; const msg = document.getElementById('chatInput').value.trim(); if(!msg) return;
    const btn = document.getElementById('btnSendChat'); btn.innerText = "SENDING..."; btn.style.background = "var(--color-orange)";
    const timeNow = Date.now();
    db.ref(`orbiz_help_system/${currentChatStudioId}/operatorMsg`).set({ text: msg, timestamp: timeNow, status: 'unread' }).then(() => {
        db.ref(`orbiz_help_system/${currentChatStudioId}/chatHistory`).push({ text: msg, timestamp: timeNow, sender: 'OPERATOR' });
        document.getElementById('chatInput').value = ""; btn.innerText = "TRANSMIT >>"; btn.style.background = "var(--color-cyan)";
        pushLog(`[DIRECT MESSAGE] Mengirim pesan ke ${currentChatStudioId}: "${msg}"`, "-");
    });
}

// === CARD RENDER & LOGIC ===
function renderCards() {
    const container = document.getElementById('gridContainer'); const studioFilter = document.getElementById('filterStudio');
    container.innerHTML = ''; studioFilter.innerHTML = '<option value="all">ALL_STUDIOS</option>';
    const forceIdleContainer = document.getElementById('forceIdleContainer'); if(forceIdleContainer) forceIdleContainer.innerHTML = '';

    studioRegistry.forEach(std => {
        const idStr = std.id; const cleanId = std.id.replace(/\s+/g, '');
        let badgeClass = 'badge-custom'; if(std.group === 'ORCA') badgeClass = 'badge-orca'; if(std.group === 'RECKITT') badgeClass = 'badge-reckitt';
        
        let chatIconHtml = '';
        if (!isViewMode) { chatIconHtml = `<svg class="chat-icon" onclick="openChatModal('${idStr}')" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" title="Direct Message"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>`; }

        const card = document.createElement('div'); card.className = 'studio-card state-offline'; card.id = `card-${cleanId}`;
        card.innerHTML = `
            <div class="studio-number"><span id="dot-${cleanId}" class="online-dot"></span>${std.name} <span class="badge-group ${badgeClass}">${std.group}</span></div>
            <div class="timer-display" id="timer-${cleanId}">00:00</div><div class="divider"></div>
            <div class="brand-name editable" id="brand-${cleanId}" contenteditable="true" onblur="updateBrand('${idStr}', this.innerText)" onkeydown="if(event.key==='Enter'){event.preventDefault();this.blur();}">SYNCING...</div>
            <div class="host-name editable" id="host-${cleanId}" contenteditable="true" onblur="updateHost('${idStr}', this.innerText)" onkeydown="if(event.key==='Enter'){event.preventDefault();this.blur();}">-</div>
            <div class="manual-timer-box"><div class="manual-timer-label">BACKUP_DUR</div><div style="display:flex; align-items:center; gap:8px;"><span class="manual-timer-time" id="manualTimer-${cleanId}">00:00</span><button class="btn-manual-toggle" id="btnManual-${cleanId}" onclick="toggleManualTimer('${idStr}', '${cleanId}')">▶</button></div></div>
            <div class="info-text" id="info-${cleanId}"></div>
            ${chatIconHtml}
            <div class="net-container" id="net-container-${cleanId}">
                <div class="signal-bars" id="signal-${cleanId}"><div class="bar bar-1"></div><div class="bar bar-2"></div><div class="bar bar-3"></div><div class="bar bar-4"></div></div>
                <span id="ping-${cleanId}" class="ping-text">OFF</span>
            </div>
            <div style="position:absolute; bottom:12px; right:12px; font-size:10px; color:#444;">ERR: <span id="count-${cleanId}" style="color:var(--color-cyan); font-size:14px; font-weight:bold;">0</span></div>
            <button class="btn-action" id="btn-${cleanId}" onclick="handleAction('${idStr}', '${cleanId}')"></button>
        `;
        container.appendChild(card); studioFilter.innerHTML += `<option value="${idStr}">${idStr.toUpperCase()}</option>`;
        if(forceIdleContainer) forceIdleContainer.innerHTML += `<label><input type="checkbox" id="forceIdle-${cleanId}"> ${std.name}</label>`;
    });
    if(lastStudiosData) updateStudioCards(lastStudiosData);
}

function timeToMin(t) { if(!t) return 0; let [h, m] = t.split(':').map(Number); return (h || 0) * 60 + (m || 0); }
function listenToFIDS() { db.ref('fids_data').on('value', snap => { const data = snap.val(); if(data) fidsSchedules = JSON.parse(data); syncScheduleWithUI(); }); }

// === SILENT ZERO-INCIDENT SESSION RECORDER (FOR SHEET SYNC ONLY) ===
// Records 1 idempotent entry per online active studio session into isolated `orbiz_mcr_sessions/{date}/{key}`.
// Never writes to `orbiz_help_logs`, never alters Command Center UI, and fails silently.
let operatorSessionRecordDisabled = false;
let recordedOperatorSessionDate = "";
const recordedOperatorSessionSigs = new Set();

function sanitizeOperatorSessionPart(raw, maxLen = 40) {
    return String(raw || '')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, maxLen) || 'NA';
}

function formatOperatorScheduleRange(startTime, durationMin) {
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

function recordOperatorMonitoredSession(std, activeSession, studioState, todayStr) {
    try {
        if (operatorSessionRecordDisabled || isViewMode || !std || !activeSession || !studioState) return;
        if (!studioState.online || studioState.forceIdle) return;

        if (recordedOperatorSessionDate !== todayStr) {
            recordedOperatorSessionDate = todayStr;
            recordedOperatorSessionSigs.clear();
        }

        const brand = String(activeSession.brand || '').trim();
        const bUpper = brand.toUpperCase();
        if (!brand || brand === '-' || bUpper.includes('IDLE') || bUpper.includes('SYNCING')) return;

        const host = String(
            (studioState.host && studioState.host !== '-' ? studioState.host : '') || activeSession.host || ''
        ).trim();
        if (!host || host === '-') return;

        const scheduleRange = formatOperatorScheduleRange(activeSession.time, activeSession.duration);
        const stdFids = std.fidsId || `STD-${String(std.id || '').replace(/studio\s*/i, '').trim()}`;
        const sessionKey = `${sanitizeOperatorSessionPart(stdFids, 16)}__${sanitizeOperatorSessionPart(scheduleRange.replace(/[:\s]/g, ''), 16)}__${sanitizeOperatorSessionPart(brand, 44)}`;
        const platformLabel = String(activeSession.platform || '-').trim() || '-';

        const dedupeSig = `${todayStr}|${sessionKey}|${host.toUpperCase()}|${platformLabel.toUpperCase()}`;
        if (recordedOperatorSessionSigs.has(dedupeSig)) return;
        recordedOperatorSessionSigs.add(dedupeSig);

        const now = new Date();
        const dmyy = `${now.getDate()}${now.getMonth() + 1}${String(now.getFullYear()).slice(-2)}`;
        let hhmm = "0000";
        if (activeSession.time) {
            const [startH, startM] = activeSession.time.split(':').map(Number);
            const endH = (startH + Math.floor((startM + (parseInt(activeSession.duration, 10) || 60)) / 60)) % 24;
            hhmm = `${String(startH).padStart(2, '0')}${String(endH).padStart(2, '0')}`;
        }
        const pUp = platformLabel.toUpperCase();
        const hasTt = pUp.includes('TIKTOK') || bUpper.includes('TIKTOK');
        const hasSp = pUp.includes('SHOPEE') || bUpper.includes('SHOPEE');
        const platCode = (hasTt && hasSp) || pUp.includes('MULTI') || pUp.includes('MIRROR') ? 'ST' : (hasTt ? 'TT' : (hasSp ? 'SP' : 'UN'));
        const brandCode = bUpper.replace(/TIKTOK|SHOPEE/gi, '').replace(/[^A-Z0-9]/gi, '').substring(0, 3) || 'LIV';
        const activeBranch = window.MCR_BRANCH || 'Jakarta';

        const payload = {
            date: todayStr,
            scheduleTime: scheduleRange,
            studio: std.id,
            studioFidsId: stdFids,
            brand: brand,
            platform: platformLabel,
            host: host,
            liveId: `${dmyy}_${hhmm}_${platCode}${brandCode}`,
            branch: activeBranch,
            location: activeBranch,
            group: activeSession.group || std.group || (activeBranch === 'Bandung' ? 'ORCA' : 'ORBIZ'),
            status: 'MONITORED_OK',
            source: 'mcr_session',
            recordedBy: 'operator',
            timestamp: Date.now(),
            updatedAt: Date.now()
        };

        db.ref(`orbiz_mcr_sessions/${todayStr}/${sessionKey}`).update(payload).catch(err => {
            const msg = String(err && err.message ? err.message : err || '');
            if (/PERMISSION_DENIED/i.test(msg)) {
                operatorSessionRecordDisabled = true;
            } else {
                recordedOperatorSessionSigs.delete(dedupeSig);
            }
        });
    } catch (_) {}
}

function syncScheduleWithUI() {
    if(studioRegistry.length === 0) return;
    const now = new Date(); const timeNow = now.getHours() * 60 + now.getMinutes(); const today = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;
    db.ref('orbiz_help_system').once('value', snap => {
        const studios = snap.val() || {}; let updates = {};
        studioRegistry.forEach(std => {
            const idStr = std.id; const fidsId = std.fidsId;
            const activeSession = fidsSchedules.find(s => s.date === today && s.studio === fidsId && timeNow >= timeToMin(s.time) && timeNow < (timeToMin(s.time) + parseInt(s.duration)));
            activeFidsSessions[idStr] = activeSession || null;
            const s = studios[idStr] || {};
            if (s.forceIdle) { if (s.brand !== "IDLE_MODE") { updates[`${idStr}/brand`] = "IDLE_MODE"; updates[`${idStr}/host`] = "-"; } } 
            else if (activeSession) {
                if (s.brand !== activeSession.brand || s.host !== activeSession.host) { updates[`${idStr}/brand`] = activeSession.brand; updates[`${idStr}/host`] = activeSession.host; if (s.brand !== undefined && s.brand !== activeSession.brand) updates[`${idStr}/helpCount`] = 0; }
                recordOperatorMonitoredSession(std, activeSession, s, today);
            } else {
                const endedSession = fidsSchedules.find(sch => sch.date === today && sch.studio === fidsId && sch.brand === s.brand && timeNow >= (timeToMin(sch.time) + parseInt(sch.duration)));
                if (endedSession) { updates[`${idStr}/brand`] = "IDLE_MODE"; updates[`${idStr}/host`] = "-"; }
            }
        });
        if (Object.keys(updates).length > 0) db.ref('orbiz_help_system').update(updates);
        updateStudioCards(studios);
    });
}

function listenToStudios() { db.ref('orbiz_help_system').on('value', snap => { lastStudiosData = snap.val(); updateStudioCards(lastStudiosData); }); }

function updateStudioCards(studios) {
    let playMic = false; let playManual = false; 
    if(!studios || studioRegistry.length === 0) return;
    const isHideIdleActive = document.getElementById('setHideIdle') ? document.getElementById('setHideIdle').checked : false;

    studioRegistry.forEach(std => {
        const idStr = std.id; const cleanId = idStr.replace(/\s+/g, ''); const s = studios[idStr]; if(!s) return;
        const card = document.getElementById(`card-${cleanId}`); if(!card) return;
        const dot = document.getElementById(`dot-${cleanId}`); const info = document.getElementById(`info-${cleanId}`); const btn = document.getElementById(`btn-${cleanId}`); const count = document.getElementById(`count-${cleanId}`); const btnManual = document.getElementById(`btnManual-${cleanId}`); const manualDisplay = document.getElementById(`manualTimer-${cleanId}`); const brandEl = document.getElementById(`brand-${cleanId}`); const hostEl = document.getElementById(`host-${cleanId}`);
        const netContainer = document.getElementById(`net-container-${cleanId}`); const signalBars = document.getElementById(`signal-${cleanId}`); const pingText = document.getElementById(`ping-${cleanId}`);
        const fids = activeFidsSessions[idStr];
        
        if (s.forceIdle) { brandEl.innerText = "FORCE IDLE"; hostEl.innerText = "-"; brandEl.style.color = "var(--color-orange)"; hostEl.style.color = "var(--color-orange)"; } 
        else if (fids) { brandEl.innerText = fids.brand; hostEl.innerText = fids.host; brandEl.style.color = "var(--theme-accent)"; hostEl.style.color = "var(--theme-accent)";  } 
        else { if(document.activeElement !== brandEl) brandEl.innerText = s.brand || "IDLE_MODE"; if(document.activeElement !== hostEl) hostEl.innerText = s.host || "-"; brandEl.style.color = "#fff"; hostEl.style.color = "#9ca3af"; }

        if (isViewMode || s.forceIdle || fids) { brandEl.contentEditable = "false"; hostEl.contentEditable = "false"; } else { brandEl.contentEditable = "true"; hostEl.contentEditable = "true"; }

        if (s.online) {
            dot.classList.add('active'); card.classList.remove('state-offline'); card.classList.add('state-connected');
            if (s.networkStatus === 'OFFLINE') {
                signalBars.className = 'signal-bars bad'; signalBars.children[0].className = 'bar bar-1 active'; signalBars.children[1].className = 'bar bar-2'; signalBars.children[2].className = 'bar bar-3'; signalBars.children[3].className = 'bar bar-4'; pingText.innerText = 'DISC'; pingText.style.color = 'var(--color-red)'; netContainer.style.opacity = '1'; netContainer.style.animation = 'blink 1s infinite';
            } else {
                const mbps = s.ping || 0; let bars = 4; let qClass = 'good'; let pColor = 'var(--color-green)';
                if (mbps > 0) { if (mbps < 1) { bars = 1; qClass = 'bad'; pColor = 'var(--color-red)'; } else if (mbps < 5) { bars = 2; qClass = 'warn'; pColor = 'var(--color-orange)'; } else if (mbps >= 5) { bars = 4; qClass = 'good'; pColor = 'var(--color-green)'; } }
                signalBars.className = `signal-bars ${qClass}`; signalBars.children[0].className = `bar bar-1 ${bars>=1?'active':''}`; signalBars.children[1].className = `bar bar-2 ${bars>=2?'active':''}`; signalBars.children[2].className = `bar bar-3 ${bars>=3?'active':''}`; signalBars.children[3].className = `bar bar-4 ${bars>=4?'active':''}`;
                pingText.innerText = mbps > 0 ? `${mbps} Mbps` : '-- Mbps'; pingText.style.color = pColor; netContainer.style.opacity = '0.8'; netContainer.style.animation = 'none';
            }
        } else {
            dot.classList.remove('active'); card.classList.remove('state-connected'); card.classList.add('state-offline');
            signalBars.className = 'signal-bars'; signalBars.children[0].className = 'bar bar-1'; signalBars.children[1].className = 'bar bar-2'; signalBars.children[2].className = 'bar bar-3'; signalBars.children[3].className = 'bar bar-4'; pingText.innerText = 'OFF'; pingText.style.color = '#555'; netContainer.style.opacity = '0.3'; netContainer.style.animation = 'none';
        }

        count.innerText = s.helpCount || 0; const hasAlertIssue = (s.status === 'alert' || s.status === 'acknowledged');

        if(s.status === 'alert') {
            card.className = 'studio-card state-alert'; info.innerText = `!! ${s.type} !!`; btn.innerText = "ACKNOWLEDGE"; btn.style.display = isViewMode ? 'none' : 'block'; if(s.type === 'MANUAL') playManual = true; else playMic = true; triggerDesktopNotification(idStr, s.type); 
        } else if(s.status === 'acknowledged') {
            card.className = 'studio-card state-helping'; info.innerText = "ASSISTING..."; btn.innerText = "RESOLVED"; btn.style.display = isViewMode ? 'none' : 'block'; notifiedStudios.delete(idStr); 
        } else {
            if(s.online) card.className = 'studio-card state-connected'; else card.className = 'studio-card state-offline'; info.innerText = ""; btn.style.display = 'none'; document.getElementById(`timer-${cleanId}`).innerText = "00:00"; notifiedStudios.delete(idStr);
        }

        if (isViewMode) { btnManual.style.display = 'none'; } else {
            btnManual.style.display = 'block';
            if (s.manualTimerStarted > 0) {
                btnManual.innerText = "⏹"; btnManual.style.color = "var(--color-red)"; clearInterval(manualIntervals[idStr]);
                manualIntervals[idStr] = setInterval(() => { const diff = Math.floor((Date.now() - s.manualTimerStarted) / 1000); manualDisplay.innerText = `${String(Math.floor(diff/60)).padStart(2,'0')}:${String(diff%60).padStart(2,'0')}`; }, 1000);
            } else { btnManual.innerText = "▶"; btnManual.style.color = "var(--color-cyan)"; clearInterval(manualIntervals[idStr]); manualDisplay.innerText = s.lastManualDuration || "00:00"; }
        }

        const currentBrandText = brandEl.innerText.trim(); const isStudioIdle = (currentBrandText === "IDLE_MODE" || currentBrandText === "FORCE IDLE" || currentBrandText === "SYNCING..." || currentBrandText === "NO SCHEDULE");
        if (isHideIdleActive && isStudioIdle && !hasAlertIssue) { card.style.display = 'none'; } else { card.style.display = 'block'; }
    });
    
    if (playManual) { audioElMic.pause(); audioElMic.currentTime = 0; audioElManual.play().catch(()=>{}); } 
    else if (playMic) { audioElManual.pause(); audioElManual.currentTime = 0; audioElMic.play().catch(()=>{}); } 
    else { audioElMic.pause(); audioElMic.currentTime = 0; audioElManual.pause(); audioElManual.currentTime = 0; }
}

function updateBrand(id, val) { db.ref(`orbiz_help_system/${id}`).update({ brand: val.trim(), helpCount: 0 }); }
function updateHost(id, val) { db.ref(`orbiz_help_system/${id}`).update({ host: val.trim() }); }

function toggleManualTimer(idStr, cleanId) {
    if (isViewMode) return; const currentHost = document.getElementById(`host-${cleanId}`).innerText;
    db.ref(`orbiz_help_system/${idStr}/manualTimerStarted`).once('value', snap => {
        const started = snap.val() || 0;
        if (started > 0) { const dur = document.getElementById(`manualTimer-${cleanId}`).innerText; db.ref(`orbiz_help_system/${idStr}`).update({ manualTimerStarted: 0, lastManualDuration: dur }); pushLog(`${idStr} [BACKUP] - Finished (Dur: ${dur})`, currentHost); } 
        else { db.ref(`orbiz_help_system/${idStr}`).update({ manualTimerStarted: Date.now() }); pushLog(`${idStr} [BACKUP] - Started`, currentHost); }
    });
}

function handleAction(idStr, cleanId) {
    if (isViewMode) return;
    const btn = document.getElementById(`btn-${cleanId}`); const currentHost = document.getElementById(`host-${cleanId}`).innerText;
    if(btn.innerText === "ACKNOWLEDGE") { db.ref(`orbiz_help_system/${idStr}`).update({ status: 'acknowledged', ackTime: Date.now() }); db.ref(`orbiz_help_system/${idStr}/helpCount`).transaction(c => (c||0)+1); pushLog(`${idStr} [ACKNOWLEDGED] Operator is responding.`, currentHost); } 
    else { const dur = document.getElementById(`timer-${cleanId}`).innerText; let secs = (parseInt(dur.split(':')[0]) || 0) * 60 + (parseInt(dur.split(':')[1]) || 0); db.ref(`orbiz_help_system/${idStr}`).update({ status: 'resolved' }); pushLog(`${idStr} [MANUAL HELP] Total Duration : ${secs} Secs.`, currentHost); }
}

function pushLog(msg, host) { 
    const now = new Date(); const dd = String(now.getDate()).padStart(2, '0'); const mm = String(now.getMonth() + 1).padStart(2, '0'); const yy = String(now.getFullYear()).slice(-2);
    const dateStr = `${dd}/${mm}/${yy}`; const timeStr = now.toLocaleTimeString('en-US', { hour12: false });
    db.ref('orbiz_help_logs').push({ date: dateStr, time: timeStr, msg: msg, host: host || "-", timestamp: Date.now() }); 
}

function listenToLogs() {
    db.ref('orbiz_help_logs').limitToLast(500).on('value', snap => {
        allLogs = []; const logContainer = document.getElementById('logContent');
        if(!snap.exists()) { logContainer.innerHTML = '<div style="color:#555; padding-top:10px;">> LOG_DATABASE_CLEARED...</div>'; return; }
        const hosts = new Set(); snap.forEach(child => { const val = child.val(); allLogs.push(val); if(val.host && val.host !== "-") hosts.add(val.host); });
        const hostFilter = document.getElementById('filterHost'); const currentVal = hostFilter.value;
        hostFilter.innerHTML = '<option value="all">ALL_HOSTS</option>'; hosts.forEach(h => hostFilter.innerHTML += `<option value="${h}">${h.toUpperCase()}</option>`);
        hostFilter.value = currentVal; applyFilters();
    });
}

function applyFilters() {
    const sF = document.getElementById('filterStudio').value; const tF = document.getElementById('filterType').value; const hF = document.getElementById('filterHost').value; const gF = document.getElementById('filterGroup').value;
    const logContainer = document.getElementById('logContent'); logContainer.innerHTML = '';
    filteredLogsData = allLogs.filter(log => { 
        const matchStudio = sF === 'all' || log.msg.includes(sF); const matchType = tF === 'all' || log.msg.includes(tF); const matchHost = hF === 'all' || log.host === hF; 
        let logGroup = 'SYSTEM'; studioRegistry.forEach(std => { if(log.msg.includes(std.id)) logGroup = std.group; });
        const matchGroup = gF === 'all' || logGroup === gF; return matchStudio && matchType && matchHost && matchGroup; 
    }).reverse();
    filteredLogsData.forEach(log => { 
        const div = document.createElement('div'); const datePrefix = log.date ? `${log.date} ` : '';
        div.innerText = `[${datePrefix}${log.time}] [HOST: ${log.host || '-'}] > ${log.msg}`; logContainer.appendChild(div); 
    });
}

function clearAllLogs() { if(confirm("DANGER: Ini akan menghapus SEMUA riwayat log di database. Lanjutkan?")) { db.ref('orbiz_help_logs').remove(); pushLog("SYSTEM", "Administrator cleared all operational logs.", "-"); } }

// === FUNGSI EXCEL (Data Analyst Level) ===
function exportToExcel() {
    if (filteredLogsData.length === 0) return alert("System log is empty. No data to export.");
    const dataRapi = [];
    filteredLogsData.forEach(log => {
        const msgUp = log.msg.toUpperCase(); let activityType = ''; let durationSec = 0;
        if (msgUp.includes('[MIC SILENCE]')) { activityType = 'MIC SILENCE'; const match = msgUp.match(/SILENCE:\s*(\d+)/); if(match) durationSec = parseInt(match[1]); } 
        else if (msgUp.includes('[MANUAL HELP]') && msgUp.includes('DURATION')) { activityType = 'MANUAL HELP'; const match = msgUp.match(/DURATION\s*:\s*(\d+)/); if(match) durationSec = parseInt(match[1]); }
        else if (/\-\s*FIXED\b/.test(msgUp)) { activityType = 'MANUAL HELP'; const match = msgUp.match(/DUR:\s*(\d{1,2}):(\d{2})/); if(match) durationSec = parseInt(match[1])*60 + parseInt(match[2]); }
        else if (msgUp.includes('[ACKNOWLEDGED]') || /\-\s*ACKNOWLEDGED\b/.test(msgUp)) { activityType = 'ACKNOWLEDGE RUNNING'; durationSec = 0; }
        else if (msgUp.includes('[BACKUP]') && msgUp.includes('FINISHED')) { activityType = 'IZIN BACKUP'; const match = msgUp.match(/DUR:\s*(\d{2}):(\d{2})/); if(match) durationSec = parseInt(match[1])*60 + parseInt(match[2]); }
        else if (msgUp.includes('[DIRECT MESSAGE]')) { activityType = 'PESAN OPERATOR'; durationSec = 0; }
        else { return; } 

        let logGroup = 'SYSTEM'; let studioNum = '-'; let brandName = log.brand || '-'; let hostName = log.host || '-'; let liveId = log.liveId || '-';
        
        // Match exact studio token (longest first so "STUDIO 16" never matches "STUDIO 1")
        const sortedReg = [...studioRegistry].sort((a, b) => b.id.length - a.id.length);
        let targetStd = sortedReg.find(s => new RegExp(`\\b${s.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(log.msg));
        if(targetStd) { studioNum = targetStd.id; logGroup = targetStd.group; }

        let finalPlatform = "-";
        if (brandName.toUpperCase().includes('TIKTOK') || (liveId && liveId.includes('TT'))) finalPlatform = "TIKTOK"; 
        else if (brandName.toUpperCase().includes('SHOPEE') || (liveId && liveId.includes('SP'))) finalPlatform = "SHOPEE";
        else finalPlatform = "MULTI-PLATFORM"; 

        let cleanHostExport = hostName.replace('HOST: ', '').trim();
        dataRapi.push({ "TANGGAL": log.date || "-", "WAKTU (WIB)": log.time, "LIVE ID": liveId, "STUDIO": studioNum, "PLATFORM": finalPlatform, "SESI LIVE (NAMA BRAND)": brandName, "NAMA HOST": cleanHostExport, "MANAGEMENT": logGroup, "JENIS AKTIVITAS/ERROR": activityType, "DURASI (SEC)": durationSec });
    });

    const wb = XLSX.utils.book_new(); const wsRaw = XLSX.utils.json_to_sheet(dataRapi); 
    wsRaw['!cols'] = [ { wch: 12 }, { wch: 12 }, { wch: 22 }, { wch: 15 }, { wch: 18 }, { wch: 25 }, { wch: 20 }, { wch: 15 }, { wch: 25 }, { wch: 15 } ];
    XLSX.utils.book_append_sheet(wb, wsRaw, "Raw_Logs"); 
    const currentGroup = document.getElementById('filterGroup').value; 
    XLSX.writeFile(wb, `Orbiz_Raw_Logs_${currentGroup}_${new Date().toISOString().split('T')[0]}.xlsx`);
}

function updateDateTime() {
    const now = new Date(); document.getElementById('clock').innerText = now.toLocaleTimeString('en-US', { hour12: false });
    document.getElementById('dateDisplay').innerText = now.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
    
    studioRegistry.forEach(std => {
        const cleanId = std.id.replace(/\s+/g, ''); const btn = document.getElementById(`btn-${cleanId}`);
        if(btn && btn.style.display === 'block' && btn.innerText === "RESOLVED") {
            db.ref(`orbiz_help_system/${std.id}/ackTime`).once('value', snap => {
                const ackTime = snap.val();
                if(ackTime) { const diff = Math.floor((Date.now() - ackTime) / 1000); document.getElementById(`timer-${cleanId}`).innerText = `${String(Math.floor(diff/60)).padStart(2,'0')}:${String(diff%60).padStart(2,'0')}`; }
            });
        }
    });
}

// === SETTINGS & AUDIO FUNCTIONS ===
function loadSettings() {
    const savedVol = localStorage.getItem('orbiz_vol'); const savedSoundMic = localStorage.getItem('orbiz_sound_mic'); const savedSoundManual = localStorage.getItem('orbiz_sound_manual'); const savedNotif = localStorage.getItem('orbiz_notif'); const savedHideIdle = localStorage.getItem('orbiz_hide_idle'); 
    if(savedVol !== null) { audioElMic.volume = savedVol; audioElManual.volume = savedVol; document.getElementById('setVolume').value = savedVol; document.getElementById('volVal').innerText = Math.round(savedVol*100) + '%'; }
    if(localStorage.getItem('orbiz_custom_audio_mic')) document.getElementById('optCustomMic').style.display = 'block';
    if(localStorage.getItem('orbiz_custom_audio_manual')) document.getElementById('optCustomManual').style.display = 'block';
    if(savedSoundMic !== null) { document.getElementById('setSoundMic').value = savedSoundMic; audioSrcMic.src = savedSoundMic === 'saved_custom_mic' ? localStorage.getItem('orbiz_custom_audio_mic') : savedSoundMic; audioElMic.load(); }
    if(savedSoundManual !== null) { document.getElementById('setSoundManual').value = savedSoundManual; audioSrcManual.src = savedSoundManual === 'saved_custom_manual' ? localStorage.getItem('orbiz_custom_audio_manual') : savedSoundManual; audioElManual.load(); }
    if(savedNotif !== null) { document.getElementById('setNotify').checked = (savedNotif === 'true'); }
    if(savedHideIdle !== null) { document.getElementById('setHideIdle').checked = (savedHideIdle === 'true'); }

    db.ref('orbiz_help_system').once('value', snap => {
        const data = snap.val() || {};
        studioRegistry.forEach(std => { const el = document.getElementById(`forceIdle-${std.id.replace(/\s+/g, '')}`); if(el && data[std.id]) el.checked = data[std.id].forceIdle || false; });
        const gc = data.global_config || {};
        document.getElementById('setSilenceDur').value = gc.silenceThreshold || 10; document.getElementById('setMaxHelp').value = gc.maxHelpPerSession || 3;
    });
}

function handleSoundSelect(type) {
    const selectEl = type === 'mic' ? document.getElementById('setSoundMic') : document.getElementById('setSoundManual');
    if (selectEl.value === 'upload_' + type) { document.getElementById('upload' + (type === 'mic' ? 'Mic' : 'Manual')).click(); } else { previewSound(type, selectEl.value); }
}

function handleFileUpload(event, type) {
    const file = event.target.files[0]; const selectEl = type === 'mic' ? document.getElementById('setSoundMic') : document.getElementById('setSoundManual');
    if (!file) { selectEl.selectedIndex = 0; return; }
    if (file.size > 2 * 1024 * 1024) { alert("File terlalu besar! Maksimal 2MB untuk sistem monitoring darurat."); selectEl.selectedIndex = 0; return; }
    const reader = new FileReader();
    reader.onload = function(e) {
        const base64Audio = e.target.result; localStorage.setItem('orbiz_custom_audio_' + type, base64Audio);
        if (type === 'mic') { document.getElementById('optCustomMic').style.display = 'block'; selectEl.value = 'saved_custom_mic'; } 
        else { document.getElementById('optCustomManual').style.display = 'block'; selectEl.value = 'saved_custom_manual'; }
        previewSound(type, 'saved_custom_' + type);
    };
    reader.readAsDataURL(file);
}

function previewSound(type, sourceValue) {
    audioElMic.pause(); audioElManual.pause(); const v = document.getElementById('setVolume').value; let actualUrl = sourceValue;
    if (sourceValue === 'saved_custom_mic') actualUrl = localStorage.getItem('orbiz_custom_audio_mic');
    if (sourceValue === 'saved_custom_manual') actualUrl = localStorage.getItem('orbiz_custom_audio_manual');
    if(type === 'mic') { audioSrcMic.src = actualUrl; audioElMic.volume = v; audioElMic.load(); audioElMic.play(); setTimeout(() => { audioElMic.pause(); audioElMic.currentTime = 0; }, 3000); } 
    else { audioSrcManual.src = actualUrl; audioElManual.volume = v; audioElManual.load(); audioElManual.play(); setTimeout(() => { audioElManual.pause(); audioElManual.currentTime = 0; }, 3000); }
}

function openSettings() { document.getElementById('settingsModal').style.display = 'flex'; loadSettings(); }
function updateVolLabel() { document.getElementById('volVal').innerText = Math.round(document.getElementById('setVolume').value * 100) + '%'; }

function saveSettings() {
    const v = document.getElementById('setVolume').value; const sM = document.getElementById('setSoundMic').value; const sH = document.getElementById('setSoundManual').value; const n = document.getElementById('setNotify').checked; const hideIdle = document.getElementById('setHideIdle').checked;
    localStorage.setItem('orbiz_vol', v); localStorage.setItem('orbiz_sound_mic', sM); localStorage.setItem('orbiz_sound_manual', sH); localStorage.setItem('orbiz_notif', n); localStorage.setItem('orbiz_hide_idle', hideIdle); 
    audioElMic.volume = v; audioSrcMic.src = sM === 'saved_custom_mic' ? localStorage.getItem('orbiz_custom_audio_mic') : sM; audioElMic.load();
    audioElManual.volume = v; audioSrcManual.src = sH === 'saved_custom_manual' ? localStorage.getItem('orbiz_custom_audio_manual') : sH; audioElManual.load();
    if (n && Notification.permission !== "granted") Notification.requestPermission();
    
    const silenceDur = parseInt(document.getElementById('setSilenceDur').value) || 10; const maxHelp = parseInt(document.getElementById('setMaxHelp').value) || 3;
    db.ref('orbiz_help_system/global_config').update({ silenceThreshold: silenceDur, maxHelpPerSession: maxHelp });

    let studioUpdates = {};
    studioRegistry.forEach(std => {
        const isChecked = document.getElementById(`forceIdle-${std.id.replace(/\s+/g, '')}`).checked;
        studioUpdates[`${std.id}/forceIdle`] = isChecked;
    });
    db.ref('orbiz_help_system').update(studioUpdates);

    document.getElementById('settingsModal').style.display = 'none'; 
    pushLog("SYSTEM", "Operator updated global system configurations", "-");
    if(lastStudiosData) updateStudioCards(lastStudiosData);
}

function triggerDesktopNotification(studioId, type) {
    if (document.getElementById('setNotify').checked && Notification.permission === "granted") {
        if (!notifiedStudios.has(studioId)) { new Notification(`🚨 ALERT: ${studioId}`, { body: `Sistem mendeteksi ${type}. Bantuan segera dibutuhkan!`, icon: 'assets/img/logo.png' }); notifiedStudios.add(studioId); }
    }
}

setInterval(syncScheduleWithUI, 30000); setInterval(updateDateTime, 1000); updateDateTime();