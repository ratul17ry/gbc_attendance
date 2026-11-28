// ===== DEFAULT CONFIGURATION =====
const DEFAULT_SETTINGS = {
  lat: 26.45656,      // Gossaigaon B.Ed. College default latitude
  lng: 89.97705,      // Gossaigaon B.Ed. College default longitude
  radius: 150,        // Allowed radius in meters
  adminPass: "admin123"
};

let modelsLoaded = false;
let currentUser = null; // { role: 'admin' } or { role: 'staff', data: staffObj }
let activeStream = null;
let currentDistance = null;
let currentCoords = null;

// ===== STORAGE HELPERS =====
const getSettings = () => JSON.parse(localStorage.getItem("gbc_settings")) || { ...DEFAULT_SETTINGS };
const saveSettingsStore = (s) => localStorage.setItem("gbc_settings", JSON.stringify(s));
const getStaff = () => JSON.parse(localStorage.getItem("gbc_staff")) || [];
const saveStaffStore = (list) => localStorage.setItem("gbc_staff", JSON.stringify(list));
const getLogs = () => JSON.parse(localStorage.getItem("gbc_logs")) || [];
const saveLogsStore = (logs) => localStorage.setItem("gbc_logs", JSON.stringify(logs));

// ===== TOAST =====
function showToast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.classList.remove("hidden");
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.add("hidden"), 3000);
}

// ===== LOAD OFFLINE FACE MODELS ON STARTUP =====
window.addEventListener("DOMContentLoaded", async () => {
  const monthInput = document.getElementById("filterMonth");
  if (monthInput) monthInput.value = new Date().toISOString().slice(0, 7);

  const statusEl = document.getElementById("modelStatus");
  try {
    if (typeof faceapi === "undefined") {
      throw new Error("face-api.min.js not loaded");
    }

    // Fallback to CPU if WebGL fails on this Android WebView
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
    const video = document.getElementById(videoId);
    video.srcObject = activeStream;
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
function handleLogin() {
  const user = document.getElementById("loginUser").value.trim();
  const pass = document.getElementById("loginPass").value.trim();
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
function openStaffView() {
  document.getElementById("loginView").classList.add("hidden");
  document.getElementById("adminView").classList.add("hidden");
  document.getElementById("staffView").classList.remove("hidden");
  document.getElementById("logoutBtn").classList.remove("hidden");

  document.getElementById("staffWelcome").textContent = currentUser.data.name;
  document.getElementById("staffMeta").textContent = `${currentUser.data.id} • ${currentUser.data.desig}`;

  startCamera("staffVideo");
  checkGPS();
  renderStaffTodayLog();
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
  const btnIn = document.getElementById("btnCheckIn");
  const btnOut = document.getElementById("btnCheckOut");
  box.className = "status-box status-warn";
  box.textContent = "Acquiring GPS satellite fix...";
  btnIn.disabled = true;
  btnOut.disabled = true;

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
        btnIn.disabled = false;
        btnOut.disabled = false;
      } else {
        box.className = "status-box status-err";
        box.textContent = `Outside College Area (${currentDistance}m away — Limit: ${settings.radius}m)`;
        btnIn.disabled = true;
        btnOut.disabled = true;
      }
    },
    (err) => {
      box.className = "status-box status-err";
      box.textContent = "Enable Location/GPS on your phone and tap Refresh GPS.";
    },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
  );
}

async function markAttendance(type) {
  if (!modelsLoaded) return showToast("Face AI is still loading...");
  const settings = getSettings();
  if (currentDistance === null || currentDistance > settings.radius) {
    return showToast("You must be inside Gossaigaon B.Ed. College area!");
  }

  const video = document.getElementById("staffVideo");
  showToast("Scanning face...");

  const detection = await faceapi
    .detectSingleFace(video, new faceapi.TinyFaceDetectorOptions())
    .withFaceLandmarks()
    .withFaceDescriptor();

  if (!detection) {
    return showToast("No face detected. Look straight at the camera.");
  }

  const storedDescriptor = new Float32Array(currentUser.data.descriptor);
  const distance = faceapi.euclideanDistance(detection.descriptor, storedDescriptor);

  if (distance > 0.50) {
    return showToast("Face did not match your enrolled profile!");
  }

  const now = new Date();
  const dateStr = now.toISOString().slice(0, 10);
  const timeStr = now.toTimeString().slice(0, 8);

  const logs = getLogs();
  logs.unshift({
    date: dateStr,
    time: timeStr,
    id: currentUser.data.id,
    name: currentUser.data.name,
    desig: currentUser.data.desig,
    type: type,
    distance: currentDistance,
    lat: currentCoords.latitude.toFixed(6),
    lng: currentCoords.longitude.toFixed(6)
  });
  saveLogsStore(logs);

  showToast(`Attendance Marked (${type}) at ${timeStr}`);
  renderStaffTodayLog();
}

function renderStaffTodayLog() {
  const today = new Date().toISOString().slice(0, 10);
  const myLogs = getLogs().filter(l => l.id === currentUser.data.id && l.date === today);
  const el = document.getElementById("staffTodayLog");
  if (!myLogs.length) {
    el.innerHTML = "<p class='muted'>No punches recorded today.</p>";
    return;
  }
  el.innerHTML = "<b>Today's Punches:</b><br>" +
    myLogs.map(l => `• ${l.type} at ${l.time} (${l.distance}m)`).join("<br>");
}

// ===== ADMIN VIEW =====
function openAdminView() {
  document.getElementById("loginView").classList.add("hidden");
  document.getElementById("staffView").classList.add("hidden");
  document.getElementById("adminView").classList.remove("hidden");
  document.getElementById("logoutBtn").classList.remove("hidden");

  loadSettingsUI();
  renderStaffList();
  renderLogs();
  startCamera("adminVideo");
}

function switchAdminTab(tabName, btn) {
  document.querySelectorAll(".admin-tab").forEach(el => el.classList.add("hidden"));
  document.querySelectorAll(".tab").forEach(el => el.classList.remove("active"));
  document.getElementById(`tab-${tabName}`).classList.remove("hidden");
  btn.classList.add("active");

  if (tabName === "enroll") startCamera("adminVideo");
  else stopCamera();

  if (tabName === "staffList") renderStaffList();
  if (tabName === "logs") renderLogs();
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

  if (!detection) {
    return showToast("No face detected! Ensure good lighting and look at the camera.");
  }

  staffList.push({
    id,
    name,
    desig: desig || "Staff",
    pin,
    descriptor: Array.from(detection.descriptor)
  });
  saveStaffStore(staffList);

  document.getElementById("empId").value = "";
  document.getElementById("empName").value = "";
  document.getElementById("empDesig").value = "";
  document.getElementById("empPin").value = "";

  showToast(`${name} enrolled successfully!`);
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

function deleteStaff(idx) {
  const list = getStaff();
  list.splice(idx, 1);
  saveStaffStore(list);
  renderStaffList();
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

// ===== OFFLINE CSV EXPORT (ANDROID CAPACITOR + BROWSER FALLBACK) =====
async function exportCSV() {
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

function saveSettings() {
  const s = getSettings();
  s.lat = parseFloat(document.getElementById("setLat").value) || s.lat;
  s.lng = parseFloat(document.getElementById("setLng").value) || s.lng;
  s.radius = parseInt(document.getElementById("setRadius").value, 10) || 150;
  const newPass = document.getElementById("setAdminPass").value.trim();
  if (newPass) s.adminPass = newPass;

  saveSettingsStore(s);
  showToast("Geofence & settings saved!");
}
