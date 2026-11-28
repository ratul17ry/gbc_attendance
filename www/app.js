// ===== GOOGLE SHEETS SYNC URL =====
const SYNC_URL = "https://script.google.com/macros/s/AKfycbwuTaJJicQvvWq_BjJMjNfHShmNNaeRAqqVvVTKhicVaFfZthB4IoFCgZfTreESCRWtTw/exec";

// ===== DEFAULT CONFIGURATION =====
const DEFAULT_SETTINGS = {
  lat: 26.45656,      // Gossaigaon B.Ed. College default latitude
  lng: 89.97705,      // Gossaigaon B.Ed. College default longitude
  radius: 150,        // Allowed radius in meters
  adminPass: "admin123"
};

let modelsLoaded = false;
let currentUser = null;
let activeStream = null;
let currentDistance = null;
let currentCoords = null;
let isScanning = false;

// ===== STORAGE HELPERS =====
const getSettings = () => JSON.parse(localStorage.getItem("gbc_settings")) || { ...DEFAULT_SETTINGS };
const saveSettingsStore = (s) => localStorage.setItem("gbc_settings", JSON.stringify(s));
const getStaff = () => JSON.parse(localStorage.getItem("gbc_staff")) || [];
const saveStaffStore = (list) => localStorage.setItem("gbc_staff", JSON.stringify(list));
const getLogs = () => JSON.parse(localStorage.getItem("gbc_logs")) || [];
const saveLogsStore = (logs) => localStorage.setItem("gbc_logs", JSON.stringify(logs));
const getPending = () => JSON.parse(localStorage.getItem("gbc_pending")) || [];
const savePending = (list) => localStorage.setItem("gbc_pending", JSON.stringify(list));

// ===== TOAST =====
function showToast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.classList.remove("hidden");
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.add("hidden"), 3000);
}

// ===== GOOGLE SHEETS SYNC HELPERS =====
const isSyncConfigured = () => SYNC_URL && SYNC_URL.startsWith("https://script.google.com/");

async function pushToSheet(bodyObj) {
  if (!isSyncConfigured()) return false;
  try {
    const res = await fetch(SYNC_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(bodyObj)
    });
    return res.ok;
  } catch (e) {
    return false;
  }
}

async function flushPendingSync() {
  if (!isSyncConfigured()) return;
  const pending = getPending();
  if (!pending.length) return;
  const remaining = [];
  for (const item of pending) {
    const ok = await pushToSheet(item);
    if (!ok) remaining.push(item);
  }
  savePending(remaining);
  if (remaining.length < pending.length) {
    showToast(`Synced ${pending.length - remaining.length} offline record(s)`);
  }
}

async function pullFromSheet(silent = true) {
  if (!isSyncConfigured()) return;
  try {
    await flushPendingSync();
    const url = SYNC_URL + (SYNC_URL.includes("?") ? "&" : "?") + "t=" + Date.now();
    const res = await fetch(url, {
      method: "GET",
      redirect: "follow",
      cache: "no-store"
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();
    if (data.ok) {
      if (Array.isArray(data.staff)) saveStaffStore(data.staff);
      if (Array.isArray(data.logs)) saveLogsStore(data.logs);
      if (data.settings) saveSettingsStore(data.settings);
      if (!silent) showToast(`Synced (${data.logs.length} logs)`);
    }
  } catch (e) {
    if (!silent) showToast("Sync error: " + (e.message || e));
    console.error("Sync failed:", e);
  }
}

// ===== LOAD OFFLINE FACE MODELS & SYNC ON STARTUP =====
window.addEventListener("DOMContentLoaded", async () => {
  const monthInput = document.getElementById("filterMonth");
  if (monthInput) monthInput.value = new Date().toISOString().slice(0, 7);

  // Pull latest staff/settings/logs in background if online
  pullFromSheet(true);

  const statusEl = document.getElementById("modelStatus");
  try {
    if (typeof faceapi === "undefined") {
      throw new Error("face-api.min.js not loaded");
    }
    try {
      await faceapi.tf.setBackend("webgl");
      await faceapi.tf.ready();
    } catch (e) {
      await faceapi.tf.setBackend("cpu");
      await faceapi.tf.ready();
    }

    const MODEL_URL = new URL("libs/models", window.location.href).href;
    await Promise.all([
      faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
      faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
      faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL)
    ]);

    modelsLoaded = true;
    statusEl.textContent = "Offline Face AI Ready";
  } catch (err) {
    statusEl.textContent = "Model error: " + (err && err.message ? err.message : err);
    console.error(err);
  }
});

// ===== CAMERA HELPERS =====
async function startCamera(videoId) {
  stopCamera();
  try {
    activeStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user", width: { ideal: 480 }, height: { ideal: 360 } },
      audio: false
    });
    document.getElementById(videoId).srcObject = activeStream;
  } catch (err) {
    showToast("Camera permission denied or unavailable");
  }
}

function stopCamera() {
  if (activeStream) {
    activeStream.getTracks().forEach(t => t.stop());
    activeStream = null;
  }
}

// ===== LOGIN / LOGOUT =====
async function handleLogin() {
  const user = document.getElementById("loginUser").value.trim();
  const pass = document.getElementById("loginPass").value.trim();

  // Quick background refresh if online so newly enrolled staff can log in immediately
  await pullFromSheet(true);

  const settings = getSettings();
  if (user.toLowerCase() === "admin" && pass === settings.adminPass) {
    currentUser = { role: "admin" };
    openAdminView();
    return;
  }

  const staff = getStaff().find(s => s.id.toLowerCase() === user.toLowerCase() && s.pin === pass);
  if (staff) {
    currentUser = { role: "staff", data: staff };
    openStaffView();
    return;
  }

  showToast("Invalid ID or Password/PIN");
}

function logout() {
  stopCamera();
  currentUser = null;
  document.getElementById("loginUser").value = "";
  document.getElementById("loginPass").value = "";
  document.getElementById("logoutBtn").classList.add("hidden");
  document.getElementById("staffView").classList.add("hidden");
  document.getElementById("adminView").classList.add("hidden");
  document.getElementById("loginView").classList.remove("hidden");
}

// ===== STAFF VIEW & GEOFENCE =====
function getTodayDateStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getTodayStaffStatus() {
  if (!currentUser || currentUser.role !== "staff") return { hasIn: false, hasOut: false };
  const today = getTodayDateStr();
  const myToday = getLogs().filter(l => l.id === currentUser.data.id && l.date === today);
  return {
    hasIn: myToday.some(l => l.type === "IN"),
    hasOut: myToday.some(l => l.type === "OUT")
  };
}

function updateStaffButtons() {
  const btnIn = document.getElementById("btnCheckIn");
  const btnOut = document.getElementById("btnCheckOut");
  if (!btnIn || !btnOut) return;

  const settings = getSettings();
  const insideCampus = currentDistance !== null && currentDistance <= settings.radius;
  const { hasIn, hasOut } = getTodayStaffStatus();

  btnIn.textContent = hasIn ? "Checked IN ✓" : "Check-IN";
  btnOut.textContent = hasOut ? "Checked OUT ✓" : "Check-OUT";

  // 1 Check-IN per day, 1 Check-OUT per day (only after Check-IN)
  btnIn.disabled = !insideCampus || isScanning || hasIn;
  btnOut.disabled = !insideCampus || isScanning || !hasIn || hasOut;
}

async function openStaffView() {
  document.getElementById("loginView").classList.add("hidden");
  document.getElementById("adminView").classList.add("hidden");
  document.getElementById("staffView").classList.remove("hidden");
  document.getElementById("logoutBtn").classList.remove("hidden");

  document.getElementById("staffWelcome").textContent = currentUser.data.name;
  document.getElementById("staffMeta").textContent = `${currentUser.data.id} • ${currentUser.data.desig}`;

  const histMonth = document.getElementById("staffHistoryMonth");
  if (histMonth && !histMonth.value) {
    histMonth.value = getTodayDateStr().slice(0, 7);
  }

  startCamera("staffVideo");
  checkGPS();
  renderStaffTodayLog();
  renderStaffHistory();
  updateStaffButtons();

  // Refresh latest synced logs from Google Sheet in background
  await pullFromSheet(true);
  renderStaffTodayLog();
  renderStaffHistory();
  updateStaffButtons();
}

function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = d => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function checkGPS() {
  const box = document.getElementById("gpsBox");
  box.className = "status-box status-warn";
  box.textContent = "Acquiring GPS satellite fix...";
  currentDistance = null;
  updateStaffButtons();

  if (!navigator.geolocation) {
    box.className = "status-box status-err";
    box.textContent = "GPS not supported on this device.";
    return;
  }

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const settings = getSettings();
      const { latitude, longitude } = pos.coords;
      currentCoords = { latitude, longitude };
      currentDistance = Math.round(haversineMeters(latitude, longitude, settings.lat, settings.lng));

      if (currentDistance <= settings.radius) {
        box.className = "status-box status-ok";
        box.textContent = `Inside College Campus (${currentDistance}m from center)`;
      } else {
        box.className = "status-box status-err";
        box.textContent = `Outside College Area (${currentDistance}m away — Limit: ${settings.radius}m)`;
      }
      updateStaffButtons();
    },
    () => {
      box.className = "status-box status-err";
      box.textContent = "Enable Location/GPS on your phone and tap Refresh GPS.";
      updateStaffButtons();
    },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
  );
}

async function markAttendance(type) {
  if (isScanning) return;
  if (!modelsLoaded) return showToast("Face AI is still loading...");

  const settings = getSettings();
  if (currentDistance === null || currentDistance > settings.radius) {
    return showToast("You must be inside Gossaigaon B.Ed. College area!");
  }

  const { hasIn, hasOut } = getTodayStaffStatus();
  if (type === "IN" && hasIn) return showToast("You have already marked Check-IN today.");
  if (type === "OUT" && !hasIn) return showToast("Please mark Check-IN first.");
  if (type === "OUT" && hasOut) return showToast("You have already marked Check-OUT today.");

  isScanning = true;
  updateStaffButtons();

  try {
    const video = document.getElementById("staffVideo");
    showToast("Scanning face...");

    const detection = await faceapi
      .detectSingleFace(video, new faceapi.TinyFaceDetectorOptions())
      .withFaceLandmarks()
      .withFaceDescriptor();

    if (!detection) {
      showToast("No face detected. Look straight at the camera.");
      return;
    }

    const storedDescriptor = new Float32Array(currentUser.data.descriptor);
    const distance = faceapi.euclideanDistance(detection.descriptor, storedDescriptor);
    if (distance > 0.50) {
      showToast("Face did not match your enrolled profile!");
      return;
    }

    const now = new Date();
    const entry = {
      date: getTodayDateStr(),
      time: now.toTimeString().slice(0, 8),
      id: currentUser.data.id,
      name: currentUser.data.name,
      desig: currentUser.data.desig,
      type: type,
      distance: currentDistance,
      lat: currentCoords.latitude.toFixed(6),
      lng: currentCoords.longitude.toFixed(6)
    };

    const logs = getLogs();
    logs.unshift(entry);
    saveLogsStore(logs);
    renderStaffTodayLog();
    renderStaffHistory();

    const synced = await pushToSheet({ action: "log", payload: entry });
    if (synced) {
      showToast(`Marked (${type}) & Synced to Sheet!`);
    } else {
      const pending = getPending();
      pending.push({ action: "log", payload: entry });
      savePending(pending);
      showToast(`Marked (${type}) Offline — will auto-sync later`);
    }
  } finally {
    isScanning = false;
    updateStaffButtons();
  }
}

function renderStaffTodayLog() {
  const today = getTodayDateStr();
  const myLogs = getLogs().filter(l => l.id === currentUser.data.id && l.date === today);
  const el = document.getElementById("staffTodayLog");
  if (!myLogs.length) {
    el.innerHTML = "<p class='muted'>No punches recorded today.</p>";
    return;
  }
  el.innerHTML = "<b>Today's Punches:</b><br>" +
    myLogs.map(l => `• ${l.type} at ${l.time} (${l.distance}m)`).join("<br>");
}

function renderStaffHistory() {
  if (!currentUser || currentUser.role !== "staff") return;
  const month = document.getElementById("staffHistoryMonth").value;
  const myLogs = getLogs().filter(l =>
    l.id === currentUser.data.id && (!month || l.date.startsWith(month))
  );
  const tbody = document.getElementById("staffHistoryBody");
  tbody.innerHTML = myLogs.map(l => `
    <tr>
      <td>${l.date}</td>
      <td>${l.time}</td>
      <td>${l.type}</td>
      <td>${l.distance}</td>
    </tr>
  `).join("") || "<tr><td colspan='4'>No attendance records for this month.</td></tr>";
}

// ===== ADMIN VIEW =====
async function openAdminView() {
  document.getElementById("loginView").classList.add("hidden");
  document.getElementById("staffView").classList.add("hidden");
  document.getElementById("adminView").classList.remove("hidden");
  document.getElementById("logoutBtn").classList.remove("hidden");

  await pullFromSheet(false);
  loadSettingsUI();
  renderStaffList();
  renderLogs();
  startCamera("adminVideo");
}

async function switchAdminTab(tabName, btn) {
  document.querySelectorAll(".admin-tab").forEach(el => el.classList.add("hidden"));
  document.querySelectorAll(".tab").forEach(el => el.classList.remove("active"));
  document.getElementById(`tab-${tabName}`).classList.remove("hidden");
  btn.classList.add("active");

  if (tabName === "enroll") startCamera("adminVideo");
  else stopCamera();

  if (tabName === "staffList") { await pullFromSheet(true); renderStaffList(); }
  if (tabName === "logs") { await pullFromSheet(false); renderLogs(); }
  if (tabName === "settings") loadSettingsUI();
}

async function enrollStaff() {
  if (!modelsLoaded) return showToast("Face AI is still loading...");

  const id = document.getElementById("empId").value.trim();
  const name = document.getElementById("empName").value.trim();
  const desig = document.getElementById("empDesig").value.trim();
  const pin = document.getElementById("empPin").value.trim();

  if (!id || !name || !pin) return showToast("Staff ID, Name, and PIN are required.");

  const staffList = getStaff();
  if (staffList.some(s => s.id.toLowerCase() === id.toLowerCase())) {
    return showToast("Staff ID already exists!");
  }

  showToast("Capturing face template...");
  const video = document.getElementById("adminVideo");
  const detection = await faceapi
    .detectSingleFace(video, new faceapi.TinyFaceDetectorOptions())
    .withFaceLandmarks()
    .withFaceDescriptor();

  if (!detection) return showToast("No face detected! Ensure good lighting.");

  const newStaff = {
    id, name, desig: desig || "Staff", pin,
    descriptor: Array.from(detection.descriptor)
  };
  staffList.push(newStaff);
  saveStaffStore(staffList);

  const synced = await pushToSheet({ action: "enroll", payload: newStaff });
  if (!synced) {
    const pending = getPending();
    pending.push({ action: "enroll", payload: newStaff });
    savePending(pending);
  }

  document.getElementById("empId").value = "";
  document.getElementById("empName").value = "";
  document.getElementById("empDesig").value = "";
  document.getElementById("empPin").value = "";

  showToast(synced ? `${name} enrolled & synced!` : `${name} enrolled offline`);
  renderStaffList();
}

function renderStaffList() {
  const list = getStaff();
  document.getElementById("staffCount").textContent = list.length;
  const tbody = document.getElementById("staffTableBody");
  tbody.innerHTML = list.map((s, idx) => `
    <tr>
      <td>${s.id}</td>
      <td>${s.name}</td>
      <td>${s.desig}</td>
      <td>${s.pin}</td>
      <td><button class="btn btn-danger btn-sm" onclick="deleteStaff(${idx})">Delete</button></td>
    </tr>
  `).join("") || "<tr><td colspan='5'>No staff enrolled yet.</td></tr>";
}

async function deleteStaff(idx) {
  const list = getStaff();
  const removed = list.splice(idx, 1)[0];
  saveStaffStore(list);
  renderStaffList();
  await pushToSheet({ action: "deleteStaff", id: removed.id });
  showToast("Staff removed");
}

function renderLogs() {
  const month = document.getElementById("filterMonth").value;
  const logs = getLogs().filter(l => !month || l.date.startsWith(month));
  const tbody = document.getElementById("logsTableBody");
  tbody.innerHTML = logs.map(l => `
    <tr>
      <td>${l.date}</td>
      <td>${l.time}</td>
      <td>${l.id}</td>
      <td>${l.name}</td>
      <td>${l.type}</td>
      <td>${l.distance}</td>
    </tr>
  `).join("") || "<tr><td colspan='6'>No attendance records found.</td></tr>";
}

// ===== CSV EXPORT (PULLS LATEST FROM GOOGLE SHEET FIRST) =====
async function exportCSV() {
  await pullFromSheet(true);
  const month = document.getElementById("filterMonth").value || "ALL";
  const logs = getLogs().filter(l => month === "ALL" || l.date.startsWith(month));
  if (!logs.length) return showToast("No records to export");

  const header = "Date,Time,Staff ID,Name,Designation,Type,Distance(m),Latitude,Longitude\n";
  const rows = logs.map(l =>
    `${l.date},${l.time},"${l.id}","${l.name}","${l.desig}",${l.type},${l.distance},${l.lat},${l.lng}`
  ).join("\n");
  const csvContent = header + rows;
  const fileName = `GBC_Attendance_${month}.csv`;

  if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Filesystem) {
    try {
      await window.Capacitor.Plugins.Filesystem.writeFile({
        path: fileName,
        data: csvContent,
        directory: "DOCUMENTS",
        encoding: "utf8"
      });
      showToast(`Saved to Documents/${fileName}`);
      return;
    } catch (e) {
      console.error(e);
    }
  }

  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
  showToast(`Downloaded ${fileName}`);
}

// ===== SETTINGS & GEOFENCE =====
function loadSettingsUI() {
  const s = getSettings();
  document.getElementById("setLat").value = s.lat;
  document.getElementById("setLng").value = s.lng;
  document.getElementById("setRadius").value = s.radius;
  document.getElementById("setAdminPass").value = "";
}

function captureCampusLocation() {
  showToast("Getting current GPS...");
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      document.getElementById("setLat").value = pos.coords.latitude.toFixed(6);
      document.getElementById("setLng").value = pos.coords.longitude.toFixed(6);
      showToast("Campus coordinates captured! Tap Save Settings.");
    },
    () => showToast("Enable GPS and try again"),
    { enableHighAccuracy: true, timeout: 15000 }
  );
}

async function saveSettings() {
  const s = getSettings();
  s.lat = parseFloat(document.getElementById("setLat").value) || s.lat;
  s.lng = parseFloat(document.getElementById("setLng").value) || s.lng;
  s.radius = parseInt(document.getElementById("setRadius").value, 10) || 150;
  const newPass = document.getElementById("setAdminPass").value.trim();
  if (newPass) s.adminPass = newPass;

  saveSettingsStore(s);
  await pushToSheet({ action: "settings", payload: s });
  showToast("Geofence & settings synced!");
}
