
// ODYOMETRİ SİMÜLATÖRÜ

// Değişkenler
let audioContext = null;
let oscillator = null;
let gainNode = null;

// Durum
let currentState = {
    freqIndex: 3, // 1000 Hz
    db: 30,
    ear: 'right', // right, left
    conduction: 'air', // air, bone
    masking: false,
    maskDb: 0,
    maskType: 'NBN',
    maskEar: 'left' // Maske gürültüsünün verildiği kulak
};

// Aktif Mod ('simulator' | 'masking-practice')
let odyoMode = 'simulator';

// Maskeleme Plato Logu
let maskingLog = []; // {freq, testEar, maskDb, maskEar, threshold, heard}

// Sabitler
const FREQUENCIES = [125, 250, 500, 1000, 2000, 4000, 8000];
const MIN_DB = -10;
const MAX_DB = 120;

// Vaka Verisi (AI Tarafından Üretilecek veya Rastgele)
let currentCase = {
    right: { 125: 10, 250: 10, 500: 15, 1000: 20, 2000: 25, 4000: 40, 8000: 50 },
    left: { 125: 10, 250: 10, 500: 10, 1000: 15, 2000: 15, 4000: 20, 8000: 20 },
    boneRight: { 500: 0, 1000: 5, 2000: 10, 4000: 15 }, // Kemik yolu
    boneLeft: { 500: 0, 1000: 0, 2000: 0, 4000: 5 }
};

// İşaretlenen Noktalar (Simülatör Modu)
let userPoints = {
    right: { air: {}, bone: {} },
    left: { air: {}, bone: {} }
};

// Nokta Meta Bilgileri (Maskeli mi işaretlendi?)
let userPointMeta = {
    right: { air: {}, bone: {} },
    left: { air: {}, bone: {} }
};

// Maskeleme Pratiği Durumu
let maskPracticeState = {
    difficulty: 'all',
    caseInfo: null,
    selectedTargetIndex: 0,
    selectedErrorType: null,
    corrections: {}, // { [targetId]: { db, masked, maskEar, maskDb, maskType, plateauReached, hadOvermasking } }
    checked: false,
    stats: { solved: 0, correct: 0, streak: 0 }
};

// Puanlama
let score = 100;
let usedHint = false;

document.addEventListener("DOMContentLoaded", () => {
    loadMaskPracticeStats();
    initAudio();
    initCanvas();
    generateRandomCase();
    updateScreen();
    drawAudiogram();

    // Klavye kısayolları (metin yazarken devre dışı)
    document.addEventListener('keydown', (e) => {
        const tag = document.activeElement ? document.activeElement.tagName : '';
        if (tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT') return;

        if (e.code === 'Space') {
            e.preventDefault();
            markThreshold();
        }
        if (e.code === 'ArrowUp') {
            e.preventDefault();
            changeDb(-5);
        }
        if (e.code === 'ArrowDown') {
            e.preventDefault();
            changeDb(5);
        }
        if (e.code === 'ArrowLeft') changeFreq(-1);
        if (e.code === 'ArrowRight') changeFreq(1);
        if (e.key === 'Control') presentTone(true);
    });

    document.addEventListener('keyup', (e) => {
        if (e.key === 'Control') presentTone(false);
    });

    let resizeTimer = null;
    window.addEventListener('resize', () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
            initCanvas();
        }, 120);
    });
});

// --- SES SİSTEMİ ---
function initAudio() {
    try {
        window.AudioContext = window.AudioContext || window.webkitAudioContext;
        audioContext = new AudioContext();
    } catch (e) {
        console.error("Web Audio API desteklenmiyor.");
    }
}

function playTone(freq, db, ear) {
    if (!audioContext) initAudio();
    if (oscillator) stopTone();

    if (audioContext) {
        oscillator = audioContext.createOscillator();
        gainNode = audioContext.createGain();

        oscillator.type = 'sine';
        oscillator.frequency.value = freq;
    }

    checkPatientResponse(freq, db, ear);
}

function stopTone() {
    if (oscillator) {
        try { oscillator.stop(); } catch (e) { }
        oscillator = null;
    }
}

// --- HASTA YANITI (GELİŞMİŞ MASKELEME + PLATO MANTIĞI) ---
function evaluatePatientPhysics(caseData, testEar, mode, freq, signalDb, maskingOn, maskEar, maskDb, maskType) {
    const nonTestEar = testEar === 'right' ? 'left' : 'right';

    const getCaseThresh = (ear, m, f) => {
        let v = (m === 'bone')
            ? (ear === 'right' ? caseData.boneRight[f] : caseData.boneLeft[f])
            : (ear === 'right' ? caseData.right[f] : caseData.left[f]);
        if (v === undefined) v = (ear === 'right' ? caseData.right[f] : caseData.left[f]);
        return v || 0;
    };

    const getCaseBone = (ear, f) => {
        let v = (ear === 'right') ? caseData.boneRight[f] : caseData.boneLeft[f];
        if (v === undefined) v = (ear === 'right') ? caseData.right[f] : caseData.left[f];
        return v || 0;
    };

    // 1. GERÇEK EŞİKLER
    const testEarThreshold = getCaseThresh(testEar, mode, freq);
    const testEarBoneThreshold = getCaseBone(testEar, freq);
    const nonTestBoneThreshold = getCaseBone(nonTestEar, freq);

    // 2. KROS İŞİTME (Sinyal IA: kemikte 0 dB, havada 40 dB)
    const signalIA = (mode === 'bone') ? 0 : 40;
    const crossOverLevel = signalDb - signalIA;

    // 3. MASKELEME ETKİSİ (Maske kulaklıkla verildiği için maske IA her zaman 40 dB)
    const maskIA = 40;
    let maskingEffectOnMaskEar = 0;
    let overmaskingEffect = 0;
    let isOvermasking = false;

    if (maskingOn && maskDb > 0) {
        const maskEarAirThreshold = (maskEar === 'right') ? caseData.right[freq] : caseData.left[freq];
        if (maskEarAirThreshold === undefined) {
            return { valid: false, heard: false, isOvermasking: false, effectiveTestThreshold: testEarThreshold, effectiveNonTestBone: nonTestBoneThreshold };
        }

        if (maskDb > maskEarAirThreshold) {
            maskingEffectOnMaskEar = maskDb - maskEarAirThreshold;
        }

        // Overmasking sadece maske karşı kulağa verildiğinde ve maskIA'yı aşıp test kokleasına sızdığında olur
        const maskCrossover = maskDb - maskIA;
        if (maskEar === nonTestEar && maskCrossover >= testEarBoneThreshold) {
            overmaskingEffect = maskCrossover - testEarBoneThreshold + 5;
            if (maskType === 'WN') {
                overmaskingEffect = Math.ceil(overmaskingEffect * 1.2);
            }
            isOvermasking = true;
        }
    }

    // 4. EFEKTİF EŞİKLER
    let effectiveNonTestBone = nonTestBoneThreshold;
    let effectiveTestThreshold = testEarThreshold;

    if (maskingOn) {
        if (maskEar === nonTestEar) {
            effectiveNonTestBone = nonTestBoneThreshold + maskingEffectOnMaskEar;
        } else if (maskEar === testEar) {
            effectiveTestThreshold = testEarThreshold + maskingEffectOnMaskEar;
        }

        if (isOvermasking && maskEar === nonTestEar) {
            effectiveTestThreshold = testEarThreshold + overmaskingEffect;
        }
    }

    const heard = (signalDb >= effectiveTestThreshold) || (crossOverLevel >= effectiveNonTestBone);
    const apparentThreshold = Math.round(Math.min(effectiveTestThreshold, effectiveNonTestBone + signalIA) / 5) * 5;

    return {
        valid: true,
        heard,
        isOvermasking,
        effectiveTestThreshold,
        effectiveNonTestBone,
        apparentThreshold
    };
}

function checkPatientResponse(freq, dbRef, earRef) {
    const testEar = currentState.ear;
    const mode = currentState.conduction;
    const maskEar = currentState.maskEar;

    const physics = evaluatePatientPhysics(
        currentCase,
        testEar,
        mode,
        freq,
        currentState.db,
        currentState.masking,
        maskEar,
        currentState.maskDb,
        currentState.maskType
    );

    if (!physics.valid) return showResponseLight(false);

    // Overmasking uyarısı göster/gizle
    const overmaskWarning = document.getElementById('overmasking-warning');
    if (overmaskWarning) {
        overmaskWarning.style.display = physics.isOvermasking ? 'block' : 'none';
    }

    // 6. PLATO LOG KAYDI
    if (currentState.masking) {
        maskingLog.push({
            freq: freq,
            testEar: testEar,
            maskDb: currentState.maskDb,
            maskEar: maskEar,
            conduction: mode,
            signalDb: currentState.db,
            heard: physics.heard,
            isOvermasking: physics.isOvermasking
        });
        updatePlateauLog();
    }

    showResponseLight(physics.heard);
}

// Yardımcı: Eşik al
function getThreshold(ear, mode, freq) {
    let val;
    if (mode === 'bone') {
        val = (ear === 'right') ? currentCase.boneRight[freq] : currentCase.boneLeft[freq];
    } else {
        val = (ear === 'right') ? currentCase.right[freq] : currentCase.left[freq];
    }
    if (val === undefined) val = (ear === 'right') ? currentCase.right[freq] : currentCase.left[freq];
    return val || 0;
}

function getBoneThreshold(ear, freq) {
    let val = (ear === 'right') ? currentCase.boneRight[freq] : currentCase.boneLeft[freq];
    if (val === undefined) val = (ear === 'right') ? currentCase.right[freq] : currentCase.left[freq];
    return val || 0;
}

// Plato log'u güncelle (UI)
function updatePlateauLog() {
    const logEl = document.getElementById('plateau-log');
    const statusEl = document.getElementById('plateau-status');
    if (!logEl) return;

    // Son 10 kaydı göster
    const recentLogs = maskingLog.slice(-10);
    if (recentLogs.length === 0) {
        logEl.innerHTML = '<span style="color:#64748b;">Henüz veri yok</span>';
        statusEl.innerText = '—';
        statusEl.style.color = '#64748b';
        return;
    }

    let html = '';
    recentLogs.forEach((entry, i) => {
        const icon = entry.heard ? '🔴' : '⚫';
        const maskLabel = entry.maskEar === 'right' ? 'R' : 'L';
        html += `<div style="margin-bottom:2px;">${icon} ${entry.freq}Hz | ${entry.signalDb}dB | Maske:${entry.maskDb}dB→${maskLabel} ${entry.isOvermasking ? '⚠️' : ''}</div>`;
    });
    logEl.innerHTML = html;

    // Plato durumu kontrol
    const plateauResult = detectPlateau();
    if (plateauResult.found) {
        statusEl.innerText = '✅ PLATO BULUNDU';
        statusEl.style.color = '#10b981';
    } else if (recentLogs.some(e => e.isOvermasking)) {
        statusEl.innerText = '⚠️ OVERMASKING';
        statusEl.style.color = '#ef4444';
    } else {
        statusEl.innerText = `${recentLogs.length} kayıt`;
        statusEl.style.color = '#f59e0b';
    }

    // Scroll to bottom
    const container = document.getElementById('plateau-log-container');
    if (container) container.scrollTop = container.scrollHeight;
}

// Plato tespit: Aynı frekans + kulak + iletim tipinde, 3 ardışık farklı maskDb'de aynı threshold (heard/not aynı)
function detectPlateau() {
    if (maskingLog.length < 3) return { found: false };

    // Son frekans/kulak/conduction'a göre filtrele
    const last = maskingLog[maskingLog.length - 1];
    const relevantLogs = maskingLog.filter(e =>
        e.freq === last.freq &&
        e.testEar === last.testEar &&
        e.conduction === last.conduction &&
        e.signalDb === last.signalDb
    );

    if (relevantLogs.length < 3) return { found: false };

    // Son 3 kaydın maskDb değerleri farklı olmalı (artan) ve heard durumları aynı olmalı
    const lastThree = relevantLogs.slice(-3);
    const sameHeard = lastThree.every(e => e.heard === lastThree[0].heard);
    const maskDbs = lastThree.map(e => e.maskDb);
    const increasing = maskDbs[0] < maskDbs[1] && maskDbs[1] < maskDbs[2];
    const range = maskDbs[2] - maskDbs[0];

    if (sameHeard && increasing && range >= 10) {
        return { found: true, threshold: lastThree[0].signalDb, freq: last.freq, ear: last.testEar };
    }

    return { found: false };
}

// Maskeleme gerekliliği kontrolü
function checkIfMaskingNeeded(ear, freq, mode) {
    const nonTestEar = ear === 'right' ? 'left' : 'right';
    const IA = (mode === 'bone') ? 0 : 40;
    const testThreshold = getThreshold(ear, mode, freq);
    const nonTestBone = getBoneThreshold(nonTestEar, freq);

    // Maskeleme gerekli: test kulağı eşiği - karşı kulak kemik eşiği >= IA
    return (testThreshold - nonTestBone) >= IA;
}

// Maskeleme puanlama
function evaluateMaskingScore() {
    let maskScore = 0;
    let maskFeedback = [];

    // Her frekans/kulak/iletim tipi için maskeleme gerekli miydi kontrol et
    let maskingNeededCount = 0;
    let maskingAppliedCorrectly = 0;
    let wrongEarCount = 0;
    let overmaskCount = 0;
    let plateauFoundWhenNeeded = 0;

    ['right', 'left'].forEach(ear => {
        ['air', 'bone'].forEach(mode => {
            const freqs = mode === 'bone' ? [500, 1000, 2000, 4000] : [125, 250, 500, 1000, 2000, 4000, 8000];
            freqs.forEach(freq => {
                const needed = checkIfMaskingNeeded(ear, freq, mode);
                if (!needed) return;
                maskingNeededCount++;

                // Bu frekans için maskeleme log'u var mı?
                const logs = maskingLog.filter(e =>
                    e.freq === freq && e.testEar === ear && e.conduction === mode
                );

                if (logs.length === 0) {
                    // Maskeleme gerekli ama uygulanmamış
                    maskFeedback.push(`❌ ${ear === 'right' ? 'Sağ' : 'Sol'} ${freq}Hz (${mode === 'air' ? 'Hava' : 'Kemik'}): Maskeleme gerekli ama yapılmadı`);
                    return;
                }

                // Yanlış kulağa verilmiş mi?
                const nonTestEar = ear === 'right' ? 'left' : 'right';
                const wrongEarLogs = logs.filter(e => e.maskEar === ear); // Test kulağına verildiyse yanlış
                if (wrongEarLogs.length > 0) {
                    wrongEarCount++;
                    maskFeedback.push(`⚠️ ${ear === 'right' ? 'Sağ' : 'Sol'} ${freq}Hz: Maske test kulağına verilmiş (yanlış)`);
                }

                // Overmasking var mı?
                const overLogs = logs.filter(e => e.isOvermasking);
                if (overLogs.length > 0) {
                    overmaskCount++;
                }

                // Doğru kulağa verilmiş mi?
                const correctLogs = logs.filter(e => e.maskEar === nonTestEar && !e.isOvermasking);
                if (correctLogs.length > 0) {
                    maskingAppliedCorrectly++;
                }
            });
        });
    });

    // Puanlama
    if (maskingNeededCount > 0) {
        const missingMaskPenalty = (maskingNeededCount - maskingAppliedCorrectly) * 5;
        maskScore -= Math.min(missingMaskPenalty, 15);

        if (wrongEarCount > 0) {
            maskScore -= Math.min(wrongEarCount * 5, 10);
            maskFeedback.push(`Yanlış kulağa maskeleme: -${Math.min(wrongEarCount * 5, 10)} puan`);
        }

        if (overmaskCount > 0) {
            maskScore -= Math.min(overmaskCount * 5, 10);
            maskFeedback.push(`Overmasking tespit edildi: -${Math.min(overmaskCount * 5, 10)} puan`);
        }
    }

    return { score: maskScore, feedback: maskFeedback, needed: maskingNeededCount };
}

// Maske kulağı seç
function setMaskEar(ear) {
    currentState.maskEar = ear;
    // UI güncelle
    const rightBtn = document.getElementById('mask-ear-right');
    const leftBtn = document.getElementById('mask-ear-left');

    if (ear === 'right') {
        rightBtn.style.border = '2px solid #ef4444';
        rightBtn.style.background = 'rgba(239,68,68,0.2)';
        rightBtn.style.color = '#ef4444';
        rightBtn.style.opacity = '1';
        leftBtn.style.border = '2px solid transparent';
        leftBtn.style.background = '#334155';
        leftBtn.style.color = '#94a3b8';
        leftBtn.style.opacity = '0.6';
    } else {
        leftBtn.style.border = '2px solid #3b82f6';
        leftBtn.style.background = 'rgba(59,130,246,0.2)';
        leftBtn.style.color = '#3b82f6';
        leftBtn.style.opacity = '1';
        rightBtn.style.border = '2px solid transparent';
        rightBtn.style.background = '#334155';
        rightBtn.style.color = '#94a3b8';
        rightBtn.style.opacity = '0.6';
    }
}

function showResponseLight(active) {
    const light = document.getElementById('response-light');
    if (active) {
        light.classList.add('active');
        // Rastgele gecikme ile söndür (gerçekçilik için)
        // Kullanıcı butondan elini çekince sönmeli aslında.
    } else {
        light.classList.remove('active');
    }
}

function presentTone(isActive) {
    // Görsel geri bildirim
    const btn = document.getElementById('present-tone-btn');
    if (isActive) {
        btn.style.backgroundColor = '#dc2626';
        btn.style.transform = 'translateY(2px)';
        const freq = FREQUENCIES[currentState.freqIndex];
        playTone(freq, currentState.db, currentState.ear);
    } else {
        btn.style.backgroundColor = '#ef4444';
        btn.style.transform = 'translateY(0)';
        showResponseLight(false); // Butondan elini çekince ışık söner
        stopTone();
    }
}


// --- KONTROLLER ---
function changeFreq(dir) {
    let newIndex = currentState.freqIndex + dir;
    if (newIndex >= 0 && newIndex < FREQUENCIES.length) {
        currentState.freqIndex = newIndex;
        updateScreen();
        drawAudiogram();
        if (odyoMode === 'masking-practice') updatePracticeTargetBanner();
    }
}

function changeDb(amount) {
    let newDb = currentState.db + amount;
    if (newDb >= MIN_DB && newDb <= MAX_DB) {
        currentState.db = newDb;
        updateScreen();
    }
}

function setEar(ear) {
    currentState.ear = ear;
    document.querySelectorAll('.ear-btn').forEach(b => b.classList.remove('active'));
    document.querySelector(`.ear-btn.${ear}`).classList.add('active');
    updateScreen();
    drawAudiogram();
    if (odyoMode === 'masking-practice') updatePracticeTargetBanner();
}

function setConduction(mode) {
    currentState.conduction = mode;
    document.getElementById('btn-air').classList.remove('active');
    document.getElementById('btn-bone').classList.remove('active');
    document.getElementById(`btn-${mode}`).classList.add('active');
    drawAudiogram();
    if (odyoMode === 'masking-practice') updatePracticeTargetBanner();
}

function updateScreen() {
    document.getElementById('screen-freq').innerText = FREQUENCIES[currentState.freqIndex] + " Hz";
    document.getElementById('screen-db').innerText = currentState.db + " dB";
}

// --- ODYOGRAM (CANVAS) ---
let canvas, ctx;
const MARGIN = 50;
let width, height;

function initCanvas() {
    canvas = document.getElementById('audiogramCanvas');
    if (!canvas) return;
    ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    width = rect.width;
    height = rect.height;

    drawAudiogram();
}

function getCanvasXY(freq, db) {
    const graphW = width - 2 * MARGIN;
    const graphH = height - 2 * MARGIN;
    const dbRange = MAX_DB - MIN_DB;
    const fIndex = FREQUENCIES.indexOf(freq);
    if (fIndex === -1) return null;
    const x = MARGIN + (fIndex / (FREQUENCIES.length - 1)) * graphW;
    const y = MARGIN + ((db - MIN_DB) / dbRange) * graphH;
    return { x, y };
}

function drawSingleAudiogramSymbol(x, y, ear, mode, color, masked) {
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.2;
    ctx.font = "bold 16px sans-serif";
    ctx.textAlign = "center";

    if (mode === 'air') {
        if (ear === 'right') {
            if (masked) {
                // Sağ Hava Maskeli: △ (üçgen)
                const r = 7;
                ctx.beginPath();
                ctx.moveTo(x, y - r);
                ctx.lineTo(x + r, y + r - 1);
                ctx.lineTo(x - r, y + r - 1);
                ctx.closePath();
                ctx.fillStyle = '#ffffff';
                ctx.fill();
                ctx.stroke();
            } else {
                // Sağ Hava Maskesiz: O
                ctx.beginPath();
                ctx.arc(x, y, 6, 0, 2 * Math.PI);
                ctx.stroke();
            }
        } else {
            if (masked) {
                // Sol Hava Maskeli: □ (kare)
                const s = 6;
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(x - s, y - s, s * 2, s * 2);
                ctx.strokeRect(x - s, y - s, s * 2, s * 2);
            } else {
                // Sol Hava Maskesiz: X
                const s = 5.5;
                ctx.beginPath();
                ctx.moveTo(x - s, y - s); ctx.lineTo(x + s, y + s);
                ctx.moveTo(x + s, y - s); ctx.lineTo(x - s, y + s);
                ctx.stroke();
            }
        }
    } else {
        // Kemik yolu
        if (ear === 'right') {
            ctx.fillText(masked ? '[' : '<', x - 3, y + 5);
        } else {
            ctx.fillText(masked ? ']' : '>', x + 3, y + 5);
        }
    }
}

function drawAudiogram() {
    if (!ctx) return;
    ctx.clearRect(0, 0, width, height);

    // Arkaplan
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, height);

    const graphW = width - 2 * MARGIN;
    const graphH = height - 2 * MARGIN;

    // Seçili frekans sütununu hafifçe vurgula
    const activeX = MARGIN + (currentState.freqIndex / (FREQUENCIES.length - 1)) * graphW;
    ctx.fillStyle = "rgba(59, 130, 246, 0.06)";
    ctx.fillRect(activeX - 18, MARGIN, 36, graphH);

    // IZGARA ÇİZİMİ
    ctx.beginPath();
    ctx.strokeStyle = "#e2e8f0";
    ctx.lineWidth = 1;

    // Frekanslar (Dikey Çizgiler)
    FREQUENCIES.forEach((f, i) => {
        const x = MARGIN + (i / (FREQUENCIES.length - 1)) * graphW;
        ctx.moveTo(x, MARGIN);
        ctx.lineTo(x, height - MARGIN);

        // Etiket
        ctx.fillStyle = (i === currentState.freqIndex) ? "#2563eb" : "#64748b";
        ctx.font = (i === currentState.freqIndex) ? "bold 12px sans-serif" : "12px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(f.toString(), x, MARGIN - 10);
    });

    // Desibeller (Yatay Çizgiler)
    const dbRange = MAX_DB - MIN_DB; // 120 - (-10) = 130
    for (let db = MIN_DB; db <= MAX_DB; db += 10) {
        const y = MARGIN + ((db - MIN_DB) / dbRange) * graphH;
        ctx.moveTo(MARGIN, y);
        ctx.lineTo(width - MARGIN, y);

        // Etiket
        ctx.fillStyle = "#64748b";
        ctx.font = "12px sans-serif";
        ctx.textAlign = "right";
        ctx.fillText(db.toString(), MARGIN - 10, y + 4);
    }
    ctx.stroke();

    if (odyoMode === 'masking-practice' && maskPracticeState.caseInfo) {
        drawMaskingPracticeAudiogram();
    } else {
        // Simülatör Modu: kullanıcının işaretlediği noktalar
        drawPoints(userPoints, userPointMeta, 'right', 'air', '#ef4444');
        drawPoints(userPoints, userPointMeta, 'left', 'air', '#3b82f6');
        drawPoints(userPoints, userPointMeta, 'right', 'bone', '#ef4444');
        drawPoints(userPoints, userPointMeta, 'left', 'bone', '#3b82f6');
    }
}

function drawPoints(pointsMap, metaMap, ear, mode, color) {
    const points = pointsMap[ear][mode];
    const keys = Object.keys(points).map(Number).sort((a, b) => a - b);

    if (keys.length === 0) return;

    // Çizgi
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;

    keys.forEach((freq, i) => {
        const pt = getCanvasXY(freq, points[freq]);
        if (!pt) return;
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
    });
    if (mode === 'bone') ctx.setLineDash([5, 5]);
    else ctx.setLineDash([]);

    ctx.stroke();
    ctx.setLineDash([]);

    // Semboller
    keys.forEach(freq => {
        const pt = getCanvasXY(freq, points[freq]);
        if (!pt) return;
        const isMasked = !!(metaMap && metaMap[ear] && metaMap[ear][mode] && metaMap[ear][mode][freq] && metaMap[ear][mode][freq].masked);
        drawSingleAudiogramSymbol(pt.x, pt.y, ear, mode, color, isMasked);
    });
}

function drawMaskingPracticeAudiogram() {
    const info = maskPracticeState.caseInfo;
    if (!info) return;

    // 1. Mevcut doğru temel eğrileri (baseline + düzeltilmiş değerler birleşik eğri olarak)
    const mergedPoints = {
        right: { air: { ...info.baselinePoints.right.air }, bone: { ...info.baselinePoints.right.bone } },
        left: { air: { ...info.baselinePoints.left.air }, bone: { ...info.baselinePoints.left.bone } }
    };
    const mergedMeta = {
        right: { air: {}, bone: {} },
        left: { air: {}, bone: {} }
    };

    // Kullanıcı düzeltmelerini birleştir
    info.faultyTargets.forEach(t => {
        const corr = maskPracticeState.corrections[t.id];
        if (corr) {
            mergedPoints[t.ear][t.mode][t.freq] = corr.db;
            mergedMeta[t.ear][t.mode][t.freq] = { masked: corr.masked };
        }
    });

    drawPoints(mergedPoints, mergedMeta, 'right', 'air', '#ef4444');
    drawPoints(mergedPoints, mergedMeta, 'left', 'air', '#3b82f6');
    drawPoints(mergedPoints, mergedMeta, 'right', 'bone', '#ef4444');
    drawPoints(mergedPoints, mergedMeta, 'left', 'bone', '#3b82f6');

    // 2. Hatalı önceki ölçümleri turuncu/amber (!) işaretiyle çiz
    info.faultyTargets.forEach((t, idx) => {
        const pt = getCanvasXY(t.freq, t.faultyDb);
        if (!pt) return;
        const corr = maskPracticeState.corrections[t.id];
        const isSelected = idx === maskPracticeState.selectedTargetIndex;

        ctx.save();
        // Seçili hedef çevresinde vurgu halkası
        if (isSelected) {
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 13, 0, 2 * Math.PI);
            ctx.strokeStyle = 'rgba(245, 158, 11, 0.55)';
            ctx.lineWidth = 2.5;
            ctx.setLineDash([3, 3]);
            ctx.stroke();
            ctx.setLineDash([]);
        }

        // Hatalı nokta (soluklaştırılmış eğer düzeltildiyse)
        ctx.globalAlpha = corr ? 0.42 : 0.95;
        drawSingleAudiogramSymbol(pt.x, pt.y, t.ear, t.mode, '#d97706', t.prevMasking);

        // Ünlem rozeti (!)
        ctx.fillStyle = '#f59e0b';
        ctx.beginPath();
        ctx.arc(pt.x + 9, pt.y - 9, 6.5, 0, 2 * Math.PI);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 9px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('!', pt.x + 9, pt.y - 6);

        // Küçük etiket
        if (!corr) {
            ctx.fillStyle = '#b45309';
            ctx.font = 'bold 10px sans-serif';
            ctx.textAlign = 'left';
            ctx.fillText(`Hatalı (${t.faultyDb})`, pt.x + 14, pt.y + 4);
        }
        ctx.restore();

        // Eğer kullanıcı bu hedefi düzelttiyse yeşil doğrulama noktası ekle
        if (corr) {
            const cpt = getCanvasXY(t.freq, corr.db);
            if (cpt) {
                ctx.save();
                ctx.beginPath();
                ctx.arc(cpt.x, cpt.y, 11, 0, 2 * Math.PI);
                ctx.strokeStyle = '#10b981';
                ctx.lineWidth = 2;
                ctx.stroke();
                ctx.restore();
            }
        }
    });
}

function markThreshold() {
    const freq = FREQUENCIES[currentState.freqIndex];
    const db = currentState.db;
    const ear = currentState.ear;
    const mode = currentState.conduction;

    if (odyoMode === 'masking-practice') {
        markPracticeThreshold(ear, mode, freq, db);
        return;
    }

    // Simülatör modu: veriyi kaydet
    userPoints[ear][mode][freq] = db;
    userPointMeta[ear][mode][freq] = {
        masked: currentState.masking,
        maskEar: currentState.maskEar,
        maskDb: currentState.maskDb,
        maskType: currentState.maskType
    };

    drawAudiogram();
}

function deletePoint() {
    const freq = FREQUENCIES[currentState.freqIndex];
    const ear = currentState.ear;
    const mode = currentState.conduction;

    if (odyoMode === 'masking-practice') {
        const info = maskPracticeState.caseInfo;
        if (!info) return;
        const target = info.faultyTargets.find(t => t.ear === ear && t.mode === mode && t.freq === freq);
        if (target && maskPracticeState.corrections[target.id]) {
            delete maskPracticeState.corrections[target.id];
            renderFaultyRecordsList();
            updatePracticeTargetBanner();
            drawAudiogram();
        }
        return;
    }

    if (userPoints[ear][mode][freq] !== undefined) {
        delete userPoints[ear][mode][freq];
        if (userPointMeta[ear][mode][freq]) delete userPointMeta[ear][mode][freq];
        drawAudiogram();
    }
}

// --- VAKA ÜRETİMİ (ÇOK ÇEŞİTLİ) ---
function generateRandomCase() {
    const r = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
    const pick = arr => arr[Math.floor(Math.random() * arr.length)];

    // Vaka tipleri
    const caseTypes = [
        // 0: PRESBİAKUZİ (Yaşa bağlı bilateral SNK, tiz kayıp)
        {
            name: 'Presbiakuzi',
            gen: () => {
                const b = r(5, 15);
                return {
                    right: { 125: b, 250: b, 500: b + r(0, 5), 1000: b + r(5, 15), 2000: b + r(15, 25), 4000: b + r(30, 50), 8000: b + r(40, 60) },
                    left: { 125: b, 250: b + r(0, 5), 500: b + r(0, 10), 1000: b + r(5, 15), 2000: b + r(15, 30), 4000: b + r(35, 55), 8000: b + r(45, 65) },
                    gapRight: 0, gapLeft: 0
                };
            },
            ages: [55, 85],
            genders: ['Erkek', 'Kadın'],
            anamnez: [
                'Son birkaç yıldır her iki kulakta da yavaş ilerleyen işitme kaybı. Televizyon sesini açmak zorunda kalıyor. Tinnitus mevcut.',
                'Yakınları duyma problemi olduğunu söylüyor. Özellikle kalabalık ortamlarda konuşmaları anlamakta güçlük çekiyor.',
                'Uzun süredir ilerleyici bilateral işitme kaybı. Yüksek frekanslı sesleri (kuş sesi, zil) duymakta zorluk.',
                'Emekli. Çevresindekiler yüksek sesle konuşmak zorunda kalıyor. Sağ kulak soldan biraz daha kötü.'
            ]
        },
        // 1: İLETİM TİPİ (Unilateral veya bilateral, air-bone gap var)
        {
            name: 'İletim Tipi Kayıp',
            gen: () => {
                const gap = r(20, 40);
                const boneBase = r(0, 10);
                const side = pick(['right', 'left', 'both']);
                const makeAir = () => ({ 125: boneBase + gap + r(-5, 5), 250: boneBase + gap + r(-5, 5), 500: boneBase + gap + r(-5, 5), 1000: boneBase + gap + r(-5, 10), 2000: boneBase + gap + r(-5, 10), 4000: boneBase + gap + r(-5, 5), 8000: boneBase + gap + r(-5, 10) });
                const makeNormal = () => ({ 125: boneBase + r(0, 5), 250: boneBase + r(0, 5), 500: boneBase + r(0, 10), 1000: boneBase + r(0, 10), 2000: boneBase + r(0, 10), 4000: boneBase + r(0, 15), 8000: boneBase + r(0, 15) });
                return {
                    right: (side === 'right' || side === 'both') ? makeAir() : makeNormal(),
                    left: (side === 'left' || side === 'both') ? makeAir() : makeNormal(),
                    gapRight: (side === 'right' || side === 'both') ? gap : 0,
                    gapLeft: (side === 'left' || side === 'both') ? gap : 0
                };
            },
            ages: [15, 55],
            genders: ['Erkek', 'Kadın', 'Çocuk'],
            anamnez: [
                'Kulakta dolgunluk hissi ve tıkanıklık var. Kendi sesini içerden duyuyor. Son birkaç haftadır ÜSYE geçirdi.',
                'Kulak ağrısı ve akıntı şikayetiyle geliyor. İşitme azalmış. Otoskopide TM perforasyonu şüphesi.',
                'Tekrarlayan orta kulak enfeksiyonları öyküsü. Kronik otitis media tanısı almış. Kulak dolgunluğu mevcut.',
                'Yüzme sonrası kulakta su kaçması ve sonrasında işitme kaybı. Kulak ağrısı yok ama tıkalı hissediyor.'
            ]
        },
        // 2: MİKST TİP
        {
            name: 'Mikst Tip Kayıp',
            gen: () => {
                const boneBase = r(15, 35);
                const gap = r(15, 25);
                return {
                    right: { 125: boneBase + gap + r(0, 5), 250: boneBase + gap + r(0, 5), 500: boneBase + gap + r(0, 10), 1000: boneBase + gap + r(0, 10), 2000: boneBase + gap + r(5, 15), 4000: boneBase + gap + r(10, 20), 8000: boneBase + gap + r(10, 25) },
                    left: { 125: boneBase + gap + r(-5, 5), 250: boneBase + gap + r(-5, 5), 500: boneBase + gap + r(0, 5), 1000: boneBase + gap + r(0, 10), 2000: boneBase + gap + r(5, 10), 4000: boneBase + gap + r(5, 15), 8000: boneBase + gap + r(10, 20) },
                    gapRight: gap, gapLeft: gap
                };
            },
            ages: [30, 70],
            genders: ['Erkek', 'Kadın'],
            anamnez: [
                'Hem iletim hem de sensörinöral komponenti olan işitme kaybı. Kronik orta kulak sorunu var, buna ek olarak iç kulak hasarı da eklenmiş.',
                'Otoskleroz operasyonu geçirmiş ama işitme tam düzelmemiş. Hala duyma güçlüğü devam ediyor.',
                'Uzun süredir devam eden kronik otit zemininde, yaşa bağlı iç kulak kaybı da eklenmiş. İşitme cihazı kullanıyor ama yetersiz buluyor.',
                'Kulak cerrahisi öyküsü mevcut. Ameliyat sonrası işitme kısmen düzelmiş ama tizlerde kayıp devam ediyor.'
            ]
        },
        // 3: TEK TARAFLI SNK (Ani İşitme Kaybı)
        {
            name: 'Tek Taraflı SNK',
            gen: () => {
                const b = r(0, 10);
                const loss = r(30, 70);
                const side = pick(['right', 'left']);
                const normal = { 125: b, 250: b + r(0, 5), 500: b + r(0, 5), 1000: b + r(0, 5), 2000: b + r(0, 10), 4000: b + r(0, 10), 8000: b + r(0, 15) };
                const bad = { 125: loss + r(-10, 0), 250: loss + r(-10, 5), 500: loss + r(-5, 10), 1000: loss + r(-5, 10), 2000: loss + r(0, 15), 4000: loss + r(5, 20), 8000: loss + r(5, 25) };
                return {
                    right: side === 'right' ? bad : normal,
                    left: side === 'left' ? bad : normal,
                    gapRight: 0, gapLeft: 0
                };
            },
            ages: [25, 60],
            genders: ['Erkek', 'Kadın'],
            anamnez: [
                'Sabah uyandığında bir kulağında aniden işitme kaybı fark etmiş. Şiddetli tinnitus ve baş dönmesi eşlik ediyor.',
                'Bir gün önce aniden tek kulakta işitme azalması başlamış. Kulak dolgunluğu ve çınlama mevcut. ÜSYE öyküsü yok.',
                'Stres altında çalışırken bir anda sağ/sol kulağında ses kesilmiş. Tinnitus şiddetli. Acil servise başvurmuş.',
                'Telefonda konuşurken bir kulaktan hiç duymadığını fark etmiş. Baş dönmesi ve bulantı eşlik ediyor.'
            ]
        },
        // 4: GÜRÜLTÜYE BAĞLI (Noise-Induced, 4kHz notch)
        {
            name: 'Gürültüye Bağlı Kayıp',
            gen: () => {
                const b = r(5, 15);
                const notch = r(45, 70);
                return {
                    right: { 125: b, 250: b + r(0, 5), 500: b + r(0, 5), 1000: b + r(0, 10), 2000: b + r(5, 15), 4000: notch, 8000: notch - r(10, 20) },
                    left: { 125: b, 250: b + r(0, 5), 500: b + r(0, 5), 1000: b + r(0, 10), 2000: b + r(5, 15), 4000: notch + r(-5, 5), 8000: notch - r(10, 20) },
                    gapRight: 0, gapLeft: 0
                };
            },
            ages: [30, 55],
            genders: ['Erkek'],
            anamnez: [
                'Fabrikada 15 yıldır çalışıyor. Kulaklık kullanmıyor. Son yıllarda konuşmaları anlamakta güçlük ve sürekli çınlama var.',
                'Askerlik sonrası silah sesi nedeniyle işitme kaybı başlamış. Bilateral tinnitus mevcut. Gürültülü ortamlarda iletişim kuramıyor.',
                'İnşaat işçisi. Ağır makine başında yıllarca çalışmış. Kulak koruyucu kullanmamış. Çınlama ve tiz sesleri duymama şikayeti.',
                'DJ olarak 10 yıldır çalışıyor. Yüksek desibelde müzik dinleme öyküsü. Kulaklarda sürekli uğultu ve konuşma anlamada zorluk.'
            ]
        },
        // 5: NORMAL İŞİTME (Tinnitus veya APD şüphesi)
        {
            name: 'Normal İşitme',
            gen: () => {
                const b = r(0, 10);
                return {
                    right: { 125: b + r(0, 5), 250: b + r(0, 5), 500: b + r(0, 5), 1000: b + r(0, 5), 2000: b + r(0, 10), 4000: b + r(0, 10), 8000: b + r(0, 15) },
                    left: { 125: b + r(0, 5), 250: b + r(0, 5), 500: b + r(0, 5), 1000: b + r(0, 5), 2000: b + r(0, 10), 4000: b + r(0, 10), 8000: b + r(0, 15) },
                    gapRight: 0, gapLeft: 0
                };
            },
            ages: [18, 35],
            genders: ['Erkek', 'Kadın'],
            anamnez: [
                'Tinnitus şikayetiyle başvuruyor. Duyma ile ilgili belirgin bir şikayeti yok ama çınlama rahatsız edici seviyelerde.',
                'Gürültülü ortamlarda konuşmaları anlamakta güçlük çekiyor ama sessiz ortamda sorunu yok. İşitsel işlemleme bozukluğu şüphesi.',
                'Ara sıra kulakta dolgunluk ve uğultu hissediyor. Stres dönemlerinde artıyor. Net bir işitme kaybı tariflemiyor.',
                'Rutin check-up için geldi. İşitme ile ilgili spesifik bir şikayeti yok. Kulak burun boğaz muayenesinden yönlendirilmiş.'
            ]
        }
    ];

    // Rastgele vaka tipi seç
    const caseType = pick(caseTypes);
    const generated = caseType.gen();

    const caseData = {
        right: generated.right,
        left: generated.left,
        boneRight: {},
        boneLeft: {}
    };

    // Kemik yolu hesapla
    [500, 1000, 2000, 4000].forEach(f => {
        const gapR = generated.gapRight || 0;
        caseData.boneRight[f] = Math.max(0, caseData.right[f] - gapR - r(0, 5));

        const gapL = generated.gapLeft || 0;
        caseData.boneLeft[f] = Math.max(0, caseData.left[f] - gapL - r(0, 5));
    });

    // dB değerlerini 5'in katına yuvarla
    ['right', 'left', 'boneRight', 'boneLeft'].forEach(key => {
        Object.keys(caseData[key]).forEach(f => {
            caseData[key][f] = Math.round(caseData[key][f] / 5) * 5;
        });
    });

    currentCase = caseData;

    // Hasta bilgileri
    const age = r(caseType.ages[0], caseType.ages[1]);
    const gender = pick(caseType.genders);
    const anamnez = pick(caseType.anamnez);

    const isimlerErkek = ['Ahmet Y.', 'Mehmet K.', 'Ali D.', 'Hasan T.', 'Mustafa B.', 'İbrahim S.', 'Kemal Ö.', 'Osman A.', 'Yusuf E.', 'Emre G.'];
    const isimlerKadin = ['Ayşe K.', 'Fatma D.', 'Zeynep B.', 'Elif S.', 'Merve T.', 'Hatice Y.', 'Esra A.', 'Büşra E.', 'Selin M.', 'Derya Ö.'];
    const isimlerCocuk = ['Efe Y.', 'Yağız K.', 'Beren S.', 'Defne A.', 'Mert T.', 'Ada B.'];

    let patientName;
    if (gender === 'Çocuk') {
        patientName = pick(isimlerCocuk);
    } else if (gender === 'Kadın') {
        patientName = pick(isimlerKadin);
    } else {
        patientName = pick(isimlerErkek);
    }

    // UI Güncelle
    document.getElementById('patient-name').innerText = patientName;
    document.getElementById('patient-age').innerText = age;
    document.getElementById('patient-gender').innerText = gender;
    document.getElementById('patient-anamnesis').innerText = anamnez;
}

function newCase(skipConfirm = false) {
    if (!skipConfirm && !confirm('Mevcut vakayı bırakıp yeni bir vaka yüklenecek. Emin misiniz?')) return;

    // Tüm verileri sıfırla
    userPoints = {
        right: { air: {}, bone: {} },
        left: { air: {}, bone: {} }
    };
    userPointMeta = {
        right: { air: {}, bone: {} },
        left: { air: {}, bone: {} }
    };
    score = 100;
    usedHint = false;
    resetDeviceControls();

    document.getElementById('odyo-report-area').value = '';
    document.getElementById('hint-box').style.display = 'none';
    document.getElementById('report-modal').style.display = 'none';

    // Yeni vaka üret
    generateRandomCase();
    updateScreen();
    drawAudiogram();
}

function resetDeviceControls() {
    currentState.freqIndex = 3;
    currentState.db = 30;
    currentState.ear = 'right';
    currentState.conduction = 'air';
    currentState.masking = false;
    currentState.maskDb = 0;
    currentState.maskEar = 'left';
    currentState.maskType = 'NBN';
    maskingLog = [];

    document.getElementById('masking-toggle').checked = false;
    document.getElementById('masking-controls').classList.remove('show');
    document.getElementById('mask-db-display').innerText = '0 dB';
    const maskTypeSel = document.getElementById('mask-type');
    if (maskTypeSel) maskTypeSel.value = 'NBN';
    document.getElementById('plateau-log').innerHTML = '<span style="color:#64748b;">Henüz veri yok</span>';
    document.getElementById('plateau-status').innerText = '—';
    document.getElementById('plateau-status').style.color = '#64748b';
    document.getElementById('overmasking-warning').style.display = 'none';
    setMaskEar('left');

    document.querySelectorAll('.ear-btn').forEach(b => b.classList.remove('active'));
    document.querySelector('.ear-btn.right').classList.add('active');
    document.getElementById('btn-air').classList.add('active');
    document.getElementById('btn-bone').classList.remove('active');
}

function getHint() {
    const box = document.getElementById('hint-box');
    if (odyoMode === 'masking-practice' && maskPracticeState.caseInfo) {
        if (usedHint) return;
        usedHint = true;
        box.style.display = 'block';
        const target = maskPracticeState.caseInfo.faultyTargets[maskPracticeState.selectedTargetIndex] || maskPracticeState.caseInfo.faultyTargets[0];
        const nonTestLabel = target.recommendedMaskEar === 'right' ? 'Sağ (R)' : 'Sol (L)';
        const iaVal = target.mode === 'bone' ? 0 : 40;
        const nonTestAir = currentCase[target.recommendedMaskEar][target.freq];
        box.innerText = `İpucu: ${target.freq} Hz ${target.mode === 'bone' ? 'kemik' : 'hava'} testinde IA = ${iaVal} dB'dir. Maske daima test edilmeyen ${nonTestLabel} kulağa (hava eşiği ${nonTestAir} dB) verilmeli ve overmasking sınırı aşılmamalıdır.`;
        return;
    }

    if (usedHint) return;
    score -= 10;
    usedHint = true;

    box.style.display = 'block';

    // Dinamik vaka ipucu
    const rightAvg = (currentCase.right[500] + currentCase.right[1000] + currentCase.right[2000]) / 3;
    const leftAvg = (currentCase.left[500] + currentCase.left[1000] + currentCase.left[2000]) / 3;
    let msg = "Hastanın eşiklerini dikkatlice kontrol edin.";
    if (Math.abs(rightAvg - leftAvg) >= 25) {
        msg = "Kulaklar arasında belirgin asimetri var; kros işitmeye karşı maskelemeyi unutmayın.";
    } else if ((currentCase.right[500] - (currentCase.boneRight[500] || 0)) >= 15 || (currentCase.left[500] - (currentCase.boneLeft[500] || 0)) >= 15) {
        msg = "Hava-kemik yolu açıklığı (ABG) mevcut. Kemik yolunda maskeleme gerekebilir.";
    } else if (currentCase.right[4000] >= 40 || currentCase.left[4000] >= 40) {
        msg = "Hastanın tiz frekanslarda (yüksek frekanslarda) işitme kaybı olduğu görülüyor.";
    }
    box.innerText = msg;
}

function finishTest() {
    let checkScore = 100;
    if (usedHint) checkScore -= 10;

    let totalError = 0;
    let checkedCount = 0;
    let missingCritical = false;

    // Zorunlu Frekanslar
    const criticalAir = [125, 250, 500, 1000, 2000, 4000, 8000];
    const criticalBone = [500, 1000, 2000, 4000];

    // Doğruluk Kontrolü
    ['right', 'left'].forEach(ear => {
        criticalAir.forEach(freq => {
            const userVal = userPoints[ear].air[freq];
            const realVal = currentCase[ear][freq];

            if (userVal === undefined) {
                missingCritical = true;
            } else {
                const diff = Math.abs(userVal - realVal);
                if (diff > 5) {
                    totalError += (diff - 5);
                }
                checkedCount++;
            }
        });
    });

    // Kemik Yolu Kontrolü
    ['right', 'left'].forEach(ear => {
        criticalBone.forEach(freq => {
            const userVal = userPoints[ear].bone[freq];
            const realVal = (ear === 'right') ? currentCase.boneRight[freq] : currentCase.boneLeft[freq];

            if (realVal !== undefined) {
                if (userVal === undefined) {
                    missingCritical = true;
                } else {
                    const diff = Math.abs(userVal - realVal);
                    if (diff > 5) {
                        totalError += (diff - 5);
                    }
                    checkedCount++;
                }
            }
        });
    });

    if (missingCritical) {
        alert("Eksik frekanslar var! \nHava: 125-8000Hz\nKemik: 500-4000Hz\nTüm zorunlu frekanslara bakmalısın.");
        return;
    }

    // Rapor kontrol
    const reportText = document.getElementById('odyo-report-area').value.trim();
    if (!reportText) {
        alert('Lütfen sonuç raporunu yazınız! Odyogramı yorumlayıp tanınızı belirtmelisiniz.');
        return;
    }

    // Eşik Puan Kırma
    checkScore -= totalError;

    // MASKELEME PUANLAMASI
    const maskResult = evaluateMaskingScore();
    checkScore += maskResult.score; // score negatif gelecek

    if (checkScore < 0) checkScore = 0;
    if (checkScore > 100) checkScore = 100;

    // Maskeleme geri bildirim HTML
    let maskFeedbackHtml = '';
    if (maskResult.needed > 0) {
        maskFeedbackHtml = `
            <hr style="border-color:#334155; margin:15px 0;">
            <h4 style="color:#f59e0b; margin-bottom:8px;"><i class="fas fa-mask"></i> Maskeleme Değerlendirmesi</h4>
            <div style="background:rgba(0,0,0,0.3); padding:12px; border-radius:8px; font-size:0.9rem;">
                <p style="margin:0 0 8px 0; color:#94a3b8;">Maskeleme gereken frekans sayısı: <strong style="color:white;">${maskResult.needed}</strong></p>
                ${maskResult.feedback.length > 0 ? maskResult.feedback.map(f => `<div style="color:#e2e8f0; margin-bottom:4px; font-size:0.85rem;">${f}</div>`).join('') : '<div style="color:#10b981;">✅ Maskeleme doğru uygulandı!</div>'}
                <p style="margin:8px 0 0 0; color:${maskResult.score < 0 ? '#ef4444' : '#10b981'}; font-weight:bold;">Maskeleme Puanı: ${maskResult.score}</p>
            </div>
        `;
    } else {
        maskFeedbackHtml = `
            <hr style="border-color:#334155; margin:15px 0;">
            <div style="background:rgba(16,185,129,0.1); padding:10px; border-radius:8px;">
                <span style="color:#10b981; font-size:0.9rem;"><i class="fas fa-check"></i> Bu vakada maskeleme gerekmiyordu.</span>
            </div>
        `;
    }

    // Sonuç Göster
    const modal = document.getElementById('report-modal');
    const secBtn = document.getElementById('modal-secondary-btn');
    const priBtn = document.getElementById('modal-primary-btn');
    if (secBtn) secBtn.style.display = 'inline-block';
    if (priBtn) priBtn.innerText = 'Yeni Vaka';
    modal.style.display = 'block';

    const escapedReport = reportText
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');

    document.getElementById('ai-evaluation-result').innerHTML = `
        <h3><i class="fas fa-trophy"></i> Puanın: ${checkScore}</h3>
        <p>Eşik Hata Payı: ${totalError} dB${usedHint ? ' | İpucu kullanıldı (-10)' : ''}</p>
        <p>${checkScore > 80 ? "Harika iş çıkardın! Tanı doğruya çok yakın." : checkScore > 50 ? "İyi bir başlangıç, ama bazı alanlarda iyileştirme gerekiyor." : "Biraz daha pratik yapmalısın. Eşiklerde ve maskelemede sapmalar var."}</p>
        ${maskFeedbackHtml}
        <hr style="border-color:#334155; margin:15px 0;">
        <h4 style="color:#94a3b8; margin-bottom:8px;"><i class="fas fa-file-medical"></i> Raporunuz</h4>
        <p style="color:#e2e8f0; background:rgba(0,0,0,0.3); padding:12px; border-radius:8px; line-height:1.6;">${escapedReport}</p>
    `;
}

// Maskeleme
function toggleMasking() {
    const isChecked = document.getElementById('masking-toggle').checked;
    currentState.masking = isChecked;
    const controls = document.getElementById('masking-controls');
    if (isChecked) {
        controls.classList.add('show');
        // Otomatik olarak karşı kulağı seç
        const autoMaskEar = currentState.ear === 'right' ? 'left' : 'right';
        setMaskEar(autoMaskEar);
    } else {
        controls.classList.remove('show');
        document.getElementById('overmasking-warning').style.display = 'none';
    }
}

function changeMaskDb(amount) {
    currentState.maskDb += amount;
    if (currentState.maskDb < 0) currentState.maskDb = 0;
    if (currentState.maskDb > 120) currentState.maskDb = 120;
    document.getElementById('mask-db-display').innerText = currentState.maskDb + " dB";
}

function changeMaskType() {
    const sel = document.getElementById('mask-type');
    if (sel) currentState.maskType = sel.value;
}

function clearPlateauLog() {
    maskingLog = [];
    updatePlateauLog();
}

function closeReportModal() {
    document.getElementById('report-modal').style.display = 'none';
}

function handleModalPrimaryAction() {
    if (odyoMode === 'masking-practice') {
        newMaskingPracticeCase(false);
    } else {
        newCase(true);
    }
}

// =======================================================
// MASKELEME PRATİĞİ (HATALI MASKELEMEYİ DÜZELTME MODU)
// =======================================================

const MASK_ERROR_LABELS = {
    unmasked: 'Maskeleme Yapılmamış (Gölge Eğrisi)',
    undermasking: 'Yetersiz Maskeleme (Undermasking)',
    overmasking: 'Aşırı Maskeleme (Overmasking)',
    wrong_ear: 'Yanlış Kulağa Maskeleme'
};

function loadMaskPracticeStats() {
    try {
        const raw = localStorage.getItem('odyoMaskStats');
        if (raw) {
            const parsed = JSON.parse(raw);
            if (typeof parsed.solved === 'number') {
                maskPracticeState.stats = parsed;
            }
        }
    } catch (e) { }
    updateMaskStatsUI();
}

function saveMaskPracticeStats() {
    try {
        localStorage.setItem('odyoMaskStats', JSON.stringify(maskPracticeState.stats));
    } catch (e) { }
    updateMaskStatsUI();
}

function updateMaskStatsUI() {
    const pill = document.getElementById('mask-stats-pill');
    if (!pill) return;
    const { solved, correct, streak } = maskPracticeState.stats;
    pill.innerHTML = `<i class="fas fa-check-double"></i> Çözülen: ${solved} • Doğru: ${correct} • Seri: ${streak}`;
}

function switchOdyoMode(mode) {
    if (odyoMode === mode) return;
    odyoMode = mode;

    const tabSim = document.getElementById('mode-tab-sim');
    const tabMask = document.getElementById('mode-tab-mask');
    const toolbar = document.getElementById('mask-practice-toolbar');
    const practicePanel = document.getElementById('mask-practice-panel');
    const simReportCard = document.getElementById('sim-report-card');
    const simButtons = document.getElementById('sim-action-buttons');
    const maskButtons = document.getElementById('mask-action-buttons');
    const caseBadge = document.getElementById('practice-case-badge');
    const legendFaulty = document.getElementById('legend-faulty');
    const targetBanner = document.getElementById('practice-target-banner');
    const markBtn = document.getElementById('mark-threshold-btn');
    const delBtn = document.getElementById('delete-point-btn');

    document.getElementById('report-modal').style.display = 'none';
    document.getElementById('hint-box').style.display = 'none';
    usedHint = false;

    if (mode === 'masking-practice') {
        tabSim.classList.remove('active');
        tabMask.classList.add('mask-active');
        toolbar.classList.add('show');
        practicePanel.classList.add('show');
        simReportCard.style.display = 'none';
        simButtons.style.display = 'none';
        maskButtons.style.display = 'flex';
        caseBadge.style.display = 'block';
        legendFaulty.style.display = 'inline';
        targetBanner.classList.add('show');
        markBtn.innerHTML = '<i class="fas fa-check"></i> Düzeltilmiş Eşiği İşaretle (Boşluk)';
        delBtn.innerHTML = '<i class="fas fa-undo"></i> Düzeltmeyi Geri Al';

        newMaskingPracticeCase(false);
    } else {
        tabSim.classList.add('active');
        tabMask.classList.remove('mask-active');
        toolbar.classList.remove('show');
        practicePanel.classList.remove('show');
        simReportCard.style.display = 'block';
        simButtons.style.display = 'flex';
        maskButtons.style.display = 'none';
        caseBadge.style.display = 'none';
        legendFaulty.style.display = 'none';
        targetBanner.classList.remove('show');
        markBtn.innerHTML = '<i class="fas fa-map-marker-alt"></i> Eşik İşaretle (Boşluk Tuşu)';
        delBtn.innerHTML = '<i class="fas fa-trash"></i> Son Noktayı Sil';

        newCase(true);
    }
}

function changeMaskDifficulty() {
    const sel = document.getElementById('mask-difficulty');
    maskPracticeState.difficulty = sel ? sel.value : 'all';
    newMaskingPracticeCase(false);
}

function computeSafeMaskBounds(caseData, ear, mode, freq) {
    const nonTestEar = ear === 'right' ? 'left' : 'right';
    const IA = (mode === 'bone') ? 0 : 40;
    const testThresh = (mode === 'bone')
        ? (ear === 'right' ? caseData.boneRight[freq] : caseData.boneLeft[freq])
        : caseData[ear][freq];
    const testBone = (ear === 'right' ? caseData.boneRight[freq] : caseData.boneLeft[freq]);
    const nonTestAir = caseData[nonTestEar][freq];
    const nonTestBone = (nonTestEar === 'right' ? caseData.boneRight[freq] : caseData.boneLeft[freq]);

    // Effective masking formula consistent with evaluatePatientPhysics
    const exactMin = nonTestAir + (testThresh - IA - nonTestBone);
    const minSafeMask = Math.max(nonTestAir + 5, Math.ceil((exactMin + 5) / 5) * 5);
    const maxSafeMask = testBone + 35; // < testBone + 40

    return { minSafeMask, maxSafeMask, recommendedMaskEar: nonTestEar, trueDb: testThresh };
}

function buildMaskingPracticeCase(difficultyFilter) {
    const r5 = (min, max) => {
        const steps = Math.floor((max - min) / 5);
        return min + Math.floor(Math.random() * (steps + 1)) * 5;
    };
    const pick = arr => arr[Math.floor(Math.random() * arr.length)];

    const templates = [
        // 1. MASKESİZ - Tek taraflı ileri SNK (Hava yolu gölge eğrisi)
        {
            errorType: 'unmasked',
            difficulty: 'easy',
            difficultyLabel: 'Kolay',
            title: 'Tek Taraflı İleri SNK — Hava Yolu Gölge Eğrisi',
            build: () => {
                const testEar = pick(['right', 'left']);
                const nonTestEar = testEar === 'right' ? 'left' : 'right';
                const normalBase = r5(5, 10);
                const lossBase = r5(65, 80);

                const normalAir = { 125: normalBase, 250: normalBase, 500: normalBase + 5, 1000: normalBase, 2000: normalBase + 5, 4000: normalBase + 10, 8000: normalBase + 10 };
                const lossAir = { 125: lossBase - 5, 250: lossBase, 500: lossBase, 1000: lossBase + 5, 2000: lossBase + 5, 4000: lossBase + 10, 8000: lossBase + 10 };
                const normalBone = { 500: normalBase, 1000: normalBase, 2000: normalBase, 4000: normalBase + 5 };
                const lossBone = { 500: lossBase, 1000: lossBase + 5, 2000: lossBase + 5, 4000: lossBase + 10 };

                const caseData = {
                    right: testEar === 'right' ? lossAir : normalAir,
                    left: testEar === 'left' ? lossAir : normalAir,
                    boneRight: testEar === 'right' ? lossBone : normalBone,
                    boneLeft: testEar === 'left' ? lossBone : normalBone
                };

                const targetFreqs = [1000, 2000];
                const targets = targetFreqs.map(freq => {
                    const phys = evaluatePatientPhysics(caseData, testEar, 'air', freq, 0, false, nonTestEar, 0, 'NBN');
                    const bounds = computeSafeMaskBounds(caseData, testEar, 'air', freq);
                    return {
                        id: `${testEar}-air-${freq}`,
                        ear: testEar,
                        mode: 'air',
                        freq,
                        faultyDb: phys.apparentThreshold,
                        prevMasking: false,
                        prevMaskEar: null,
                        prevMaskDb: 0,
                        prevMaskType: 'NBN',
                        prevNote: 'Maskesiz ölçüldü (0 dB)',
                        ...bounds
                    };
                });

                const anamnez = `${testEar === 'left' ? 'Sol' : 'Sağ'} kulağında ani başlayan ileri derecede işitme kaybı ve çınlama şikayeti mevcut. Önceki ölçümde ${testEar === 'left' ? 'sol' : 'sağ'} hava yolu eşikleri şüpheli derecede düz bir gölge eğrisi şeklinde kaydedilmiş.`;
                const explanation = `Hava yolu iletiminde kulaklar arası zayıflatma (IA) 40 dB'dir. Test edilen ${testEar === 'left' ? 'sol' : 'sağ'} kulak ile karşı kulak kemik eşiği arasında ≥ 40 dB fark olduğu için maskeleme yapılmadığında ses karşı kulağa geçerek (~${targets[0].faultyDb} dB'de) sahte gölge eğrisi oluşturmuştur.`;

                return { caseData, targets, anamnez, explanation };
            }
        },

        // 2. MASKESİZ - Kemik Yolu İletim Taklidi (Yalancı ABG)
        {
            errorType: 'unmasked',
            difficulty: 'easy',
            difficultyLabel: 'Kolay',
            title: 'Asimetrik SNK — Kemik Yolunda Yalancı Hava-Kemik Aralığı',
            build: () => {
                const testEar = pick(['right', 'left']);
                const nonTestEar = testEar === 'right' ? 'left' : 'right';
                const goodBase = r5(5, 10);
                const badBase = r5(35, 50);

                const goodAir = { 125: goodBase, 250: goodBase, 500: goodBase, 1000: goodBase + 5, 2000: goodBase + 5, 4000: goodBase + 10, 8000: goodBase + 10 };
                const badAir = { 125: badBase - 5, 250: badBase, 500: badBase, 1000: badBase + 5, 2000: badBase + 10, 4000: badBase + 10, 8000: badBase + 15 };
                const goodBone = { 500: goodBase, 1000: goodBase, 2000: goodBase, 4000: goodBase + 5 };
                const badBone = { 500: badBase, 1000: badBase + 5, 2000: badBase + 10, 4000: badBase + 10 };

                const caseData = {
                    right: testEar === 'right' ? badAir : goodAir,
                    left: testEar === 'left' ? badAir : goodAir,
                    boneRight: testEar === 'right' ? badBone : goodBone,
                    boneLeft: testEar === 'left' ? badBone : goodBone
                };

                const targetFreqs = [500, 1000];
                const targets = targetFreqs.map(freq => {
                    const phys = evaluatePatientPhysics(caseData, testEar, 'bone', freq, 0, false, nonTestEar, 0, 'NBN');
                    const bounds = computeSafeMaskBounds(caseData, testEar, 'bone', freq);
                    return {
                        id: `${testEar}-bone-${freq}`,
                        ear: testEar,
                        mode: 'bone',
                        freq,
                        faultyDb: phys.apparentThreshold,
                        prevMasking: false,
                        prevMaskEar: null,
                        prevMaskDb: 0,
                        prevMaskType: 'NBN',
                        prevNote: 'Maskesiz ölçüldü (0 dB)',
                        ...bounds
                    };
                });

                const anamnez = `${testEar === 'left' ? 'Sol' : 'Sağ'} kulakta işitme azlığı. Hava yolunda orta derecede kayıp olmasına rağmen önceki kayıtta kemik yolu neredeyse normal çıkarak yalancı iletim tipi kayıp izlenimi verilmiş.`;
                const explanation = `Kemik yolunda IA = 0 dB kabul edilir. Karşı kulak kemik eşiği daha iyi olduğu için maskesiz kemik ölçümünde titreşim doğrudan sağlam olan ${nonTestEar === 'left' ? 'sol' : 'sağ'} kokleayı uyarmıştır. Doğru maskeleme ile gerçek kemik eşiğinin hava eşiğiyle örtüştüğü (SNK) görülür.`;

                return { caseData, targets, anamnez, explanation };
            }
        },

        // 3. YETERSİZ MASKELEME (UNDERMASKING) - Karşı kulakta iletim/mikst eşik varken düşük maske
        {
            errorType: 'undermasking',
            difficulty: 'medium',
            difficultyLabel: 'Orta',
            title: 'Karşı Kulakta İletim Kaybı Varken Yetersiz Maskeleme',
            build: () => {
                const testEar = pick(['right', 'left']);
                const nonTestEar = testEar === 'right' ? 'left' : 'right';

                // Karşı kulakta 15-20 dB hafif ABG (hava 25-30, kemik 10) -> safe window yeterince geniş kalır!
                const ntBone = 10;
                const ntGap = pick([15, 20]);
                const ntAirVal = ntBone + ntGap; // 25 veya 30 dB
                const tBoneVal = r5(35, 45);
                const tAirVal = tBoneVal + r5(15, 25); // Mikst kayıp (50-70 dB)

                const ntAir = { 125: ntAirVal, 250: ntAirVal, 500: ntAirVal, 1000: ntAirVal, 2000: ntAirVal, 4000: ntAirVal + 5, 8000: ntAirVal + 5 };
                const ntBoneObj = { 500: ntBone, 1000: ntBone, 2000: ntBone, 4000: ntBone + 5 };
                const tAir = { 125: tAirVal - 5, 250: tAirVal, 500: tAirVal, 1000: tAirVal, 2000: tAirVal + 5, 4000: tAirVal + 5, 8000: tAirVal + 10 };
                const tBoneObj = { 500: tBoneVal, 1000: tBoneVal, 2000: tBoneVal + 5, 4000: tBoneVal + 5 };

                const caseData = {
                    right: testEar === 'right' ? tAir : ntAir,
                    left: testEar === 'left' ? tAir : ntAir,
                    boneRight: testEar === 'right' ? tBoneObj : ntBoneObj,
                    boneLeft: testEar === 'left' ? tBoneObj : ntBoneObj
                };

                const targetFreqs = [1000, 2000];
                const targets = targetFreqs.map(freq => {
                    // Önceki klinisyen karşı kulağın hava eşiği kadar veya +5 dB maske vermiş (yetersiz!)
                    const prevMaskDb = ntAir[freq];
                    const phys = evaluatePatientPhysics(caseData, testEar, 'bone', freq, 0, true, nonTestEar, prevMaskDb, 'NBN');
                    const bounds = computeSafeMaskBounds(caseData, testEar, 'bone', freq);
                    return {
                        id: `${testEar}-bone-${freq}`,
                        ear: testEar,
                        mode: 'bone',
                        freq,
                        faultyDb: phys.apparentThreshold,
                        prevMasking: true,
                        prevMaskEar: nonTestEar,
                        prevMaskDb,
                        prevMaskType: 'NBN',
                        prevNote: `${nonTestEar === 'right' ? 'Sağ' : 'Sol'} kulağa ${prevMaskDb} dB NBN (Yetersiz!)`,
                        ...bounds
                    };
                });

                const ntLabel = nonTestEar === 'right' ? 'Sağ' : 'Sol';
                const anamnez = `Bilateral orta kulak sorunu öyküsü olan hastada ${testEar === 'left' ? 'sol' : 'sağ'} kemik yolu ölçülürken ${ntLabel.toLowerCase()} kulağa ${ntAirVal} dB NBN maske verilmiş ancak kemik eşiği beklenenden iyi (${targets[0].faultyDb} dB) çıkmış.`;
                const explanation = `${ntLabel} kulakta ${ntAirVal} dB hava eşiği (${ntGap} dB ABG) varken ${ntAirVal} dB maske verilmesi 0 dB efektif maskeleme sağlar! Karşı kulak susturulamadığı için gölge işitme devam etmiştir (Undermasking). Maske şiddeti ${targets[0].minSafeMask}-${targets[0].maxSafeMask} dB aralığına çıkarılarak platodaki gerçek eşik (${targets[0].trueDb} dB) bulunmalıdır.`;

                return { caseData, targets, anamnez, explanation };
            }
        },

        // 4. AŞIRI MASKELEME (OVERMASKING) - Hava veya Kemik yolunda maske sızması
        {
            errorType: 'overmasking',
            difficulty: 'medium',
            difficultyLabel: 'Orta',
            title: 'Aşırı Maskeleme Nedeniyle Yapay Eşik Yükselmesi',
            build: () => {
                const testEar = pick(['right', 'left']);
                const nonTestEar = testEar === 'right' ? 'left' : 'right';
                const testMode = pick(['air', 'bone']);

                const ntBase = r5(5, 10);
                const tBoneBase = r5(15, 25);
                const tAirBase = testMode === 'air' ? r5(55, 65) : r5(40, 50);

                const ntAir = { 125: ntBase, 250: ntBase, 500: ntBase, 1000: ntBase, 2000: ntBase + 5, 4000: ntBase + 5, 8000: ntBase + 10 };
                const ntBone = { 500: ntBase, 1000: ntBase, 2000: ntBase + 5, 4000: ntBase + 5 };
                const tAir = { 125: tAirBase, 250: tAirBase, 500: tAirBase, 1000: tAirBase, 2000: tAirBase, 4000: tAirBase + 5, 8000: tAirBase + 5 };
                const tBone = { 500: tBoneBase, 1000: tBoneBase, 2000: tBoneBase, 4000: tBoneBase + 5 };

                const caseData = {
                    right: testEar === 'right' ? tAir : ntAir,
                    left: testEar === 'left' ? tAir : ntAir,
                    boneRight: testEar === 'right' ? tBone : ntBone,
                    boneLeft: testEar === 'left' ? tBone : ntBone
                };

                const targetFreqs = [1000, 2000];
                const targets = targetFreqs.map(freq => {
                    const bounds = computeSafeMaskBounds(caseData, testEar, testMode, freq);
                    // Overmasking oluşturan yüksek maske (maxSafeMask + 20 dB)
                    const prevMaskDb = Math.min(100, bounds.maxSafeMask + 25);
                    const phys = evaluatePatientPhysics(caseData, testEar, testMode, freq, 0, true, nonTestEar, prevMaskDb, 'NBN');
                    return {
                        id: `${testEar}-${testMode}-${freq}`,
                        ear: testEar,
                        mode: testMode,
                        freq,
                        faultyDb: phys.apparentThreshold,
                        prevMasking: true,
                        prevMaskEar: nonTestEar,
                        prevMaskDb,
                        prevMaskType: 'NBN',
                        prevNote: `${nonTestEar === 'right' ? 'Sağ' : 'Sol'} kulağa ${prevMaskDb} dB NBN`,
                        ...bounds
                    };
                });

                const ntLabel = nonTestEar === 'right' ? 'sağ' : 'sol';
                const tLabel = testEar === 'right' ? 'sağ' : 'sol';
                const anamnez = `${tLabel === 'sağ' ? 'Sağ' : 'Sol'} kulakta iletim/mikst kayıp şüphesi var. Önceki klinisyen ${ntLabel} kulağa ${targets[0].prevMaskDb} dB gibi çok yüksek bir maske uygulamış ve ${tLabel} kulak eşiği ${targets[0].faultyDb} dB olarak kaydedilmiş.`;
                const explanation = `Maskeleme gürültüsü kulaklıkla verildiği için IA = 40 dB'dir. ${targets[0].prevMaskDb} dB NBN maske verildiğinde karşıya sızan gürültü (${targets[0].prevMaskDb} - 40 = ${targets[0].prevMaskDb - 40} dB), test edilen ${tLabel} kulak kemik eşiğini (${caseData[testEar === 'right' ? 'boneRight' : 'boneLeft'][1000]} dB) aşarak Overmasking'e yol açmıştır. Maskeyi ${targets[0].minSafeMask}-${targets[0].maxSafeMask} dB aralığına düşürünce gerçek eşik (${targets[0].trueDb} dB) ortaya çıkar.`;

                return { caseData, targets, anamnez, explanation };
            }
        },

        // 5. YANLIŞ KULAĞA MASKELEME (WRONG EAR)
        {
            errorType: 'wrong_ear',
            difficulty: 'medium',
            difficultyLabel: 'Orta',
            title: 'Test Edilen Kulağa Yanlışlıkla Maske Verilmesi',
            build: () => {
                const testEar = pick(['right', 'left']);
                const nonTestEar = testEar === 'right' ? 'left' : 'right';
                const testMode = pick(['air', 'bone']);

                const ntBase = r5(5, 10);
                const tBoneBase = testMode === 'bone' ? r5(35, 45) : r5(30, 40);
                const tAirBase = r5(55, 70);

                const ntAir = { 125: ntBase, 250: ntBase, 500: ntBase, 1000: ntBase, 2000: ntBase + 5, 4000: ntBase + 5, 8000: ntBase + 10 };
                const ntBone = { 500: ntBase, 1000: ntBase, 2000: ntBase + 5, 4000: ntBase + 5 };
                const tAir = { 125: tAirBase, 250: tAirBase, 500: tAirBase, 1000: tAirBase, 2000: tAirBase + 5, 4000: tAirBase + 5, 8000: tAirBase + 10 };
                const tBone = { 500: tBoneBase, 1000: tBoneBase, 2000: tBoneBase, 4000: tBoneBase + 5 };

                const caseData = {
                    right: testEar === 'right' ? tAir : ntAir,
                    left: testEar === 'left' ? tAir : ntAir,
                    boneRight: testEar === 'right' ? tBone : ntBone,
                    boneLeft: testEar === 'left' ? tBone : ntBone
                };

                const targetFreqs = [500, 1000];
                const targets = targetFreqs.map(freq => {
                    const prevMaskDb = 45;
                    const phys = evaluatePatientPhysics(caseData, testEar, testMode, freq, 0, true, testEar, prevMaskDb, 'NBN');
                    const bounds = computeSafeMaskBounds(caseData, testEar, testMode, freq);
                    return {
                        id: `${testEar}-${testMode}-${freq}`,
                        ear: testEar,
                        mode: testMode,
                        freq,
                        faultyDb: phys.apparentThreshold,
                        prevMasking: true,
                        prevMaskEar: testEar, // YANLIŞ KULAK: Test kulağının kendisi!
                        prevMaskDb,
                        prevMaskType: 'NBN',
                        prevNote: `${testEar === 'right' ? 'Sağ' : 'Sol'} kulağa ${prevMaskDb} dB NBN`,
                        ...bounds
                    };
                });

                const tLabel = testEar === 'right' ? 'Sağ' : 'Sol';
                const ntLabel = nonTestEar === 'right' ? 'Sağ' : 'Sol';
                const anamnez = `${tLabel} kulak ${testMode === 'bone' ? 'kemik' : 'hava'} yolu test edilirken cihazda maske kanalı yanlış kulağa yönlendirilmiş. Ölçülen değer (${targets[0].faultyDb} dB) klinik tabloyla uyuşmuyor.`;
                const explanation = `Maske daima TEST EDİLMEYEN (${ntLabel}) kulağa verilmelidir. Önceki ölçümde maske test edilen ${tLabel} kulağa verildiği için karşı kulaktaki gölge işitme engellenememiştir. Maskeyi ${ntLabel} kulağa alıp ${targets[0].minSafeMask}-${targets[0].maxSafeMask} dB arasında uygulamak gerekir.`;

                return { caseData, targets, anamnez, explanation };
            }
        },

        // 6. ZOR VAKA: 3 Frekansta Hem Undermasking / Overmasking Dar Pencere Pratiği
        {
            errorType: 'overmasking',
            difficulty: 'hard',
            difficultyLabel: 'Zor',
            title: 'Dar Plato Penceresi — İletim Komponentli Vakada Overmasking',
            build: () => {
                const testEar = pick(['right', 'left']);
                const nonTestEar = testEar === 'right' ? 'left' : 'right';

                // Karşı kulakta hafif ABG (hava 25, kemik 10), test kulağında kemik 20, hava 60 (40 dB ABG)
                // Safe window for testEar air: exactMin = 25 + (60 - 40 - 10) = 35 => minSafeMask = 40, maxSafeMask = 20 + 35 = 55!
                const ntAir = { 125: 25, 250: 25, 500: 25, 1000: 25, 2000: 25, 4000: 30, 8000: 30 };
                const ntBone = { 500: 10, 1000: 10, 2000: 10, 4000: 15 };
                const tAir = { 125: 55, 250: 55, 500: 60, 1000: 60, 2000: 60, 4000: 65, 8000: 65 };
                const tBone = { 500: 20, 1000: 20, 2000: 20, 4000: 25 };

                const caseData = {
                    right: testEar === 'right' ? tAir : ntAir,
                    left: testEar === 'left' ? tAir : ntAir,
                    boneRight: testEar === 'right' ? tBone : ntBone,
                    boneLeft: testEar === 'left' ? tBone : ntBone
                };

                const targetFreqs = [500, 1000, 2000];
                const targets = targetFreqs.map(freq => {
                    const bounds = computeSafeMaskBounds(caseData, testEar, 'air', freq);
                    const prevMaskDb = 80;
                    const phys = evaluatePatientPhysics(caseData, testEar, 'air', freq, 0, true, nonTestEar, prevMaskDb, 'NBN');
                    return {
                        id: `${testEar}-air-${freq}`,
                        ear: testEar,
                        mode: 'air',
                        freq,
                        faultyDb: phys.apparentThreshold,
                        prevMasking: true,
                        prevMaskEar: nonTestEar,
                        prevMaskDb,
                        prevMaskType: 'NBN',
                        prevNote: `${nonTestEar === 'right' ? 'Sağ' : 'Sol'} kulağa ${prevMaskDb} dB NBN`,
                        ...bounds
                    };
                });

                const ntLabel = nonTestEar === 'right' ? 'Sağ' : 'Sol';
                const tLabel = testEar === 'right' ? 'Sağ' : 'Sol';
                const anamnez = `Bilateral iletim komponenti bulunan hastada ${tLabel.toLowerCase()} hava yolu testinde ${ntLabel.toLowerCase()} kulağa ${targets[0].prevMaskDb} dB maske uygulanmış ve eşik ${targets[0].faultyDb} dB olarak aşırı yüksek ölçülmüş. Dar plato penceresine dikkat ederek düzeltin.`;
                const explanation = `Bu vakada plato penceresi dardır: ${ntLabel} hava eşiği 25 dB olduğu için en az ${targets[0].minSafeMask} dB maske gerekir; ancak ${tLabel.toLowerCase()} kemik eşiği 20 dB olduğundan 60 dB ve üzeri maskeler (60 - 40 = 20 dB) Overmasking başlatır. Güvenli aralık yalnızca ${targets[0].minSafeMask}-${targets[0].maxSafeMask} dB arasıdır!`;

                return { caseData, targets, anamnez, explanation };
            }
        },

        // 7. ZOR VAKA: WN kullanımı + Undermasking
        {
            errorType: 'undermasking',
            difficulty: 'hard',
            difficultyLabel: 'Zor',
            title: '3 Frekansta Eksik Efektif Maskeleme (Undermasking)',
            build: () => {
                const testEar = pick(['right', 'left']);
                const nonTestEar = testEar === 'right' ? 'left' : 'right';

                const ntAir = { 125: 30, 250: 30, 500: 30, 1000: 30, 2000: 30, 4000: 35, 8000: 35 };
                const ntBone = { 500: 15, 1000: 15, 2000: 15, 4000: 20 };
                const tAir = { 125: 75, 250: 75, 500: 80, 1000: 80, 2000: 80, 4000: 85, 8000: 85 };
                const tBone = { 500: 40, 1000: 40, 2000: 45, 4000: 45 };

                const caseData = {
                    right: testEar === 'right' ? tAir : ntAir,
                    left: testEar === 'left' ? tAir : ntAir,
                    boneRight: testEar === 'right' ? tBone : ntBone,
                    boneLeft: testEar === 'left' ? tBone : ntBone
                };

                const targetFreqs = [500, 1000, 2000];
                const targets = targetFreqs.map(freq => {
                    const prevMaskDb = 35; // Sadece 5 dB SL -> effectiveNonTestBone = 20, yetmiyor!
                    const phys = evaluatePatientPhysics(caseData, testEar, 'air', freq, 0, true, nonTestEar, prevMaskDb, 'NBN');
                    const bounds = computeSafeMaskBounds(caseData, testEar, 'air', freq);
                    return {
                        id: `${testEar}-air-${freq}`,
                        ear: testEar,
                        mode: 'air',
                        freq,
                        faultyDb: phys.apparentThreshold,
                        prevMasking: true,
                        prevMaskEar: nonTestEar,
                        prevMaskDb,
                        prevMaskType: 'NBN',
                        prevNote: `${nonTestEar === 'right' ? 'Sağ' : 'Sol'} kulağa ${prevMaskDb} dB NBN`,
                        ...bounds
                    };
                });

                const ntLabel = nonTestEar === 'right' ? 'Sağ' : 'Sol';
                const anamnez = `Asimetrik mikst işitme kaybı olan hastada hava yolu testinde ${ntLabel.toLowerCase()} kulağa 35 dB NBN verilmiş ama plato doğrulanmadan ${targets[0].faultyDb} dB işaretlenmiş.`;
                const explanation = `35 dB maske, ${ntLabel.toLowerCase()} kulak hava eşiğinin (30 dB) yalnızca 5 dB üzerindedir ve ${ntLabel.toLowerCase()} kemik eşiğini sadece 20 dB'e çıkarabilir. Oysa 80 dB test sesinin karşıya geçen kısmı (80 - 40 = 40 dB) hala duyulmaktadır. Gerçek eşik (${targets[0].trueDb} dB) için maske ${targets[0].minSafeMask}-${targets[0].maxSafeMask} dB aralığına çıkarılmalıdır.`;

                return { caseData, targets, anamnez, explanation };
            }
        }
    ];

    let pool = templates;
    if (difficultyFilter && difficultyFilter !== 'all') {
        const filtered = templates.filter(t => t.difficulty === difficultyFilter);
        if (filtered.length > 0) pool = filtered;
    }

    const chosen = pick(pool);
    const built = chosen.build();

    // Baseline points: Gerçek vaka değerleri, ancak hatalı hedefler hariç tutulur (ayrı çizilecek)
    const baselinePoints = {
        right: { air: { ...built.caseData.right }, bone: { ...built.caseData.boneRight } },
        left: { air: { ...built.caseData.left }, bone: { ...built.caseData.boneLeft } }
    };
    built.targets.forEach(t => {
        delete baselinePoints[t.ear][t.mode][t.freq];
    });

    const isimler = ['Zeynep K.', 'Ahmet D.', 'Merve T.', 'Kemal Ö.', 'Elif S.', 'Yusuf E.', 'Selin M.', 'Hasan B.'];
    const genders = ['Kadın', 'Erkek'];

    return {
        difficulty: chosen.difficulty,
        difficultyLabel: chosen.difficultyLabel,
        errorType: chosen.errorType,
        title: chosen.title,
        patient: {
            name: pick(isimler),
            age: r5(20, 65),
            gender: pick(genders),
            anamnesis: built.anamnez
        },
        trueCase: built.caseData,
        baselinePoints,
        faultyTargets: built.targets,
        explanation: built.explanation
    };
}

function newMaskingPracticeCase(askConfirm = false) {
    if (askConfirm && !confirm('Mevcut maskeleme vakasını bırakıp yeni bir vaka yüklenecek. Emin misiniz?')) return;

    const info = buildMaskingPracticeCase(maskPracticeState.difficulty);
    maskPracticeState.caseInfo = info;
    maskPracticeState.selectedTargetIndex = 0;
    maskPracticeState.selectedErrorType = null;
    maskPracticeState.corrections = {};
    maskPracticeState.checked = false;

    currentCase = info.trueCase;
    usedHint = false;
    document.getElementById('hint-box').style.display = 'none';
    document.getElementById('report-modal').style.display = 'none';

    // Hasta kartını güncelle
    document.getElementById('patient-name').innerText = info.patient.name;
    document.getElementById('patient-age').innerText = info.patient.age;
    document.getElementById('patient-gender').innerText = info.patient.gender;
    document.getElementById('patient-anamnesis').innerText = info.patient.anamnesis;
    document.getElementById('practice-case-badge').innerText = `Seviye: ${info.difficultyLabel} • ${info.title}`;

    // Hata teşhis seçimlerini sıfırla
    document.querySelectorAll('.error-type-option').forEach(btn => {
        btn.classList.remove('selected');
        const icon = btn.querySelector('i');
        if (icon) icon.className = 'far fa-circle';
    });

    resetDeviceControls();
    renderFaultyRecordsList();
    selectFaultyTarget(0);
}

function selectFaultyTarget(index) {
    const info = maskPracticeState.caseInfo;
    if (!info || !info.faultyTargets[index]) return;

    maskPracticeState.selectedTargetIndex = index;
    const t = info.faultyTargets[index];

    // Odyometreyi otomatik olarak seçili hatalı ölçüme ayarla
    setEar(t.ear);
    setConduction(t.mode);
    const fIdx = FREQUENCIES.indexOf(t.freq);
    if (fIdx !== -1) currentState.freqIndex = fIdx;
    currentState.db = t.faultyDb;
    updateScreen();

    renderFaultyRecordsList();
    updatePracticeTargetBanner();
    drawAudiogram();
}

function renderFaultyRecordsList() {
    const listEl = document.getElementById('faulty-records-list');
    const progressEl = document.getElementById('practice-progress-pill');
    const info = maskPracticeState.caseInfo;
    if (!listEl || !info) return;

    const total = info.faultyTargets.length;
    const fixedCount = info.faultyTargets.filter(t => !!maskPracticeState.corrections[t.id]).length;
    if (progressEl) progressEl.innerText = `${fixedCount}/${total} Düzeltildi`;

    listEl.innerHTML = info.faultyTargets.map((t, idx) => {
        const corr = maskPracticeState.corrections[t.id];
        const isSelected = idx === maskPracticeState.selectedTargetIndex;
        const earLabel = t.ear === 'right' ? 'Sağ (R)' : 'Sol (L)';
        const modeLabel = t.mode === 'bone' ? 'Kemik Yolu' : 'Hava Yolu';

        let badgeHtml = `<span class="faulty-item-badge pending">Düzeltilmedi</span>`;
        let corrInfo = '';
        if (corr) {
            badgeHtml = `<span class="faulty-item-badge done">✓ ${corr.db} dB</span>`;
            const mEar = corr.maskEar === 'right' ? 'R' : 'L';
            corrInfo = `<div style="color:#34d399; margin-top:3px;">Sizin kaydınız: ${corr.db} dB ${corr.masked ? `(Maske: ${mEar} ${corr.maskDb} dB ${corr.maskType})` : '(Maskesiz)'}</div>`;
        }

        return `
            <button type="button" class="faulty-item ${isSelected ? 'selected' : ''} ${corr ? 'fixed' : ''}" onclick="selectFaultyTarget(${idx})">
                <div class="faulty-item-top">
                    <span class="faulty-item-title">${earLabel} • ${modeLabel} • ${t.freq} Hz</span>
                    ${badgeHtml}
                </div>
                <div class="faulty-item-meta">
                    Önceki Ölçüm: <strong>${t.faultyDb} dB</strong> | ${t.prevNote}
                    ${corrInfo}
                </div>
            </button>
        `;
    }).join('');
}

function updatePracticeTargetBanner() {
    const banner = document.getElementById('practice-target-banner');
    const textEl = document.getElementById('practice-target-text');
    const info = maskPracticeState.caseInfo;
    if (!banner || !textEl || !info) return;

    const freq = FREQUENCIES[currentState.freqIndex];
    const ear = currentState.ear;
    const mode = currentState.conduction;
    const target = info.faultyTargets.find(t => t.ear === ear && t.mode === mode && t.freq === freq);

    const earLabel = ear === 'right' ? 'Sağ' : 'Sol';
    const modeLabel = mode === 'bone' ? 'Kemik' : 'Hava';

    if (target) {
        const corr = maskPracticeState.corrections[target.id];
        textEl.innerHTML = `<strong>Hedef Ölçüm:</strong> ${earLabel} ${modeLabel} ${freq} Hz • Önceki hatalı: <strong>${target.faultyDb} dB</strong> (${target.prevNote})${corr ? ` → Düzeltildi: <strong>${corr.db} dB</strong>` : ''}`;
    } else {
        textEl.innerHTML = `<strong>Bilgi:</strong> ${earLabel} ${modeLabel} ${freq} Hz hatalı hedefler arasında değil. Düzeltmek için soldaki listeden turuncu (!) hedefleri seçin.`;
    }
}

function selectMaskErrorType(type) {
    maskPracticeState.selectedErrorType = type;
    document.querySelectorAll('.error-type-option').forEach(btn => {
        const isMatch = btn.getAttribute('data-type') === type;
        btn.classList.toggle('selected', isMatch);
        const icon = btn.querySelector('i');
        if (icon) {
            icon.className = isMatch ? 'fas fa-check-circle' : 'far fa-circle';
        }
    });
}

function hasPlateauForTarget(ear, mode, freq) {
    const logs = maskingLog.filter(e =>
        e.testEar === ear &&
        e.conduction === mode &&
        e.freq === freq &&
        !e.isOvermasking &&
        e.maskEar !== ear
    );
    if (logs.length < 3) return false;
    // Aynı signalDb'de en az 3 farklı artan maskDb ve aynı heard durumu veya >=10 dB aralık
    const byDb = {};
    logs.forEach(l => {
        if (!byDb[l.signalDb]) byDb[l.signalDb] = [];
        byDb[l.signalDb].push(l);
    });
    return Object.values(byDb).some(arr => {
        if (arr.length < 3) return false;
        const uniqueMasks = [...new Set(arr.map(x => x.maskDb))].sort((a, b) => a - b);
        if (uniqueMasks.length < 3) return false;
        const sameHeard = arr.every(x => x.heard === arr[0].heard);
        return sameHeard && (uniqueMasks[uniqueMasks.length - 1] - uniqueMasks[0] >= 10);
    });
}

function markPracticeThreshold(ear, mode, freq, db) {
    const info = maskPracticeState.caseInfo;
    if (!info) return;

    const targetIdx = info.faultyTargets.findIndex(t => t.ear === ear && t.mode === mode && t.freq === freq);
    if (targetIdx === -1) {
        alert('Bu frekans zaten doğru ölçülmüş. Lütfen soldaki listeden hatalı hedeflerden birini seçerek düzeltin.');
        return;
    }

    const target = info.faultyTargets[targetIdx];
    const phys = evaluatePatientPhysics(
        currentCase,
        ear,
        mode,
        freq,
        db,
        currentState.masking,
        currentState.maskEar,
        currentState.maskDb,
        currentState.maskType
    );

    maskPracticeState.corrections[target.id] = {
        db,
        masked: currentState.masking,
        maskEar: currentState.maskEar,
        maskDb: currentState.maskDb,
        maskType: currentState.maskType,
        plateauReached: currentState.masking ? hasPlateauForTarget(ear, mode, freq) : false,
        hadOvermasking: phys.isOvermasking
    };

    maskPracticeState.selectedTargetIndex = targetIdx;
    renderFaultyRecordsList();
    updatePracticeTargetBanner();
    drawAudiogram();
}

function checkMaskingPractice() {
    const info = maskPracticeState.caseInfo;
    if (!info) return;

    if (!maskPracticeState.selectedErrorType) {
        alert('Lütfen önce "1. Yapılan Maskeleme Hatası Nedir?" bölümünden hata türünü seçin.');
        return;
    }

    const missing = info.faultyTargets.filter(t => !maskPracticeState.corrections[t.id]);
    if (missing.length > 0) {
        alert(`Henüz düzeltilmemiş ${missing.length} ölçüm var. Soldaki listedeki tüm hedefleri yeniden test edip işaretleyin.`);
        return;
    }

    // 1. Teşhis Puanı (25 puan)
    const diagnosisCorrect = maskPracticeState.selectedErrorType === info.errorType;
    let totalScore = diagnosisCorrect ? 25 : 0;

    // 2. Frekans Düzeltme Puanı (75 puan)
    const perTargetWeight = 75 / info.faultyTargets.length;
    const rowsHtml = info.faultyTargets.map(t => {
        const corr = maskPracticeState.corrections[t.id];
        const earLabel = t.ear === 'right' ? 'Sağ' : 'Sol';
        const modeLabel = t.mode === 'bone' ? 'Kemik' : 'Hava';
        const recMaskLabel = t.recommendedMaskEar === 'right' ? 'Sağ' : 'Sol';

        const threshOk = Math.abs(corr.db - t.trueDb) <= 5;
        const maskOnOk = corr.masked === true;
        const maskEarOk = maskOnOk && corr.maskEar === t.recommendedMaskEar;
        const maskLevelOk = maskOnOk && !corr.hadOvermasking && corr.maskDb >= t.minSafeMask && corr.maskDb <= t.maxSafeMask;

        let itemScore = 0;
        if (threshOk) itemScore += perTargetWeight * 0.45;
        if (maskEarOk) itemScore += perTargetWeight * 0.25;
        if (maskLevelOk) itemScore += perTargetWeight * 0.30;
        totalScore += itemScore;

        const issues = [];
        if (!threshOk) issues.push(`Eşik sapması (İşaretlenen: ${corr.db} dB, Gerçek: ${t.trueDb} dB)`);
        if (!maskOnOk) issues.push('Maskeleme açılmamış');
        else {
            if (!maskEarOk) issues.push(`Yanlış kulak maskelenmiş (Doğrusu: ${recMaskLabel})`);
            if (corr.hadOvermasking || corr.maskDb > t.maxSafeMask) issues.push(`Overmasking (${corr.maskDb} dB > ${t.maxSafeMask} dB)`);
            else if (corr.maskDb < t.minSafeMask) issues.push(`Undermasking (${corr.maskDb} dB < ${t.minSafeMask} dB)`);
        }

        const statusBadge = issues.length === 0
            ? `<span style="color:#10b981; font-weight:700;">✅ Doğru${corr.plateauReached ? ' (Plato doğrulandı)' : ''}</span>`
            : `<span style="color:#ef4444; font-weight:700;">❌ ${issues.join(' • ')}</span>`;

        const usedMaskTxt = corr.masked
            ? `${corr.maskEar === 'right' ? 'Sağ' : 'Sol'} ${corr.maskDb} dB ${corr.maskType}`
            : 'Maskesiz';

        return `
            <div style="background:rgba(15,23,42,0.7); border:1px solid #334155; border-radius:8px; padding:10px 12px; margin-bottom:8px;">
                <div style="display:flex; justify-content:space-between; flex-wrap:wrap; gap:6px; margin-bottom:4px;">
                    <strong style="color:#f8fafc;">${earLabel} ${modeLabel} ${t.freq} Hz</strong>
                    ${statusBadge}
                </div>
                <div style="font-size:0.84rem; color:#94a3b8; line-height:1.5;">
                    Hatalı: <span style="color:#f59e0b;">${t.faultyDb} dB</span> →
                    Sizin Eşik: <strong style="color:white;">${corr.db} dB</strong> (Gerçek: ${t.trueDb} dB) |
                    Sizin Maske: <strong style="color:white;">${usedMaskTxt}</strong>
                    (Güvenli aralık: ${recMaskLabel} ${t.minSafeMask}–${t.maxSafeMask} dB)
                </div>
            </div>
        `;
    }).join('');

    totalScore = Math.round(totalScore);

    // İstatistikleri güncelle (vaka başına 1 kez)
    if (!maskPracticeState.checked) {
        maskPracticeState.checked = true;
        maskPracticeState.stats.solved += 1;
        if (totalScore >= 80) {
            maskPracticeState.stats.correct += 1;
            maskPracticeState.stats.streak += 1;
        } else {
            maskPracticeState.stats.streak = 0;
        }
        saveMaskPracticeStats();
    }

    const modal = document.getElementById('report-modal');
    const secBtn = document.getElementById('modal-secondary-btn');
    const priBtn = document.getElementById('modal-primary-btn');
    if (secBtn) secBtn.style.display = 'inline-block';
    if (priBtn) priBtn.innerText = 'Sonraki Maskeleme Vakası';

    modal.style.display = 'block';
    document.getElementById('ai-evaluation-result').innerHTML = `
        <h3 style="margin-top:0; color:${totalScore >= 80 ? '#10b981' : totalScore >= 50 ? '#f59e0b' : '#ef4444'};">
            <i class="fas ${totalScore >= 80 ? 'fa-check-circle' : 'fa-exclamation-circle'}"></i>
            Maskeleme Pratiği Puanı: ${totalScore}/100
        </h3>
        <div style="background:rgba(0,0,0,0.3); padding:12px; border-radius:8px; margin-bottom:14px;">
            <div style="font-size:0.9rem; margin-bottom:4px;">
                <strong>Hata Teşhisi:</strong>
                ${diagnosisCorrect
            ? `<span style="color:#10b981;">✅ Doğru (${MASK_ERROR_LABELS[info.errorType]})</span>`
            : `<span style="color:#ef4444;">❌ Seçiminiz: ${MASK_ERROR_LABELS[maskPracticeState.selectedErrorType]} • Doğrusu: ${MASK_ERROR_LABELS[info.errorType]}</span>`}
            </div>
        </div>
        <h4 style="color:#cbd5e1; margin:0 0 8px 0;">Frekans Bazlı Düzeltme Analizi</h4>
        ${rowsHtml}
        <div style="background:rgba(59,130,246,0.12); border:1px solid rgba(59,130,246,0.3); border-radius:8px; padding:12px; margin-top:12px;">
            <strong style="color:#60a5fa; display:block; margin-bottom:4px;"><i class="fas fa-book-medical"></i> Klinik Açıklama</strong>
            <span style="color:#e2e8f0; font-size:0.88rem; line-height:1.5;">${info.explanation}</span>
        </div>
    `;
}
