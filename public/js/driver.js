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
