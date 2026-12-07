// billl/js/location.js
// Shop location capture & location-checked attendance check-in for Kalai Makeover
import { showToast, showModal, closeModal, showConfirmDelete } from './ui.js';
import { state } from './state.js';
import { escapeHtml } from './utils.js';
import { saveAttendance, fetchAttendance, fetchEmployees, fetchShopSetting, saveShopSetting } from './db.js';

// This phone's copy of the shop location; the shared one is the 'shop_location' row in shop_settings
const LOCATION_COPY_KEY = 'kalai_shop_location';
const LOCATION_SETTING_KEY = 'shop_location';
const NOT_SHARED_MESSAGE = 'Saved on this phone only, so staff phones can\'t check in. Run shop_settings_migration.sql in Supabase, then set the shop location again.';

const RADIUS_CHOICES = [50, 100, 200, 500];
const DEFAULT_RADIUS_M = 100;
// A reading less precise than this can't tell "inside the shop" from "down the road"
const MAX_ACCURACY_M = 150;
// Indoor GPS drifts, so up to this much of the reported accuracy is forgiven when measuring the distance
const MAX_ACCURACY_ALLOWANCE_M = 50;

const DEFAULT_LOCATION = {
  configured: false,
  label: 'Kalai Makeover Studio',
  lat: null,
  lng: null,
  radius_m: DEFAULT_RADIUS_M,
  enforce: true,
  captured_at: null,
  captured_accuracy: null,
  captured_by: 'Owner (Kalai)'
};

const LOCATION_ERRORS = {
  insecure: 'Location only works when the app is opened over https://',
  unsupported: 'This browser can\'t share location. Open the app in Chrome.',
  denied: 'Location permission is blocked. Tap the lock icon next to the web address, allow Location, then try again.',
  unavailable: 'Your phone couldn\'t find its location. Turn on Location (GPS) and try again.',
  timeout: 'Finding your location took too long. Step near a window or the door and try again.'
};

function locationErrorFor(err) {
  if (err && err.code === 1) return 'denied';
  if (err && err.code === 3) return 'timeout';
  return 'unavailable';
}

function locationUnsupported() {
  if (!window.isSecureContext) return 'insecure';
  if (!navigator.geolocation) return 'unsupported';
  return null;
}

/**
 * One fresh GPS reading. Resolves { lat, lng, accuracy } or { error } (a LOCATION_ERRORS key); never rejects.
 */
export function getCurrentPosition(timeout = 15000) {
  stopSampling();
  return new Promise(resolve => {
    const unsupported = locationUnsupported();
    if (unsupported) return resolve({ error: unsupported });
    navigator.geolocation.getCurrentPosition(
      pos => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: Math.round(pos.coords.accuracy) }),
      err => resolve({ error: locationErrorFor(err) }),
      { enableHighAccuracy: true, timeout, maximumAge: 0 }
    );
  });
}

/**
 * Watch GPS for a while and keep the most precise reading (used when the owner sets the shop location).
 * onUpdate gets each better reading as it arrives.
 */
let stopActiveSampling = null;

// Ends a running sampleBestPosition early (it resolves with the best reading so far)
function stopSampling() {
  if (stopActiveSampling) stopActiveSampling();
}

function sampleBestPosition(durationMs, onUpdate) {
  stopSampling();
  return new Promise(resolve => {
    const unsupported = locationUnsupported();
    if (unsupported) return resolve({ error: unsupported });

    let best = null;
    let lastError = null;
    let watchId = null;
    let timer = null;
    const finish = () => {
      clearTimeout(timer);
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      watchId = null;
      if (stopActiveSampling === finish) stopActiveSampling = null;
      resolve(best || { error: lastError || 'timeout' });
    };
    stopActiveSampling = finish;
    timer = setTimeout(finish, durationMs);

    watchId = navigator.geolocation.watchPosition(pos => {
      const reading = { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: Math.round(pos.coords.accuracy) };
      if (!best || reading.accuracy < best.accuracy) {
        best = reading;
        if (onUpdate) onUpdate(best);
      }
      // Good enough, no need to keep waiting
      if (best.accuracy <= 10) finish();
    }, err => {
      lastError = locationErrorFor(err);
      // Permission refused won't change by waiting
      if (lastError === 'denied') finish();
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: durationMs });
  });
}

// Metres between two points on the earth (haversine)
export function distanceMeters(a, b) {
  const R = 6371000;
  const toRad = d => d * Math.PI / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function formatDistance(m) {
  if (m == null || isNaN(m)) return '—';
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`;
}

function getDeviceLocationCopy() {
  try {
    const raw = localStorage.getItem(LOCATION_COPY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch (e) {}
  return null;
}

function isLocationSet(config) {
  return !!(config && config.configured && isFinite(config.lat) && isFinite(config.lng));
}

/**
 * Shop location as last loaded (call loadShopLocation first for the shared one)
 */
export function getShopLocation() {
  return window._cachedShopLocation || getDeviceLocationCopy() || { ...DEFAULT_LOCATION };
}

/**
 * Load the shop location shared by every phone. Sets window._shopLocationShareState to 'shared', 'device-only'
 * (set on this phone but never stored in the database) or 'unavailable' (database can't be read).
 */
export async function loadShopLocation() {
  let shared;
  try {
    shared = await fetchShopSetting(LOCATION_SETTING_KEY);
  } catch (e) {
    console.warn('Shop location setting could not be loaded, using this phone\'s copy:', e);
    window._shopLocationShareState = 'unavailable';
    window._cachedShopLocation = getDeviceLocationCopy() || { ...DEFAULT_LOCATION };
    return window._cachedShopLocation;
  }

  if (shared) {
    const config = { ...DEFAULT_LOCATION, ...shared };
    try { localStorage.setItem(LOCATION_COPY_KEY, JSON.stringify(config)); } catch (e) {}
    window._shopLocationShareState = 'shared';
    window._cachedShopLocation = config;
    return config;
  }

  window._shopLocationShareState = 'device-only';
  window._cachedShopLocation = getDeviceLocationCopy() || { ...DEFAULT_LOCATION };
  return window._cachedShopLocation;
}

/**
 * Save the shop location for every phone. Returns { config, shared }, where shared is false when it could
 * only be kept on this phone.
 */
export async function saveShopLocation(config) {
  const updated = {
    ...getShopLocation(),
    ...config,
    updated_at: new Date().toISOString()
  };
  updated.configured = isFinite(updated.lat) && isFinite(updated.lng);
  try { localStorage.setItem(LOCATION_COPY_KEY, JSON.stringify(updated)); } catch (e) {}
  window._cachedShopLocation = updated;

  const shared = await saveShopSetting(LOCATION_SETTING_KEY, updated);
  window._shopLocationShareState = shared ? 'shared' : 'unavailable';
  return { config: updated, shared };
}

/**
 * Check whether this phone is at the shop. Returns
 * { isVerified, configured, enforced, distance, accuracy, radius, error, weakSignal, reason }
 */
export async function verifyShopLocation() {
  const config = await loadShopLocation();
  const radius = Number(config.radius_m) || DEFAULT_RADIUS_M;

  if (!isLocationSet(config)) {
    return {
      isVerified: false, configured: false, enforced: true, radius,
      reason: 'Shop location is not set yet. Ask the owner to set it from the salon.'
    };
  }

  if (config.enforce === false) {
    return {
      isVerified: true, configured: true, enforced: false, radius,
      reason: 'Location check turned off by the owner.'
    };
  }

  const pos = await getCurrentPosition();
  if (pos.error) {
    return { isVerified: false, configured: true, enforced: true, radius, error: pos.error, reason: LOCATION_ERRORS[pos.error] };
  }

  const distance = distanceMeters(pos, config);
  const weakSignal = pos.accuracy > MAX_ACCURACY_M;
  const isVerified = !weakSignal && distance - Math.min(pos.accuracy, MAX_ACCURACY_ALLOWANCE_M) <= radius;

  return {
    isVerified, configured: true, enforced: true, radius, weakSignal,
    distance: Math.round(distance),
    accuracy: pos.accuracy,
    reason: isVerified
      ? `At the shop (${formatDistance(distance)} away).`
      : weakSignal
        ? `Location signal is weak (±${formatDistance(pos.accuracy)}). Step near the door or a window and try again.`
        : `You're ${formatDistance(distance)} from the shop. Check-in works within ${radius} m.`
  };
}

// "35 m from shop (±12 m)" or the reason the location couldn't be read
function describeVerify(verify) {
  if (verify.distance != null) return `${formatDistance(verify.distance)} from shop (±${formatDistance(verify.accuracy)})`;
  if (verify.error) return `No location (${verify.error})`;
  return verify.configured ? 'Not checked' : 'Shop location not set';
}

function resetModalSaveButton(html) {
  const saveBtn = document.getElementById('modal-save-btn');
  if (saveBtn) {
    saveBtn.disabled = false;
    saveBtn.style.opacity = '';
    saveBtn.innerHTML = html;
  }
}

const SAVE_HTML = '<i class="ti ti-check"></i> Save';

// Accepts "11.0168, 76.9558" pasted from Google Maps into the latitude box
function splitPastedCoordinates() {
  const latEl = document.getElementById('sl-lat');
  const lngEl = document.getElementById('sl-lng');
  if (!latEl || !lngEl) return;
  const parts = latEl.value.split(/[,\s]+/).filter(Boolean);
  if (parts.length === 2 && parts.every(p => isFinite(Number(p)))) {
    latEl.value = parts[0];
    lngEl.value = parts[1];
  }
}

function setCaptureStatus(html, tone) {
  const box = document.getElementById('sl-capture-state');
  if (!box) return;
  const tones = {
    busy: ['rgba(245,200,66,0.06)', 'rgba(245,200,66,0.25)'],
    good: ['rgba(34,197,94,0.1)', 'rgba(34,197,94,0.3)'],
    bad: ['rgba(220,38,38,0.08)', 'rgba(220,38,38,0.3)']
  };
  const [bg, border] = tones[tone] || tones.busy;
  box.innerHTML = html;
  box.style.background = bg;
  box.style.borderColor = border;
}

let captureRun = 0;

// Read GPS for up to 10 s and fill the latitude/longitude boxes with the best reading
async function captureIntoForm() {
  const run = ++captureRun;
  setCaptureStatus(`<div style="display:flex; align-items:center; gap:8px; font-size:12px;"><div class="spinner" style="width:16px; height:16px; border-width:2px;"></div><span id="sl-capture-text">Finding this phone's location…</span></div>`, 'busy');

  const fill = reading => {
    if (run !== captureRun) return;
    const latEl = document.getElementById('sl-lat');
    const lngEl = document.getElementById('sl-lng');
    if (latEl) latEl.value = reading.lat.toFixed(6);
    if (lngEl) lngEl.value = reading.lng.toFixed(6);
    const text = document.getElementById('sl-capture-text');
    if (text) text.textContent = `Improving accuracy… ±${formatDistance(reading.accuracy)}`;
  };

  const best = await sampleBestPosition(10000, fill);
  if (run !== captureRun || !document.getElementById('sl-capture-state')) return;
  window._shopLocationCaptureAccuracy = best.error ? null : best.accuracy;

  if (best.error) {
    setCaptureStatus(`<div style="font-size:12px; color:#dc2626; display:flex; gap:6px; align-items:flex-start;"><i class="ti ti-alert-triangle" style="margin-top:2px;"></i><span>${LOCATION_ERRORS[best.error]} You can also paste the shop's coordinates from Google Maps below.</span></div>`, 'bad');
    return;
  }

  fill(best);
  const precise = best.accuracy <= 50;
  setCaptureStatus(`<div style="font-size:12px; display:flex; gap:6px; align-items:center; color:${precise ? '#15803d' : '#b45309'};"><i class="ti ${precise ? 'ti-circle-check' : 'ti-alert-triangle'}"></i><span>Location found (±${formatDistance(best.accuracy)})${precise ? '' : '. That\'s not very precise; try again near a window, or paste from Google Maps'}</span></div>`, precise ? 'good' : 'bad');
}

/**
 * Set or edit the shop location. Reads this phone's GPS straight away when no location is set yet.
 */
export function openShopLocationModal() {
  const config = getShopLocation();
  const isSet = isLocationSet(config);
  const radius = Number(config.radius_m) || DEFAULT_RADIUS_M;
  window._shopLocationCaptureAccuracy = isSet ? config.captured_accuracy : null;

  showModal('Shop Location', `
    <div style="font-size:12px; color:var(--text-muted, #94a3b8); margin:0 0 12px; line-height:1.5;">
      Stand inside the salon and tap <strong>Use this phone's location</strong>. Staff can check in when they're within the distance below.
    </div>

    <div id="sl-capture-state" style="padding:12px; border:1px solid rgba(245,200,66,0.25); background:rgba(245,200,66,0.06); border-radius:10px; margin-bottom:12px;">
      <div style="font-size:12px;">${isSet
        ? `Set on ${config.captured_at ? new Date(config.captured_at).toLocaleDateString('en-IN') : '—'}${config.captured_accuracy ? ` (±${formatDistance(config.captured_accuracy)})` : ''}`
        : 'Not set yet'}</div>
    </div>
    <button type="button" class="btn btn-outline" onclick="window.captureShopLocationIntoForm()" style="width:100%; margin-bottom:14px; display:inline-flex; align-items:center; justify-content:center; gap:6px;">
      <i class="ti ti-current-location"></i> Use this phone's location
    </button>

    <div class="form-group">
      <label class="form-label" style="font-weight:600;">Shop name</label>
      <input class="form-input" id="sl-label" value="${escapeHtml(config.label || DEFAULT_LOCATION.label)}">
    </div>

    <div style="display:flex; gap:10px;">
      <div class="form-group" style="flex:1;">
        <label class="form-label" style="font-weight:600;">Latitude *</label>
        <input class="form-input" id="sl-lat" inputmode="decimal" value="${isSet ? config.lat : ''}" placeholder="11.016800" onchange="window.splitPastedShopCoordinates()" style="font-family:monospace;">
      </div>
      <div class="form-group" style="flex:1;">
        <label class="form-label" style="font-weight:600;">Longitude *</label>
        <input class="form-input" id="sl-lng" inputmode="decimal" value="${isSet ? config.lng : ''}" placeholder="76.955800" style="font-family:monospace;">
      </div>
    </div>
    <div style="font-size:10.5px; color:var(--text-muted, #94a3b8); margin:-8px 0 12px;">Or paste "lat, lng" from Google Maps into Latitude</div>

    <div class="form-group">
      <label class="form-label" style="font-weight:600;">Check-in allowed within</label>
      <select class="form-input form-select" id="sl-radius">
        ${RADIUS_CHOICES.map(r => `<option value="${r}" ${r === radius ? 'selected' : ''}>${r} m of the shop${r === DEFAULT_RADIUS_M ? ' (recommended)' : ''}</option>`).join('')}
      </select>
    </div>

    <label style="display:flex; align-items:flex-start; gap:8px; cursor:pointer; font-size:12px; margin:0;">
      <input type="checkbox" id="sl-enforce" ${config.enforce !== false ? 'checked' : ''} style="width:16px; height:16px; accent-color:#d97706; margin-top:1px;">
      <span><strong>Check location at check-in</strong><br><span style="color:var(--text-muted, #94a3b8);">Turn off to let staff check in from anywhere (e.g. a day of outside events)</span></span>
    </label>
  `, async () => {
    splitPastedCoordinates();
    const label = document.getElementById('sl-label')?.value.trim() || DEFAULT_LOCATION.label;
    const lat = Number(document.getElementById('sl-lat')?.value.trim());
    const lng = Number(document.getElementById('sl-lng')?.value.trim());
    const radiusM = Number(document.getElementById('sl-radius')?.value) || DEFAULT_RADIUS_M;
    const enforce = document.getElementById('sl-enforce')?.checked ?? true;
    const latText = document.getElementById('sl-lat')?.value.trim();
    const lngText = document.getElementById('sl-lng')?.value.trim();

    if (!latText || !lngText || !isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      showToast('Tap "Use this phone\'s location" at the salon, or paste the coordinates from Google Maps', 'error');
      resetModalSaveButton(SAVE_HTML);
      return;
    }

    const moved = !isSet || lat !== Number(config.lat) || lng !== Number(config.lng);
    const { shared } = await saveShopLocation({
      label,
      lat,
      lng,
      radius_m: radiusM,
      enforce,
      ...(moved ? {
        captured_at: new Date().toISOString(),
        captured_accuracy: window._shopLocationCaptureAccuracy || null,
        captured_by: 'Owner (Kalai)'
      } : {})
    });

    captureRun++;
    stopSampling();
    closeModal();
    showToast(shared ? 'Shop location saved' : NOT_SHARED_MESSAGE, shared ? 'success' : 'error');
    if (typeof window.render === 'function') await window.render();
  });

  if (!isSet) setTimeout(captureIntoForm, 50);
}

/**
 * Quick check-in / check-out from the Attendance tab, with the location checked first
 */
export async function openQuickPunchModal(employees = window._cachedEmployees || []) {
  if (!employees.length) {
    showToast('No employees registered in system.', 'error');
    return;
  }

  showModal('Quick Employee Attendance Punch', `
    <div style="padding: 12px; background: rgba(245,200,66,0.06); border: 1px solid rgba(245,200,66,0.2); border-radius: 10px; margin-bottom: 16px;" id="qp-location-box">
      <div style="display:flex; align-items:center; gap:8px; font-size:12px; color:var(--text-secondary, #cbd5e1);">
        <div class="spinner" style="width:16px; height:16px; border-width:2px;"></div>
        <span>Checking this phone is at the shop…</span>
      </div>
    </div>

    <div class="form-group">
      <label class="form-label" style="font-weight:600;">Select Employee *</label>
      <select class="form-input form-select" id="qp-emp-select" style="font-size:13px; font-weight:600;">
        ${employees.map(e => `<option value="${e.id}">${escapeHtml(e.name)} (${escapeHtml(e.emp_id || 'ID: Staff')})</option>`).join('')}
      </select>
    </div>

    <div class="form-group">
      <label class="form-label" style="font-weight:600;">Punch Type</label>
      <select class="form-input form-select" id="qp-punch-type">
        <option value="checkin">🟢 Check In (Start Shift)</option>
        <option value="checkout">🔴 Check Out (End Shift)</option>
      </select>
    </div>
  `, async () => {
    const empId = document.getElementById('qp-emp-select')?.value;
    const punchType = document.getElementById('qp-punch-type')?.value;
    if (!empId) {
      showToast('Please select an employee', 'error');
      resetModalSaveButton(SAVE_HTML);
      return;
    }

    if (punchType === 'checkin') {
      const done = await handleLocationCheckIn(empId);
      if (!done) resetModalSaveButton(SAVE_HTML);
    } else {
      const attendance = window._cachedAttendance || [];
      const todayStr = new Date().toLocaleDateString('sv-SE');
      const activeLog = attendance.find(a => a.employee_id === empId && a.date === todayStr && a.check_in && !a.check_out);
      if (!activeLog) {
        showToast('No active check-in found for this employee today.', 'error');
        resetModalSaveButton(SAVE_HTML);
        return;
      }
      await saveAttendance({ ...activeLog, check_out: new Date().toISOString() });
      showToast('Checked out successfully!');
      closeModal();
      if (typeof window.render === 'function') await window.render();
    }
  });

  setTimeout(async () => {
    const verify = await verifyShopLocation();
    const box = document.getElementById('qp-location-box');
    if (!box) return;
    const ok = verify.isVerified;
    box.innerHTML = `
      <div style="display:flex; align-items:center; gap:6px; font-weight:600; font-size:12.5px; color:${ok ? '#22c55e' : '#ef4444'};">
        <i class="ti ${ok ? 'ti-map-pin-check' : 'ti-map-pin-off'}"></i> ${escapeHtml(verify.reason)}
      </div>`;
    box.style.background = ok ? 'rgba(34,197,94,0.12)' : 'rgba(220,38,38,0.1)';
    box.style.borderColor = ok ? 'rgba(34,197,94,0.35)' : 'rgba(220,38,38,0.3)';
  }, 50);
}

let checkInInProgress = false;

/**
 * Handle a location-checked check in for an employee
 */
export async function handleLocationCheckIn(empId, isOwnerOverride = false) {
  // A second tap while the first is still being verified would save the day twice
  if (checkInInProgress) return false;
  checkInInProgress = true;
  try {
    return await checkInEmployee(empId, isOwnerOverride);
  } finally {
    checkInInProgress = false;
  }
}

async function checkInEmployee(empId, isOwnerOverride) {
  const todayStr = new Date().toLocaleDateString('sv-SE');
  const todayLog = (await fetchAttendance()).find(a => a.employee_id === empId && a.date === todayStr && a.check_in);
  if (todayLog) {
    const checkInTime = new Date(todayLog.check_in).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
    showToast(todayLog.status === 'Pending'
      ? `Today's check-in (${checkInTime}) is waiting for the owner's approval`
      : `Already checked in today at ${checkInTime}`, 'error');
    return false;
  }

  showToast('Checking your location…');
  const verify = await verifyShopLocation();

  // Staff away from the shop can still check in by giving a reason; it counts once the owner approves
  if (!verify.isVerified && state.userRole === 'employee') {
    openOffLocationCheckInModal(empId, todayStr, verify);
    return false;
  }

  if (!verify.isVerified && !isOwnerOverride) {
    showModal('Check-In Blocked', `
      <div style="text-align:center; padding: 10px 0 6px;">
        <div style="width:54px; height:54px; border-radius:50%; background:rgba(220,38,38,0.12); color:#ef4444; display:inline-flex; align-items:center; justify-content:center; font-size:26px; margin-bottom:10px;">
          <i class="ti ti-map-pin-off"></i>
        </div>
        <h3 style="font-size:16px; font-weight:700; color:#ef4444; margin:0 0 6px;">${verify.configured ? 'Not at the shop' : 'Shop location not set'}</h3>
        <p style="font-size:12.5px; color:var(--text-muted, #64748b); margin:0; line-height:1.5;">${escapeHtml(verify.reason)}</p>
      </div>
    `, () => closeModal());

    const saveBtn = document.getElementById('modal-save-btn');
    if (saveBtn) saveBtn.style.display = 'none';
    const cancelBtn = document.querySelector('#modal-container .btn-outline');
    if (cancelBtn) cancelBtn.textContent = 'Got It';
    return false;
  }

  const emp = (window._cachedEmployees || []).find(e => e.id === empId);
  const status = getCheckInStatus(emp, new Date());

  // Only a real match is recorded as "Location Verified" (the attendance log shows the badge from this)
  const notesText = !verify.isVerified
    ? `Owner Override (${describeVerify(verify)})`
    : verify.enforced
      ? `${VERIFIED_NOTE} · ${describeVerify(verify)}`
      : 'Location not checked (check turned off by owner)';

  const result = await saveAttendance({
    employee_id: empId,
    date: todayStr,
    check_in: new Date().toISOString(),
    status,
    notes: notesText
  });

  if (result) {
    closeModal();
    showToast(status === 'Late' ? '⏰ Checked in! Marked as Late Entry' : '🎉 Checked in at the shop!');
    if (typeof window.render === 'function') await window.render();
    return true;
  }
  return false;
}

// Present or Late, from the employee's shift start and the time they checked in
function getCheckInStatus(emp, checkInTime) {
  if (!emp || !emp.shift_start) return 'Present';
  const [shHour, shMin] = emp.shift_start.split(':').map(Number);
  const shiftTime = new Date(checkInTime);
  shiftTime.setHours(shHour, shMin, 0, 0);
  return checkInTime > shiftTime ? 'Late' : 'Present';
}

// Check-ins away from the shop are saved with status 'Pending' and notes "Off Location · Reason: … · Distance: …".
// Older ones made under the WiFi check read "Off WiFi · Reason: … · Network: …".
// The owner's decision is put in front of the notes, and the status becomes Present/Late or Rejected.
const VERIFIED_NOTE = 'Location Verified';
const OFF_SITE_NOTE = 'Off Location';
const OFF_SITE_PREFIXES = [OFF_SITE_NOTE, 'Off WiFi'];
const OFF_SITE_DETAIL_SEPARATORS = [' · Distance: ', ' · Network: '];

export function getOffSiteReason(notes) {
  const text = String(notes || '');
  for (const prefix of OFF_SITE_PREFIXES) {
    const marker = `${prefix} · Reason: `;
    const start = text.indexOf(marker);
    if (start < 0) continue;
    const reasonStart = start + marker.length;
    const end = Math.max(...OFF_SITE_DETAIL_SEPARATORS.map(sep => text.lastIndexOf(sep)));
    return text.slice(reasonStart, end > reasonStart ? end : undefined);
  }
  return '';
}

// 'location' / 'off-location' / 'wifi' / 'off-wifi' / 'manual', for the attendance log badge
export function getCheckInMethod(notes) {
  const text = String(notes || '').toLowerCase();
  if (text.includes('off location')) return 'off-location';
  if (text.includes('off wifi')) return 'off-wifi';
  if (text.startsWith('location verified') || text.startsWith('marked at shop')) return 'location';
  if (text.startsWith('wifi verified')) return 'wifi';
  return 'manual';
}

const SEND_FOR_APPROVAL_HTML = '<i class="ti ti-send"></i> Send for Approval';

function openOffLocationCheckInModal(empId, todayStr, verify) {
  showModal('Check In Away From Shop', `
    <div style="text-align:center; padding: 4px 0 14px;">
      <div style="width:50px; height:50px; border-radius:50%; background:rgba(217,119,6,0.12); color:#d97706; display:inline-flex; align-items:center; justify-content:center; font-size:24px; margin-bottom:10px;">
        <i class="ti ti-map-pin-off"></i>
      </div>
      <p style="font-size:13px; margin:0; line-height:1.5;">${escapeHtml(verify.reason)}</p>
    </div>
    <div class="form-group" style="margin-bottom:0;">
      <label class="form-label">Why are you checking in away from the shop? *</label>
      <textarea class="form-input" id="ol-reason" rows="3" placeholder="e.g. Bridal makeup at the client's home"></textarea>
      <div style="font-size:11px; color:var(--text-muted, #94a3b8); margin-top:4px;">It counts as attendance once the owner approves it.</div>
    </div>
  `, async () => {
    const reason = document.getElementById('ol-reason').value.trim();
    if (reason.length < 3) {
      showToast('Please write why you are checking in away from the shop', 'error');
      resetModalSaveButton(SEND_FOR_APPROVAL_HTML);
      return;
    }

    const result = await saveAttendance({
      employee_id: empId,
      date: todayStr,
      check_in: new Date().toISOString(),
      status: 'Pending',
      notes: `${OFF_SITE_NOTE} · Reason: ${reason} · Distance: ${describeVerify(verify)}`
    });

    if (result) {
      closeModal();
      showToast('Check-in sent to the owner for approval');
      if (typeof window.render === 'function') await window.render();
    } else {
      showToast('Could not send the check-in. Please try again.', 'error');
      resetModalSaveButton(SEND_FOR_APPROVAL_HTML);
    }
  });

  resetModalSaveButton(SEND_FOR_APPROVAL_HTML);
}

async function findPendingCheckIn(logId) {
  const log = (await fetchAttendance()).find(a => a.id === logId);
  if (!log || log.status !== 'Pending') {
    showToast('This check-in was already decided', 'error');
    if (typeof window.render === 'function') await window.render();
    return null;
  }
  return log;
}

/**
 * Owner approves a check-in made away from the shop: it counts as Present or Late from the time they checked in
 */
export async function approveOffSiteCheckIn(logId) {
  const log = await findPendingCheckIn(logId);
  if (!log) return false;

  const emp = (await fetchEmployees().catch(() => [])).find(e => e.id === log.employee_id);
  const result = await saveAttendance({
    ...log,
    status: getCheckInStatus(emp, new Date(log.check_in)),
    notes: `Approved by owner · ${log.notes}`
  });
  if (!result) return false;

  showToast('Check-in approved');
  if (typeof window.render === 'function') await window.render();
  return true;
}

/**
 * Owner rejects a check-in made away from the shop: it stays in the log but never counts as attendance
 */
export async function rejectOffSiteCheckIn(logId) {
  const confirmed = await showConfirmDelete('Don\'t Approve Check-In', 'This day will not count as attendance for this employee.', 'Don\'t Approve');
  if (!confirmed) return false;

  const log = await findPendingCheckIn(logId);
  if (!log) return false;

  const result = await saveAttendance({ ...log, status: 'Rejected', notes: `Not approved by owner · ${log.notes}` });
  if (!result) return false;

  showToast('Check-in not approved');
  if (typeof window.render === 'function') await window.render();
  return true;
}

/**
 * Shop location card on the Attendance tab
 */
export function renderLocationAttendanceCard() {
  const config = getShopLocation();
  const isSet = isLocationSet(config);
  const radius = Number(config.radius_m) || DEFAULT_RADIUS_M;
  const summary = !isSet
    ? 'Not set yet, so staff can\'t check in at the shop'
    : config.enforce === false
      ? 'Location check is off · staff can check in from anywhere'
      : `Staff check in within ${radius} m of ${escapeHtml(config.label || 'the shop')}`;

  return `
  <div class="card location-attendance-card" style="padding:16px 20px; margin-bottom:20px;">
    <div style="display:flex; justify-content:space-between; align-items:center; gap:14px; flex-wrap:wrap;">
      <div style="display:flex; align-items:flex-start; gap:12px; flex:1; min-width:240px;">
        <div style="width:40px; height:40px; border-radius:10px; background:rgba(245,200,66,0.15); display:flex; align-items:center; justify-content:center; color:#d97706; font-size:21px; flex-shrink:0;">
          <i class="ti ti-map-pin"></i>
        </div>
        <div style="flex:1; min-width:0;">
          <h3 class="location-card-title" style="font-size:15px; font-weight:700; margin:0;">Shop Location Check-In</h3>
          <div style="font-size:12px; color:var(--text-muted, #94a3b8); margin-top:2px;">${summary}</div>
          <div id="location-live-status" style="margin-top:8px; font-size:11.5px; font-weight:600; display:flex; align-items:center; gap:6px; color:var(--text-muted, #94a3b8);"></div>
        </div>
      </div>
      <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
        <button class="btn ${isSet ? 'btn-outline' : 'btn-gold'}" onclick="window.openShopLocationModal()" style="font-size:12px; padding:6px 14px; border-radius:8px; display:inline-flex; align-items:center; gap:6px;">
          <i class="ti ${isSet ? 'ti-settings' : 'ti-current-location'}"></i> ${isSet ? 'Shop Location' : 'Set Shop Location'}
        </button>
        <button class="btn btn-outline" onclick="window.openQuickPunchModal()" style="font-size:12px; padding:6px 14px; border-radius:8px; display:inline-flex; align-items:center; gap:6px;">
          <i class="ti ti-clock-check"></i> Punch Check-In
        </button>
      </div>
    </div>
  </div>
  `;
}

function setLiveStatus(html, color) {
  const el = document.getElementById('location-live-status');
  if (!el) return;
  el.innerHTML = html;
  el.style.color = color || '';
}

/**
 * Show on the card whether this phone is at the shop. Only reads GPS on its own when location permission is
 * already granted, so opening the tab never pops a permission prompt.
 */
export function initLiveLocationStatus() {
  setTimeout(async () => {
    if (!document.getElementById('location-live-status')) return;
    const config = getShopLocation();
    if (!isLocationSet(config)) return;

    if (window._shopLocationShareState !== 'shared') {
      setLiveStatus(window._shopLocationShareState === 'unavailable'
        ? '<i class="ti ti-alert-triangle"></i> Staff phones can\'t read the shop location. Run shop_settings_migration.sql in Supabase, then save the shop location again.'
        : '<i class="ti ti-alert-triangle"></i> Saved on this phone only, so staff can\'t check in. Open Shop Location and save it again.', '#b45309');
      return;
    }
    if (config.enforce === false) return;

    let permission = 'prompt';
    try {
      permission = (await navigator.permissions.query({ name: 'geolocation' })).state;
    } catch (e) {}

    if (permission !== 'granted') {
      setLiveStatus('<a href="#" onclick="event.preventDefault(); window.checkLiveLocationStatus()" style="color:#d97706;"><i class="ti ti-current-location"></i> Check if this phone is at the shop</a>');
      return;
    }
    checkLiveLocationStatus();
  }, 100);
}

export async function checkLiveLocationStatus() {
  setLiveStatus('<div class="spinner" style="width:12px; height:12px; border-width:2px;"></div> Checking this phone\'s location…');
  const verify = await verifyShopLocation();
  setLiveStatus(
    `<i class="ti ${verify.isVerified ? 'ti-map-pin-check' : 'ti-map-pin-off'}"></i> ${escapeHtml(verify.isVerified ? `This phone is at the shop (${formatDistance(verify.distance)})` : verify.reason)}`,
    verify.isVerified ? '#15803d' : '#dc2626'
  );
}

// Window bindings
window.openShopLocationModal = openShopLocationModal;
window.captureShopLocationIntoForm = captureIntoForm;
window.splitPastedShopCoordinates = splitPastedCoordinates;
window.openQuickPunchModal = openQuickPunchModal;
window.handleLocationCheckIn = handleLocationCheckIn;
window.approveOffSiteCheckIn = approveOffSiteCheckIn;
window.rejectOffSiteCheckIn = rejectOffSiteCheckIn;
window.verifyShopLocation = verifyShopLocation;
window.getShopLocation = getShopLocation;
window.loadShopLocation = loadShopLocation;
window.checkLiveLocationStatus = checkLiveLocationStatus;
