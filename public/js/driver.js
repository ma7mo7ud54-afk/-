// ---------- مشاركة موقع السواق ----------
let watchId = null;
let sharingRideId = null;
let lastSentAt = 0;

function startSharing(rideId) {
  if (!navigator.geolocation) {
    alert('المتصفح مش بيدعم تحديد الموقع');
    return;
  }
  stopSharing();
  sharingRideId = rideId;

  watchId = navigator.geolocation.watchPosition(
    (pos) => {
      // نبعت كل 5 ثواني بس عشان ما نضغطش السيرفر
      const now = Date.now();
      if (now - lastSentAt < 5000) return;
      lastSentAt = now;
      sendLocation(rideId, pos.coords.latitude, pos.coords.longitude);
    },
    () => alert('مقدرناش نحدد موقعك، اتأكد إنك سامح للموقع'),
    { enableHighAccuracy: true, maximumAge: 2000 }
  );

  loadDriverRides();
}

function stopSharing() {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  sharingRideId = null;
}

async function sendLocation(rideId, lat, lng) {
  const token = localStorage.getItem('sikka_token');
  try {
    await fetch(`/api/rides/${rideId}/location`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
      },
      body: JSON.stringify({ lat, lng }),
    });
  } catch {
    // لو فشل الإرسال مرة، هنحاول تاني في التحديث الجاي
  }
}

// ---------- الرحلات المتاحة ----------
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-go="drivers"]')) setTimeout(loadAvailableRides, 50);
});

async function loadAvailableRides() {
  const list = document.getElementById('driversList');
  const token = localStorage.getItem('sikka_token');
  list.innerHTML = '<p class="muted center">جاري التحميل...</p>';

  try {
    const res = await fetch('/api/rides/available', {
      headers: { Authorization: 'Bearer ' + token },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'حصلت مشكلة في تحميل الرحلات');

    list.innerHTML = '';
    const av=document.getElementById('driverAvailStat'); if(av) av.textContent=data.rides.length;
    loadDriverEarnings(token);
    if (data.driver_online === false) {
      list.innerHTML = '<p class="muted center">انت غير متصل، فعّل استقبال الطلبات من الرئيسية عشان توصلك الطلبات الجاية</p>';
      return;
    }
    if (data.rides.length === 0) {
      list.innerHTML = '<p class="muted center">مفيش رحلات متاحة دلوقتي</p>';
      return;
    }
    data.rides.forEach((ride) => list.appendChild(buildAvailableCard(ride)));
  } catch (err) {
    list.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'error center';
    p.textContent = err.message;
    list.appendChild(p);
  }
}

function buildAvailableCard(ride) {
  const card = document.createElement('div');
  card.className = 'card driver-ride-card';
  card.dataset.rideId = ride.id;
  card.dataset.rideStatus = ride.status || 'requested';
  card.dataset.rideRole = 'driver-available';
  if (ride.driver_earning != null) card.dataset.driverEarning = ride.driver_earning;
  if (ride.commission_percent != null) card.dataset.commissionPercent = ride.commission_percent;
  card.style.marginBottom = '12px';

  const title = document.createElement('div');
  title.style.fontWeight = '700';
  title.style.color = 'var(--red-dark)';
  title.textContent = `مشوار ${(ride.route_distance_km ?? ride.distance_km).toFixed(1)} كم — ${ride.final_price ?? ride.price} جنيه — ${ride.payment_method === 'wallet' ? 'محفظة' : 'كاش'}`;

  const meta = document.createElement('div');
  meta.className = 'muted';
  meta.style.margin = '6px 0 10px';
  const date = new Date(ride.created_at);
  meta.textContent = `${window.sikkaRidePlaceLabel(ride, 'pickup')} ← ${window.sikkaRidePlaceLabel(ride, 'dest')}${ride.route_duration_min ? ` — ${Math.round(ride.route_duration_min)} دقيقة` : ''} — ${date.toLocaleString('ar-EG')}`;
  const earn = document.createElement('div');
  earn.className = 'muted'; earn.style.margin = '6px 0 10px';
  earn.textContent = [
    `سعر العميل ${ride.price} جنيه`,
    ride.driver_earning != null ? `صافيك ${ride.driver_earning} جنيه بعد عمولة ${ride.commission_percent}%` : null,
    ride.pickup_distance_km != null ? `الالتقاط على بعد ${ride.pickup_distance_km} كم` : null,
    ride.is_scheduled ? `مجدولة ${new Date(ride.scheduled_for).toLocaleString('ar-EG')}` : null,
    ride.directed_to_me ? 'موجهة ليك الأول' : null,
    ride.stops?.length ? `محطات: ${ride.stops.map((st) => st.label).join(' ← ')}` : null,
    ride.preference_labels?.length ? ride.preference_labels.join('، ') : null,
    ride.rider_rating ? `تقييم الراكب ★ ${Number(ride.rider_rating).toFixed(2)} (${ride.rider_ratings_count})` : null,
  ].filter(Boolean).join(' • ');

  const btn = document.createElement('button');
  btn.className = 'btn-primary driver-accept-btn';
  btn.textContent = `اقبل بسعر العميل ${ride.price} جنيه`;
  btn.addEventListener('click', () => acceptRide(ride.id, btn));

  card.appendChild(title);
  card.appendChild(meta);
  if (ride.status === 'completed') card.appendChild(buildDriverRatingBlock(ride));
  card.appendChild(earn);
  card.appendChild(btn);
  const offerRow = document.createElement('div'); offerRow.className = 'offer-row';
  const input = document.createElement('input'); input.type = 'number'; input.min = '5'; input.step = '1';
  input.value = ride.my_offer_price || ''; input.placeholder = 'اكتب سعرك'; input.setAttribute('aria-label', 'عرض السعر بالجنيه');
  const offerBtn = document.createElement('button'); offerBtn.className = 'btn-outline small';
  offerBtn.textContent = ride.my_offer_price ? 'تحديث سعرك' : 'اعرض سعر تاني';
  offerBtn.addEventListener('click', () => sendOffer(ride.id, input, offerBtn));
  offerRow.append(input, offerBtn); card.appendChild(offerRow);
  return card;
}

// ---------- بوابة التتبع قبل قبول أي طلب ----------
// السائق ما يقدرش يقبل طلب ولا يعرض سعر غير لما يشغّل التتبع على
// جهازه: إذن الموقع شغال وموقعه بيتحدد فعلًا وبيتابع لحظة بلحظة.
let driverTrackingWatchId = null;
let driverTrackingPos = null;

function driverTrackingOn() {
  return driverTrackingWatchId !== null && Boolean(driverTrackingPos);
}

function ensureDriverTracking() {
  if (driverTrackingOn()) return Promise.resolve(true);
  if (!navigator.geolocation) {
    alert('جهازك مش بيدعم تحديد الموقع، فمش هتقدر تقبل طلبات من غير تتبع.');
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok) => { if (!settled) { settled = true; resolve(ok); } };
    driverTrackingWatchId = navigator.geolocation.watchPosition(
      (pos) => {
        driverTrackingPos = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          at: Date.now(),
        };
        window.sikkaDriverTrackingPos = driverTrackingPos;
        done(true);
      },
      () => {
        if (driverTrackingWatchId !== null) navigator.geolocation.clearWatch(driverTrackingWatchId);
        driverTrackingWatchId = null;
        driverTrackingPos = null;
        alert('لازم تشغّل التتبع وتسمح بموقعك على جهازك الأول عشان تقدر تقبل أي طلب.');
        done(false);
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
    );
    setTimeout(() => done(driverTrackingOn()), 16000);
  });
}
window.ensureDriverTracking = ensureDriverTracking;

// ---------- خريطة الكابتن: مكانه -> العميل -> الوجهة ----------
let driverRouteMap = null;
let driverRouteLayer = null;
let driverRouteRide = null;
let driverRouteSeq = 0;
let driverRouteTimer = null;
let driverRouteLastPosKey = '';

function driverRoutePoint(lat, lng) {
  const point = { lat: Number(lat), lng: Number(lng) };
  return Number.isFinite(point.lat) && Number.isFinite(point.lng) &&
    point.lat >= 21.99 && point.lat <= 31.67 && point.lng >= 24.70 && point.lng <= 36.90
    ? point : null;
}

function currentDriverRoutePoint(ride) {
  return driverRoutePoint(driverTrackingPos?.lat, driverTrackingPos?.lng) ||
    driverRoutePoint(window.sikkaDriverTrackingPos?.lat, window.sikkaDriverTrackingPos?.lng) ||
    driverRoutePoint(ride?.driver_lat, ride?.driver_lng);
}

function driverRoutePinIcon(kind) {
  return L.divIcon({
    className: 'track-pin-icon',
    html: '<span class="track-pin track-pin-' + kind + '" aria-hidden="true"></span>',
    iconSize: [34, 34],
    iconAnchor: [17, 32],
  });
}

function addDriverRouteMarker(point, kind, label, direction = 'top') {
  return L.marker([point.lat, point.lng], { icon: driverRoutePinIcon(kind), keyboard: false })
    .addTo(driverRouteLayer)
    .bindTooltip(label, {
      permanent: true,
      direction,
      offset: direction === 'left' ? [-18, -18] : direction === 'bottom' ? [0, 18] : [0, -34],
      className: 'driver-route-label',
    });
}

async function fetchDriverRouteLeg(from, to) {
  const fallback = {
    geometry: [[from.lat, from.lng], [to.lat, to.lng]],
    distance_km: null,
    duration_min: null,
  };
  try {
    const data = await window.authFetch('/api/geo/route', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pickup: from, dest: to }),
    });
    return Array.isArray(data.geometry) && data.geometry.length > 1 ? data : fallback;
  } catch {
    return fallback;
  }
}

function driverRouteLegText(label, route) {
  if (!route || !Number.isFinite(Number(route.distance_km))) return label + ': الطريق باين على الخريطة';
  const km = Number(route.distance_km).toFixed(1);
  const mins = Number.isFinite(Number(route.duration_min))
    ? ' — حوالي ' + Math.max(1, Math.round(Number(route.duration_min))) + ' دقيقة'
    : '';
  return label + ': ' + km + ' كم' + mins;
}

function stopDriverRoutePolling() {
  if (driverRouteTimer) clearInterval(driverRouteTimer);
  driverRouteTimer = null;
}

function hideDriverRouteMap() {
  stopDriverRoutePolling();
  driverRouteRide = null;
  driverRouteSeq += 1;
  const card = document.getElementById('driverRouteCard');
  if (card) card.hidden = true;
}

async function renderDriverRouteMap(ride, options = {}) {
  const card = document.getElementById('driverRouteCard');
  const status = document.getElementById('driverRouteStatus');
  const title = document.getElementById('driverRouteTitle');
  const pickupLeg = document.getElementById('driverRoutePickupLeg');
  const destLeg = document.getElementById('driverRouteDestLeg');
  if (!card || !ride || !['accepted', 'arrived', 'started'].includes(ride.status)) {
    hideDriverRouteMap();
    return;
  }
  driverRouteRide = ride;
  card.hidden = false;
  if (title) {
    title.textContent = ride.status === 'started'
      ? 'الطريق للوجهة: ' + (window.sikkaRidePlaceLabel(ride, 'dest'))
      : 'من مكانك للعميل: ' + (window.sikkaRidePlaceLabel(ride, 'pickup'));
  }
  if (typeof L === 'undefined') {
    if (status) status.textContent = 'الخريطة بتحمّل دلوقتي...';
    const leaflet = await window.ensureSikkaLeaflet?.().catch(() => null);
    if (!leaflet || driverRouteRide?.id !== ride.id) {
      if (status) status.textContent = 'معرفناش نحمّل الخريطة، اتأكد من النت وافتح رحلاتي تاني.';
      return;
    }
    return renderDriverRouteMap(ride, options);
  }

  const pickup = driverRoutePoint(ride.pickup_lat, ride.pickup_lng);
  const dest = driverRoutePoint(ride.dest_lat, ride.dest_lng);
  const current = currentDriverRoutePoint(ride);
  if (!pickup || !dest) {
    if (status) status.textContent = 'إحداثيات الرحلة مش متاحة على الخريطة دلوقتي.';
    return;
  }

  if (!driverRouteMap) {
    const mapOptions = window.SikkaEgyptMap?.options() || {
      minZoom: 5,
      maxBounds: [[21.99, 24.70], [31.67, 36.90]],
      maxBoundsViscosity: 1.0,
      worldCopyJump: false,
    };
    driverRouteMap = (window.SikkaEgyptMap?.restrict || ((m) => m))(
      L.map('driverRouteMap', mapOptions).setView([pickup.lat, pickup.lng], 14)
    );
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      minZoom: 5,
      maxZoom: 19,
      bounds: window.SikkaEgyptMap?.bounds || [[21.99, 24.70], [31.67, 36.90]],
      attribution: '&copy; OpenStreetMap',
    }).addTo(driverRouteMap);
    driverRouteLayer = L.layerGroup().addTo(driverRouteMap);
    window.driverRouteMap = driverRouteMap;
  }

  const seq = ++driverRouteSeq;
  if (status) status.textContent = current
    ? 'برسم الطريق من مكانك للعميل وبعدين للوجهة...'
    : 'الطريق من العميل للوجهة باين. دوس «حدّد مكاني» عشان يظهر طريقك للعميل.';
  const [toPickupRoute, toDestRoute, currentToDestRoute] = await Promise.all([
    current && ride.status !== 'started' ? fetchDriverRouteLeg(current, pickup) : Promise.resolve(null),
    fetchDriverRouteLeg(pickup, dest),
    current && ride.status === 'started' ? fetchDriverRouteLeg(current, dest) : Promise.resolve(null),
  ]);
  if (seq !== driverRouteSeq || driverRouteRide?.id !== ride.id) return;

  driverRouteLayer.clearLayers();
  const boundsPoints = [[pickup.lat, pickup.lng], [dest.lat, dest.lng]];
  if (current) boundsPoints.push([current.lat, current.lng]);

  // العميل -> الوجهة: أحمر متقطع قبل بدء الرحلة عشان يبقى واضح إنه الجزء اللي جاي.
  L.polyline(toDestRoute.geometry, {
    color: '#e8112d',
    weight: ride.status === 'started' ? 5 : 8,
    opacity: ride.status === 'started' ? 0.45 : 0.95,
    dashArray: ride.status === 'started' ? '2 10' : '10 8',
    lineCap: 'round',
    lineJoin: 'round',
    interactive: false,
  }).addTo(driverRouteLayer);

  if (toPickupRoute) {
    L.polyline(toPickupRoute.geometry, {
      color: '#123a7a', weight: 6, opacity: 0.96,
      lineCap: 'round', lineJoin: 'round', interactive: false,
    }).addTo(driverRouteLayer);
  }
  if (currentToDestRoute) {
    L.polyline(currentToDestRoute.geometry, {
      color: '#e8112d', weight: 8, opacity: 0.98,
      lineCap: 'round', lineJoin: 'round', interactive: false,
    }).addTo(driverRouteLayer);
  }

  if (current) addDriverRouteMarker(current, 'driver', 'مكانك', 'left');
  addDriverRouteMarker(pickup, 'pickup', 'العميل', 'bottom');
  addDriverRouteMarker(dest, 'dest', 'الوجهة');

  if (pickupLeg) {
    pickupLeg.textContent = current
      ? driverRouteLegText('لحد العميل', toPickupRoute || currentToDestRoute)
      : 'لحد العميل: حدّد مكانك الأول';
  }
  if (destLeg) destLeg.textContent = driverRouteLegText('من العميل للوجهة', toDestRoute);
  if (status) {
    status.textContent = ride.status === 'started'
      ? 'الخط الأحمر المتصل هو طريقك الحالي للوجهة.'
      : current
        ? 'الخط الكحلي لحد العميل، والأحمر المتقطع من العميل للوجهة.'
        : 'دوس «حدّد مكاني» وشغّل التتبع عشان الخط الكحلي لحد العميل يظهر.';
  }

  requestAnimationFrame(() => {
    if (!driverRouteMap) return;
    driverRouteMap.invalidateSize({ animate: false });
    if (options.fit !== false) {
      driverRouteMap.fitBounds(boundsPoints, { padding: [44, 44], maxZoom: 16 });
    }
  });

  stopDriverRoutePolling();
  driverRouteLastPosKey = current ? current.lat.toFixed(4) + ',' + current.lng.toFixed(4) : '';
  driverRouteTimer = setInterval(() => {
    if (!document.getElementById('driverRides')?.classList.contains('active') ||
        !driverRouteRide || !['accepted', 'arrived', 'started'].includes(driverRouteRide.status)) {
      stopDriverRoutePolling();
      return;
    }
    const next = currentDriverRoutePoint(driverRouteRide);
    const key = next ? next.lat.toFixed(4) + ',' + next.lng.toFixed(4) : '';
    if (key && key !== driverRouteLastPosKey) {
      driverRouteLastPosKey = key;
      renderDriverRouteMap(driverRouteRide, { fit: false });
    }
  }, 5000);
}

function openDriverRouteMap(ride) {
  renderDriverRouteMap(ride, { fit: true }).then(() => {
    document.getElementById('driverRouteCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}
window.openDriverRouteMap = openDriverRouteMap;

document.getElementById('driverRouteLocateBtn')?.addEventListener('click', async (event) => {
  const btn = event.currentTarget;
  btn.disabled = true;
  btn.textContent = 'جاري تحديد مكانك...';
  const ok = await ensureDriverTracking();
  btn.disabled = false;
  btn.textContent = 'حدّد مكاني';
  if (ok && driverRouteRide) renderDriverRouteMap(driverRouteRide, { fit: true });
});


async function acceptRide(id, btn) {
  const token = localStorage.getItem('sikka_token');
  btn.disabled = true;
  btn.textContent = 'جاري تشغيل التتبع...';
  if (!(await ensureDriverTracking())) {
    btn.disabled = false;
    btn.textContent = 'اقبل الرحلة';
    return;
  }
  btn.textContent = 'جاري القبول...';

  try {
    const res = await fetch(`/api/rides/${id}/accept`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'حصلت مشكلة، حاول تاني');

    alert('تم قبول الرحلة ✅');
    loadAvailableRides();
  } catch (err) {
    alert(err.message);
    btn.disabled = false;
    btn.textContent = 'اقبل الرحلة';
  }
}

async function sendOffer(id, input, btn) {
  btn.disabled = true;
  if (!(await ensureDriverTracking())) { btn.disabled = false; return; }
  try {
    const res = await fetch(`/api/rides/${id}/offers`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + localStorage.getItem('sikka_token') }, body: JSON.stringify({ price: Number(input.value) }) });
    const data = await res.json(); if (!res.ok) throw new Error(data.error || 'حصلت مشكلة');
    btn.textContent = 'تم إرسال العرض ✅'; setTimeout(loadAvailableRides, 600);
  } catch (err) { alert(err.message); btn.disabled = false; }
}

// ---------- رحلات السواق اللي قبلها ----------
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-go="driverRides"]')) setTimeout(loadDriverRides, 50);
});

async function loadDriverRides() {
  const list = document.getElementById('driverRidesList');
  const token = localStorage.getItem('sikka_token');
  list.innerHTML = '<p class="muted center">جاري التحميل...</p>';

  try {
    const res = await fetch('/api/rides/driver/mine', {
      headers: { Authorization: 'Bearer ' + token },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'حصلت مشكلة في تحميل الرحلات');

    list.innerHTML = '';
    const av=document.getElementById('driverAvailStat'); if(av) av.textContent=data.rides.length;
    loadDriverEarnings(token);
    if (data.rides.length === 0) {
      hideDriverRouteMap();
      list.innerHTML = '<p class="muted center">مفيش رحلات قبلتها لحد دلوقتي</p>';
      return;
    }
    data.rides.forEach((ride) => list.appendChild(buildDriverRideCard(ride)));
    const activeRide = data.rides.find((ride) => ['accepted', 'arrived', 'started'].includes(ride.status));
    if (activeRide) renderDriverRouteMap(activeRide, { fit: driverRouteRide?.id !== activeRide.id });
    else hideDriverRouteMap();
  } catch (err) {
    list.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'error center';
    p.textContent = err.message;
    list.appendChild(p);
  }
}

function buildDriverRideCard(ride) {
  const card = document.createElement('div');
  card.className = 'card';
  card.dataset.rideId = ride.id;
  card.dataset.rideStatus = ride.status;
  card.dataset.rideRole = 'driver';
  if (ride.rider_rating) card.dataset.riderRating = ride.rider_rating;
  if (ride.rider_rating_comment) card.dataset.riderRatingComment = ride.rider_rating_comment;
  card.style.marginBottom = '12px';

  const title = document.createElement('div');
  title.style.fontWeight = '700';
  title.style.color = 'var(--red-dark)';
  title.textContent = `مشوار ${(ride.route_distance_km ?? ride.distance_km).toFixed(1)} كم — ${ride.final_price ?? ride.price} جنيه — ${ride.payment_method === 'wallet' ? 'محفظة' : 'كاش'}`;

  const meta = document.createElement('div');
  meta.className = 'muted';
  meta.style.margin = '6px 0 10px';
  const STATUS = { accepted: 'في الطريق للراكب', arrived: 'وصلت لنقطة الانطلاق', started: 'الرحلة شغالة', completed: 'خلصت', cancelled: 'اتلغت' };
  meta.textContent = `${STATUS[ride.status] || ride.status} — ${window.sikkaRidePlaceLabel(ride, 'pickup')} ← ${window.sikkaRidePlaceLabel(ride, 'dest')}`;

  card.appendChild(title);
  card.appendChild(meta);

  if (['accepted','arrived','started'].includes(ride.status)) {
    const mapBtn = document.createElement('button');
    mapBtn.className = 'btn-outline full driver-route-open-btn';
    mapBtn.type = 'button';
    mapBtn.style.marginTop = '10px';
    mapBtn.textContent = '🗺️ الخريطة والطريق للعميل والوجهة';
    mapBtn.addEventListener('click', () => openDriverRouteMap(ride));
    card.appendChild(mapBtn);
    // مشاركة الموقع اللحظية تلقائية من features.js مع إيقاف/استئناف،
    // فلا نضيف watchPosition ثانيًا هنا حتى لا يتضاعف الإرسال.
    if (ride.status === 'accepted') {
      const arrivedBtn = document.createElement('button'); arrivedBtn.className = 'btn-primary'; arrivedBtn.style.marginTop = '10px'; arrivedBtn.textContent = 'وصلت';
      arrivedBtn.addEventListener('click', () => rideAction(ride.id, 'arrived', arrivedBtn)); card.appendChild(arrivedBtn);
    }
    if (ride.status === 'arrived') {
      const pinInput = document.createElement('input');
      pinInput.type = 'text'; pinInput.inputMode = 'numeric'; pinInput.maxLength = 4;
      pinInput.placeholder = 'كود PIN من العميل'; pinInput.style.marginTop = '10px';
      pinInput.setAttribute('aria-label', 'كود PIN من العميل');
      const startBtn = document.createElement('button'); startBtn.className = 'btn-primary'; startBtn.style.marginTop = '10px'; startBtn.textContent = 'بدء الرحلة بالكود';
      startBtn.addEventListener('click', () => rideAction(ride.id, 'start', startBtn, { pin: pinInput.value.trim() }));
      card.append(pinInput, startBtn);
    }
    const doneBtn = document.createElement('button');
    doneBtn.className = 'btn-primary';
    doneBtn.style.marginTop = '10px';
    doneBtn.textContent = 'خلصت الرحلة';
    doneBtn.addEventListener('click', () => completeRide(ride.id, doneBtn));
    if (ride.status === 'started') card.appendChild(doneBtn);

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'btn-outline full';
    cancelBtn.style.marginTop = '10px';
    cancelBtn.textContent = 'إلغاء الرحلة';
    cancelBtn.addEventListener('click', () => cancelDriverRide(ride.id, cancelBtn));
    if (ride.status !== 'started') card.appendChild(cancelBtn);
  }

  return card;
}


// تقييم الكابتن للراكب: نجوم كبيرة ورسالة على الموبايل، وبعد التقييم
// يختفي زر الإرسال ويظهر كارت بالتقييم والرسالة وجنبه تفاصيل الرحلة.
function buildDriverRatingBlock(ride) {
  const wrap = document.createElement('div');
  wrap.className = 'ride-rating-block';
  if (ride.rider_rating) {
    wrap.appendChild(window.buildRatingSummaryCard(
      ride, 'تقييمك للراكب', ride.rider_rating, ride.rider_rating_comment));
    return wrap;
  }
  const label = document.createElement('div');
  label.className = 'ride-rating-title';
  label.textContent = 'قيّم الراكب';
  const note = document.createElement('p');
  note.className = 'muted ride-rating-note';
  note.textContent = 'اختار النجوم واكتب رسالة لو حابب، وبعدين دوس إرسال التقييم.';
  let selectedRating = 0;
  const submit = document.createElement('button');
  submit.className = 'btn-primary ride-rating-submit mobile-rating-submit';
  submit.type = 'button';
  submit.textContent = 'إرسال التقييم';
  submit.disabled = true;
  const picker = window.buildMobileRatingStars((n) => {
    selectedRating = n;
    submit.disabled = false;
    submit.textContent = `إرسال التقييم (${n} ★)`;
  }, 'تقييم الراكب من 5');
  const commentInput = document.createElement('textarea');
  commentInput.className = 'ride-rating-comment mobile-rating-comment';
  commentInput.rows = 3;
  commentInput.maxLength = 500;
  commentInput.placeholder = 'اكتب رسالتك عن الراكب (اختياري)...';
  commentInput.setAttribute('aria-label', 'رسالتك عن الراكب');
  submit.addEventListener('click', async () => {
    if (!selectedRating) return;
    submit.disabled = true;
    submit.textContent = 'جاري إرسال التقييم...';
    try {
      const res = await fetch(`/api/rides/${ride.id}/rate-rider`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + localStorage.getItem('sikka_token'),
        },
        body: JSON.stringify({ rating: selectedRating, comment: commentInput.value.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'حصلت مشكلة، حاول تاني');
      ride.rider_rating = selectedRating;
      ride.rider_rating_comment = commentInput.value.trim() || null;
      wrap.replaceChildren(window.buildRatingSummaryCard(
        ride, 'تقييمك للراكب', selectedRating, ride.rider_rating_comment));
    } catch (err) {
      alert(err.message);
      submit.disabled = false;
      submit.textContent = `إرسال التقييم (${selectedRating} ★)`;
    }
  });
  wrap.append(label, note, picker, commentInput, submit);
  return wrap;
}

async function rideAction(id, action, btn, body) {
  btn.disabled = true;
  if (action === 'start') window.primeSikkaSuccessCheck?.();
  try {
    const res = await fetch(`/api/rides/${id}/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + localStorage.getItem('sikka_token') },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json(); if (!res.ok) throw new Error(data.error || 'حصلت مشكلة');
    if (action === 'start') window.showSikkaSuccessCheck?.({ title: 'بدأ المشوار', subtitle: 'رحلة سعيدة وآمنة' });
    loadDriverRides();
  } catch (err) { alert(err.message); btn.disabled = false; }
}
async function completeRide(id, btn) {
  const token = localStorage.getItem('sikka_token');
  btn.disabled = true;
  btn.textContent = 'جاري الإنهاء...';
  window.primeSikkaSuccessCheck?.();

  try {
    const res = await fetch(`/api/rides/${id}/complete`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'حصلت مشكلة، حاول تاني');

    if (sharingRideId === id) stopSharing();
    window.showSikkaSuccessCheck?.({ title: 'اكتملت الرحلة', subtitle: 'تم إنهاء المشوار بنجاح' });
    loadDriverRides();
  } catch (err) {
    alert(err.message);
    btn.disabled = false;
    btn.textContent = 'خلصت الرحلة';
  }
}

async function cancelDriverRide(id, btn) {
  if (!confirm('متأكد إنك عايز تلغي الرحلة؟')) return;

  const token = localStorage.getItem('sikka_token');
  btn.disabled = true;
  btn.textContent = 'جاري الإلغاء...';

  try {
    const res = await fetch(`/api/rides/${id}/cancel`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'حصلت مشكلة، حاول تاني');

    if (sharingRideId === id) stopSharing();
    loadDriverRides();
  } catch (err) {
    alert(err.message);
    btn.disabled = false;
    btn.textContent = 'إلغاء الرحلة';
  }
}
// كارت أرباح الكابتن من مشاويره المكتملة
async function loadDriverEarnings(token){
  try{
    const res=await fetch('/api/rides/driver/mine',{headers:{Authorization:'Bearer '+token}});
    const data=await res.json(); if(!res.ok||!Array.isArray(data.rides)) return;
    const done=data.rides.filter(r=>r.status==='completed');
    const earn=r=>Number(r.driver_earning ?? r.final_price ?? r.price ?? 0);
    const total=done.reduce((s,r)=>s+earn(r),0);
    const today=new Date().toDateString();
    const todayTotal=done.filter(r=>new Date(r.created_at).toDateString()===today).reduce((s,r)=>s+earn(r),0);
    const set=(id,v)=>{const e=document.getElementById(id); if(e)e.textContent=v;};
    set('driverEarningsTotal', total.toLocaleString('ar-EG')+' جنيه');
    set('driverDoneStat', done.length);
    set('driverTodayStat', todayTotal.toLocaleString('ar-EG')+' جنيه');
    set('captainEarningsTotal', total.toLocaleString('ar-EG')+' جنيه');
    set('captainDoneStat', done.length);
    set('captainTodayStat', todayTotal.toLocaleString('ar-EG')+' جنيه');
  }catch{}
}

// ---------- كارت تأكيد بيانات العربية للكابتن ----------
// يظهر في شاشة الكابتن لحد ما الكابتن يملى بيانات العربية (الرئيسية فيها كارت بيانات السائق الكامل)
// ويصوّر اللوحة ويدوس تأكيد؛ بعدها توصله «تم تأكيد بيانات سيارتك»
// والكارت يختفي نهائيًا، وأي تعديل بعد كده من زر «حسابي» بس.
let vehicleCardSignature = '';
let vehicleCardPlatePhoto = '';

function vehicleCardNeeded(user) {
  return Boolean(user && (user.is_driver || user.role === 'driver') && !user.vehicle_confirmed);
}

function compressPlatePhoto(file) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\//.test(file.type || '')) {
      reject(new Error('اختار صورة اللوحة الأول'));
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      try {
        let scale = Math.min(1, 1280 / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
        let quality = 0.82;
        let dataUrl = '';
        for (let attempt = 0; attempt < 8; attempt += 1) {
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
          canvas.height = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          dataUrl = canvas.toDataURL('image/jpeg', quality);
          const bytes = Math.ceil((dataUrl.length - dataUrl.indexOf(',') - 1) * 3 / 4);
          if (bytes <= 350 * 1024) break;
          if (quality > 0.45) quality -= 0.12; else scale *= 0.75;
        }
        resolve(dataUrl);
      } catch { reject(new Error('معرفناش نجهّز صورة اللوحة، جرّب صورة تانية')); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('معرفناش نقرا الصورة دي، جرّب صورة تانية')); };
    img.src = url;
  });
}

function buildVehicleCard(user) {
  const card = document.createElement('article');
  card.className = 'driver-vehicle-card';
  card.setAttribute('aria-label', 'تأكيد بيانات العربية');
  card.innerHTML = `
    <p class="home-kicker">بيانات العربية</p>
    <h3>أكّد بيانات سيارتك</h3>
    <p class="muted">املأ بيانات العربية وصوّر اللوحة ودوس تأكيد، والكارت ده هيختفي. أي تعديل بعد كده من زر «حسابي».</p>
    <form class="driver-vehicle-form">
      <label>موديل العربية<input name="vehicle_model" type="text" required maxlength="60" placeholder="مثال: هيونداي فيرنا"></label>
      <label>لون العربية<input name="vehicle_color" type="text" required maxlength="60" placeholder="مثال: أبيض"></label>
      <label>رقم اللوحة<input name="plate_number" type="text" required maxlength="60" placeholder="مثال: أ ب ج 1234"></label>
      <div class="driver-plate-photo">
        <span>صورة لوحة العربية</span>
        <img class="driver-plate-preview" alt="صورة لوحة العربية" width="420" height="240" decoding="async" hidden>
        <label class="btn-outline driver-plate-btn">صوّر اللوحة
          <input name="plate_photo" type="file" accept="image/*" capture="environment" hidden>
        </label>
        <small class="driver-plate-status">${user.has_plate_photo ? 'صورة اللوحة محفوظة، تقدر تستبدلها لو عايز' : 'لازم تصوّر اللوحة واضحة قبل التأكيد'}</small>
      </div>
      <p class="error driver-vehicle-error" role="alert"></p>
      <button type="submit" class="btn-primary full">تأكيد بيانات سيارتك</button>
    </form>`;
  const form = card.querySelector('form');
  form.vehicle_model.value = user.vehicle_model || '';
  form.vehicle_color.value = user.vehicle_color || '';
  form.plate_number.value = user.plate_number || '';
  const fileInput = form.plate_photo;
  const preview = card.querySelector('.driver-plate-preview');
  const status = card.querySelector('.driver-plate-status');
  const errorEl = card.querySelector('.driver-vehicle-error');
  if (vehicleCardPlatePhoto) {
    preview.src = vehicleCardPlatePhoto;
    preview.hidden = false;
    status.textContent = 'صورة اللوحة جاهزة، دوس تأكيد';
  }
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = '';
    if (!file) return;
    errorEl.textContent = '';
    status.textContent = 'جاري تجهيز صورة اللوحة...';
    try {
      vehicleCardPlatePhoto = await compressPlatePhoto(file);
      document.querySelectorAll('.driver-plate-preview').forEach((img) => {
        img.src = vehicleCardPlatePhoto;
        img.hidden = false;
      });
      document.querySelectorAll('.driver-plate-status').forEach((node) => {
        node.textContent = 'صورة اللوحة جاهزة، دوس تأكيد';
      });
    } catch (err) {
      status.textContent = 'لازم تصوّر اللوحة واضحة قبل التأكيد';
      errorEl.textContent = err.message;
    }
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errorEl.textContent = '';
    if (!vehicleCardPlatePhoto && !window.currentUser?.has_plate_photo) {
      errorEl.textContent = 'صوّر لوحة العربية الأول عشان تأكد بيانات سيارتك';
      return;
    }
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    btn.textContent = 'جاري التأكيد...';
    try {
      const data = await window.authFetch('/api/account/driver/vehicle/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vehicle_model: form.vehicle_model.value.trim(),
          vehicle_color: form.vehicle_color.value.trim(),
          plate_number: form.plate_number.value.trim(),
          plate_photo_data_url: vehicleCardPlatePhoto || undefined,
        }),
      });
      window.currentUser = Object.assign({}, window.currentUser || {}, data.user || {},
        { vehicle_confirmed: true, has_plate_photo: true });
      vehicleCardPlatePhoto = '';
      vehicleCardSignature = '';
      renderDriverVehicleCard(true);
      if (typeof window.showToast === 'function') {
        window.showToast(data.message || 'تم تأكيد بيانات سيارتك');
      }
    } catch (err) {
      errorEl.textContent = err.message;
      btn.disabled = false;
      btn.textContent = 'تأكيد بيانات سيارتك';
    }
  });
  return card;
}

function renderDriverVehicleCard(force) {
  const user = window.currentUser || null;
  const signature = user
    ? [user.id, user.role, user.is_driver, user.vehicle_confirmed,
       user.vehicle_model, user.vehicle_color, user.plate_number, user.has_plate_photo].join(':')
    : '';
  if (!force && signature === vehicleCardSignature) return;
  vehicleCardSignature = signature;
  ['driverVehicleCardDrivers'].forEach((id) => {
    const slot = document.getElementById(id);
    if (!slot) return;
    slot.replaceChildren();
    if (vehicleCardNeeded(user)) slot.appendChild(buildVehicleCard(user));
  });
}
window.refreshDriverVehicleCard = () => renderDriverVehicleCard(true);

['home', 'drivers'].forEach((id) => {
  const screen = document.getElementById(id);
  if (screen && window.MutationObserver) {
    new MutationObserver(() => renderDriverVehicleCard(false))
      .observe(screen, { attributes: true, attributeFilter: ['class'] });
  }
});
renderDriverVehicleCard(true);

// ---------- رئيسية الكابتن: من غير أي كروت راكب ----------
// وهو سواق ما يظهرش مشوارك المعتاد ولا اطلب مشوار ولا بين المدن ولا
// وصّل طرد ولا سجل طلبات الراكب؛ رئيسيته: بيانات العربية لحد التأكيد،
// حالة الاتصال/استقبال الطلبات، أرباحه، والطلبات الجاية بس.
let captainHomeSignature = '';

async function loadCaptainIncoming() {
  const box = document.getElementById('captainIncomingList');
  const count = document.getElementById('captainIncomingCount');
  if (!box) return;
  const user = window.currentUser || {};
  if (user.driver_online === false) {
    if (count) count.textContent = 'غير متصل';
    box.innerHTML = '<p class="muted">فعّل استقبال الطلبات عشان توصلك الطلبات الجاية هنا.</p>';
    return;
  }
  try {
    const data = await window.authFetch('/api/rides/available');
    const rides = Array.isArray(data.rides) ? data.rides : [];
    if (count) count.textContent = rides.length ? `${rides.length} طلب جاي` : 'مفيش طلبات دلوقتي';
    box.replaceChildren();
    if (!rides.length) {
      box.innerHTML = '<p class="muted">مفيش طلبات جاية دلوقتي، أول ما ييجي طلب هيظهر هنا.</p>';
      return;
    }
    rides.slice(0, 3).forEach((ride) => {
      const item = document.createElement('div');
      item.className = 'captain-incoming-item';
      const title = document.createElement('strong');
      title.textContent = `${window.sikkaRidePlaceLabel(ride, 'pickup')} ← ${window.sikkaRidePlaceLabel(ride, 'dest')}`;
      const meta = document.createElement('span');
      meta.textContent = `سعر العميل ${ride.price} جنيه — ${ride.payment_method === 'wallet' ? 'محفظة' : 'كاش'}`;
      item.append(title, meta);
      box.appendChild(item);
    });
  } catch {
    box.innerHTML = '<p class="muted">معرفناش نحمّل الطلبات الجاية دلوقتي.</p>';
  }
}

function renderCaptainHome(force) {
  const user = window.currentUser || null;
  const isCaptain = Boolean(user && user.role === 'driver');
  const signature = user ? [user.id, user.role, user.driver_online].join(':') : '';
  // كروت الراكب تختفي تمامًا وهو سواق، وترجع لو بدّل لوضع الراكب.
  ['riderHomeServices', 'riderQuickCard', 'riderHistoryCard', 'riderHomeStats'].forEach((id) => {
    const node = document.getElementById(id);
    if (node) node.hidden = isCaptain;
  });
  const centerLabel = document.querySelector('.sikka-bottom-nav-center .sikka-bottom-nav-label');
  if (centerLabel) centerLabel.textContent = isCaptain ? 'الطلبات الجاية' : 'اطلب مشوار';
  const slot = document.getElementById('captainHome');
  if (!slot) return;
  if (!isCaptain) {
    slot.replaceChildren();
    captainHomeSignature = signature;
    return;
  }
  if (!force && signature === captainHomeSignature && slot.children.length) return;
  captainHomeSignature = signature;
  const online = user.driver_online !== false;
  slot.innerHTML = `
    <article class="captain-card captain-status-card" aria-label="حالة الاتصال واستقبال الطلبات">
      <div>
        <p class="home-kicker">حالة الاتصال</p>
        <h3>${online ? 'متصل وبتستقبل طلبات' : 'غير متصل'}</h3>
        <p class="muted">${online ? 'الطلبات الجاية هتوصلك هنا وفي شاشة الطلبات.' : 'مش هيوصلك أي طلب جديد لحد ما تفعّل الاستقبال.'}</p>
      </div>
      <button type="button" class="${online ? 'btn-outline' : 'btn-primary'} captain-online-btn" id="captainOnlineBtn">
        ${online ? 'إيقاف استقبال الطلبات' : 'تفعيل استقبال الطلبات'}
      </button>
    </article>
    <article class="captain-card" aria-label="أرباح الكابتن">
      <p class="home-kicker">أرباحك</p>
      <strong class="captain-earnings-total" id="captainEarningsTotal">— جنيه</strong>
      <div class="captain-earnings-grid">
        <span><strong id="captainDoneStat">—</strong><small>مشوار مكتمل</small></span>
        <span><strong id="captainTodayStat">—</strong><small>أرباح النهاردة</small></span>
      </div>
    </article>
    <article class="captain-card commission-card" id="captainCommissionCard" aria-label="القيمة المستحقة للمنصة">
      <p class="home-kicker">عمولة المنصة 10%</p>
      <h3>القيمة المستحقة عليك للمنصة</h3>
      <div id="captainCommissionBody"><p class="muted">جاري حساب المستحق...</p></div>
    </article>
    <article class="captain-card" aria-label="الطلبات الجاية">
      <div class="home-card-head">
        <div><p class="home-kicker">طلبات جاية</p><h3 id="captainIncomingCount">جاري التحميل...</h3></div>
        <button class="home-card-link" type="button" id="captainIncomingAllBtn">كل الطلبات</button>
      </div>
      <div id="captainIncomingList"><p class="muted">جاري تحميل الطلبات الجاية...</p></div>
    </article>`;
  document.getElementById('captainOnlineBtn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const data = await window.authFetch('/api/account/driver/online', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ online: !online }),
      });
      window.currentUser = Object.assign({}, window.currentUser || {}, data.user || {},
        { driver_online: data.driver_online });
      captainHomeSignature = '';
      renderCaptainHome(true);
      if (typeof window.showToast === 'function') window.showToast(data.message);
    } catch (err) {
      btn.disabled = false;
      if (typeof window.showToast === 'function') window.showToast(err.message);
    }
  });
  document.getElementById('captainIncomingAllBtn')?.addEventListener('click', () => {
    if (typeof window.showScreen === 'function') window.showScreen('drivers');
    setTimeout(loadAvailableRides, 50);
  });
  loadDriverEarnings(localStorage.getItem('sikka_token'));
  loadCaptainCommission();
  loadCaptainIncoming();
}
window.refreshCaptainHome = () => renderCaptainHome(true);

const captainHomeScreen = document.getElementById('home');
if (captainHomeScreen && window.MutationObserver) {
  new MutationObserver(() => {
    renderCaptainHome(false);
    if (captainHomeScreen.classList.contains('active') &&
        window.currentUser?.role === 'driver') loadCaptainIncoming();
  }).observe(captainHomeScreen, { attributes: true, attributeFilter: ['class'] });
}
renderCaptainHome(true);


// ---------- عمولة المنصة 10%: المستحق وتحويله لمحافظ المنصة ----------
const SIKKA_WALLET_ICONS = {"e_money": "data:image/webp;base64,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", "orange_cash": "data:image/webp;base64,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"};
const COMMISSION_METHODS = ['e& money','Orange Cash','Vodafone Cash','WE Pay','InstaPay','تحويل بنكي / حساب بنكي','بطاقة بنكية عبر InstaPay'];

function commissionMoney(v) { return Number(v || 0).toFixed(2) + ' جنيه'; }
function commissionEsc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
async function commissionProofDataUrl(file) {
  if (!file) throw new Error('ارفع صورة التحويل');
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1100 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  let quality = 0.82;
  let dataUrl = canvas.toDataURL('image/jpeg', quality);
  while (dataUrl.length > 480000 && quality > 0.35) {
    quality -= 0.12;
    dataUrl = canvas.toDataURL('image/jpeg', quality);
  }
  if (dataUrl.length > 520000) throw new Error('صورة التحويل كبيرة، جرّب صورة أصغر');
  return dataUrl;
}

async function loadCaptainCommission() {
  const body = document.getElementById('captainCommissionBody');
  if (!body) return;
  try {
    const data = await window.authFetch('/api/driver/commission');
    const destinations = Array.isArray(data.destinations) ? data.destinations : [];
    const payments = Array.isArray(data.payments) ? data.payments : [];
    const statusText = { pending: 'قيد مراجعة الإدارة', approved: 'معتمد ومكتمل', rejected: 'مرفوض' };
    body.innerHTML = `
      <strong class="commission-due">${commissionMoney(data.due)}</strong>
      <p class="muted">المنصة بتاخد <b>10%</b> من كل عملية توصيل كاش. إجمالي عمولتك ${commissionMoney(data.total_commission)}،
      المدفوع المعتمد ${commissionMoney(data.paid)}${Number(data.pending) > 0 ? `، وتحويلات قيد المراجعة ${commissionMoney(data.pending)}` : ''}.</p>
      <div class="commission-wallets">
        ${destinations.map((d) => `
          <div class="commission-wallet">
            <img src="${SIKKA_WALLET_ICONS[d.id] || ''}" alt="${commissionEsc(d.label)}" />
            <strong>${commissionEsc(d.label)}</strong>
            <span dir="ltr">${commissionEsc(d.phone)}</span>
            <button type="button" class="btn-outline small" data-copy-wallet="${commissionEsc(d.phone)}">نسخ الرقم</button>
          </div>`).join('')}
      </div>
      <h4>الأساليب المتاحة للتحويل</h4>
      <p class="muted">تقدر تحوّل من e& money أو Orange Cash أو Vodafone Cash أو WE Pay أو InstaPay،
      أو من حسابك البنكي وبطاقتك البنكية عبر InstaPay، إلى أي محفظة من محافظ المنصة اللي فوق.</p>
      ${Number(data.due) > 0 ? `
      <form id="commissionPaymentForm" class="form commission-form">
        <label>حوّلت على محفظة المنصة
          <select name="destination" required>
            ${destinations.map((d) => `<option value="${commissionEsc(d.id)}">${commissionEsc(d.label)} — ${commissionEsc(d.phone)}</option>`).join('')}
          </select>
        </label>
        <label>أسلوب التحويل
          <select name="method" required>
            ${COMMISSION_METHODS.map((m) => `<option value="${commissionEsc(m)}">${commissionEsc(m)}</option>`).join('')}
          </select>
        </label>
        <label>المبلغ المحوّل (جنيه)
          <input name="amount" type="number" min="0.01" step="0.01" max="${Number(data.due).toFixed(2)}"
            value="${Number(data.due).toFixed(2)}" required inputmode="decimal" />
        </label>
        <label>الرقم اللي حوّلت منه
          <input name="sender_phone" type="tel" required maxlength="16" placeholder="01xxxxxxxxx" inputmode="tel" />
        </label>
        <label>الرقم المرجعي للتحويل
          <input name="transaction_ref" type="text" required maxlength="64" placeholder="رقم العملية" />
        </label>
        <label>صورة التحويل
          <input name="proof" type="file" accept="image/png,image/jpeg,image/webp" required />
        </label>
        <p class="muted">بعد الإرسال هيتم مراجعة التحويل من الإدارة، والمستحق هيقل بعد الاعتماد.</p>
        <p class="error" id="commissionPaymentError"></p>
        <button type="submit" class="btn-primary full">ابعت التحويل للمراجعة</button>
      </form>` : '<p class="success">مفيش قيمة مستحقة عليك للمنصة دلوقتي ✅</p>'}
      ${payments.length ? `<h4>تحويلاتك</h4><div class="commission-payments">
        ${payments.slice(0, 5).map((pay) => `<p class="muted">#${pay.id} — ${commissionMoney(pay.amount)} —
          ${commissionEsc(pay.destination_label)} ${commissionEsc(pay.destination_phone)} —
          مرجع ${commissionEsc(pay.transaction_ref)} — <b>${statusText[pay.status] || pay.status}</b>
          ${pay.admin_note ? ' — ' + commissionEsc(pay.admin_note) : ''}</p>`).join('')}
      </div>` : ''}`;
    body.querySelectorAll('[data-copy-wallet]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(btn.dataset.copyWallet); } catch { /* النسخ اختياري */ }
        if (typeof window.showToast === 'function') window.showToast('اتنسخ رقم المحفظة');
      });
    });
    document.getElementById('commissionPaymentForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      const submit = form.querySelector('button[type="submit"]');
      const error = document.getElementById('commissionPaymentError');
      submit.disabled = true; error.textContent = '';
      try {
        const fd = new FormData(form);
        const proof = await commissionProofDataUrl(fd.get('proof'));
        const result = await window.authFetch('/api/driver/commission/payments', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            destination: fd.get('destination'),
            method: fd.get('method'),
            amount: Number(fd.get('amount')),
            sender_phone: fd.get('sender_phone'),
            transaction_ref: fd.get('transaction_ref'),
            proof_data_url: proof,
          }),
        });
        if (typeof window.showToast === 'function') window.showToast(result.message);
        await loadCaptainCommission();
      } catch (err) {
        error.textContent = err.message;
        submit.disabled = false;
      }
    });
  } catch (err) {
    body.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'error'; p.textContent = err.message;
    body.appendChild(p);
  }
}
window.loadCaptainCommission = loadCaptainCommission;
