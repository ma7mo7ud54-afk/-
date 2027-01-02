
// ---------- إلغاء المشوار بأسباب + رد الطرف التاني ----------
// بعد تأكيد المشوار، زرار الإلغاء هو «تواصل مع الإدارة للإلغاء»:
// السبب يتبعت للإدارة، وهي تقرر إعفاء أو قيمة مستحقة على صاحب الطلب.
const SIKKA_CANCEL_REASONS = {
  rider: [
    ['changed_mind', 'غيّرت رأيي / مش محتاج المشوار'],
    ['driver_late', 'الكابتن اتأخر عليّا'],
    ['wrong_pickup', 'نقطة الانطلاق غلط'],
    ['emergency', 'ظرف طارئ'],
    ['price', 'السعر مش مناسب'],
    ['other', 'سبب تاني'],
  ],
  driver: [
    ['vehicle_breakdown', 'عطل في العربية'],
    ['emergency', 'ظرف طارئ'],
    ['rider_unreachable', 'العميل مش بيرد / مش موجود'],
    ['unsafe_pickup', 'نقطة الانطلاق مش آمنة أو مش واضحة'],
    ['road_closed', 'الطريق مقفول / زحمة شديدة'],
    ['other', 'سبب تاني'],
  ],
};
const SIKKA_CANCEL_REASON_LABELS = Object.fromEntries(
  [...SIKKA_CANCEL_REASONS.rider, ...SIKKA_CANCEL_REASONS.driver],
);
window.SIKKA_CANCEL_REASON_LABELS = SIKKA_CANCEL_REASON_LABELS;

function askCancelReason(role) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'cancel-reason-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'سبب إلغاء المشوار');
    const box = document.createElement('div');
    box.className = 'cancel-reason-box';
    const title = document.createElement('h3');
    title.textContent = 'تواصل مع الإدارة للإلغاء';
    const hint = document.createElement('p');
    hint.className = 'muted';
    hint.textContent = role === 'driver'
      ? 'ابعت سبب الإلغاء للإدارة. لو السبب مقنع هتوصلك رسالة إنك معفي، ولو مش مقنع هتوصلك رسالة بالقيمة المستحقة وإنذار إلغاء. الوصول بالتتبع أو القرب 10–20 متر من العميل بيخلي المراجعة أشد.'
      : 'ابعت سبب الإلغاء للإدارة. لو السبب مقنع هتوصلك رسالة إنك معفي، ولو مش مقنع هتوصلك رسالة بالقيمة المستحقة عليك.';
    box.append(title, hint);
    let selected = '';
    const list = document.createElement('div');
    list.className = 'cancel-reason-list';
    (SIKKA_CANCEL_REASONS[role] || SIKKA_CANCEL_REASONS.rider).forEach(([value, label]) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cancel-reason-option';
      btn.textContent = label;
      btn.addEventListener('click', () => {
        selected = value;
        list.querySelectorAll('.cancel-reason-option').forEach((b) => b.classList.toggle('selected', b === btn));
        note.hidden = !['other', 'vehicle_breakdown', 'emergency'].includes(value);
        note.placeholder = value === 'vehicle_breakdown'
          ? 'اكتب إيه العطل اللي حصل بالظبط...'
          : 'اكتب توضيح بسيط للإدارة...';
        if (!note.hidden) note.focus();
      });
      list.appendChild(btn);
    });
    const note = document.createElement('textarea');
    note.className = 'cancel-reason-note';
    note.rows = 2;
    note.maxLength = 300;
    note.placeholder = 'اكتب توضيح بسيط...';
    note.hidden = true;
    const error = document.createElement('p');
    error.className = 'error';
    const actions = document.createElement('div');
    actions.className = 'cancel-reason-actions';
    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'btn-primary';
    confirmBtn.textContent = 'ابعت السبب للإدارة وألغي';
    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'btn-outline';
    backBtn.textContent = 'رجوع، مش هلغي';
    const close = (value) => { overlay.remove(); resolve(value); };
    backBtn.addEventListener('click', () => close(null));
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(null); });
    confirmBtn.addEventListener('click', () => {
      if (!selected) { error.textContent = 'اختار سبب الإلغاء الأول'; return; }
      if (selected === 'other' && note.value.trim().length < 3) {
        error.textContent = 'اكتب توضيح بسيط لسبب الإلغاء';
        return;
      }
      if (['vehicle_breakdown', 'emergency'].includes(selected)
        && note.value.trim().length < 5) {
        error.textContent = 'اكتب توضيح بسيط للإدارة: إيه اللي حصل بالظبط؟';
        return;
      }
      close({ reason: selected, note: note.value.trim() });
    });
    actions.append(confirmBtn, backBtn);
    box.append(list, note, error, actions);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
  });
}
window.askCancelReason = askCancelReason;

// سؤال الطرف التاني بعد الإلغاء: ركبت فعلًا ولا لأ؟
function buildCancelResponseBlock(ride, reload) {
  const me = window.currentUser?.id;
  if (ride.status !== 'cancelled' || !ride.driver_id
    || !['accepted', 'arrived'].includes(ride.cancel_status)
    || !me || ride.cancelled_by === me) return null;
  const wrap = document.createElement('div');
  wrap.className = 'cancel-response-block';
  if (ride.cancel_other_response) {
    const done = document.createElement('p');
    done.className = 'muted';
    done.textContent = ride.cancel_other_response === 'rode_anyway'
      ? 'أكدت إن المشوار تم بره المنصة، وعمولة المنصة اتفرضت على الكابتن.'
      : 'أكدت إنك ما ركبتش المشوار الملغي.';
    wrap.appendChild(done);
    return wrap;
  }
  const q = document.createElement('p');
  q.className = 'cancel-response-q';
  q.textContent = 'المشوار ده اتلغى على المنصة. ركبت فعلًا ودفعت كاش بره المنصة؟';
  const row = document.createElement('div');
  row.className = 'cancel-response-actions';
  const mk = (label, response, cls) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = cls;
    btn.textContent = label;
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const res = await fetch(`/api/rides/${ride.id}/cancel-response`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + localStorage.getItem('sikka_token'),
          },
          body: JSON.stringify({ response }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'حصلت مشكلة، حاول تاني');
        if (typeof reload === 'function') reload();
      } catch (err) {
        alert(err.message);
        btn.disabled = false;
      }
    });
    return btn;
  };
  row.append(
    mk('لا، ما ركبتش', 'not_ridden', 'btn-outline small'),
    mk('أيوه، ركبت ودفعت بره المنصة', 'rode_anyway', 'btn-primary small'),
  );
  wrap.append(q, row);
  return wrap;
}
window.buildCancelResponseBlock = buildCancelResponseBlock;

function cancelReasonLine(ride) {
  if (ride.status !== 'cancelled' || !ride.cancel_reason) return null;
  const who = ride.cancelled_by_role === 'driver' ? 'الكابتن لغى' : 'العميل لغى';
  const label = SIKKA_CANCEL_REASON_LABELS[ride.cancel_reason] || ride.cancel_reason;
  const p = document.createElement('p');
  p.className = 'muted cancel-reason-line';
  const requestText = ride.cancel_request_status === 'pending'
    ? ' — طلب الإلغاء عند الإدارة للمراجعة'
    : ride.cancel_request_status === 'exempt'
      ? ' — الإدارة أعفت صاحب طلب الإلغاء'
      : ride.cancel_request_status === 'due'
        ? ` — الإدارة فرضت قيمة مستحقة ${(Number(ride.cancel_due_cents || 0) / 100).toFixed(2)} جنيه`
        : '';
  p.textContent = `${who} المشوار — السبب: ${label}${ride.cancel_note ? ' — ' + ride.cancel_note : ''}${requestText}`;
  return p;
}
window.cancelReasonLine = cancelReasonLine;

const STATUS_TEXT = {
  requested: 'تم الطلب',
  accepted: 'السواق جاي',
  arrived: 'السواق وصل',
  started: 'الرحلة بدأت',
  completed: 'خلصت',
  cancelled: 'اتلغت',
};

// ---------- قائمة رحلات الراكب ----------
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-go="rides"]')) setTimeout(loadRides, 50);
});

async function loadRides() {
  const list = document.getElementById('ridesList');
  const token = localStorage.getItem('sikka_token');
  list.innerHTML = '';

  if (!token) {
    list.innerHTML = '<p class="muted center">لازم تسجل دخولك الأول</p>';
    return;
  }

  list.innerHTML = '<p class="muted center">جاري التحميل...</p>';

  try {
    const res = await fetch('/api/rides/mine', {
      headers: { Authorization: 'Bearer ' + token },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'حصلت مشكلة في تحميل الرحلات');

    list.innerHTML = '';

    if (data.rides.length === 0) {
      list.innerHTML = '<p class="muted center">مفيش رحلات لحد دلوقتي</p>';
      return;
    }

    data.rides.forEach((ride) => list.appendChild(buildRideCard(ride)));
  } catch (err) {
    list.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'error center';
    p.textContent = err.message;
    list.appendChild(p);
  }
}

function buildRideCard(ride) {
  const card = document.createElement('div');
  card.className = 'card ride-item';
  card.dataset.rideId = ride.id;
  card.dataset.rideStatus = ride.status;
  card.dataset.rideRole = 'rider';
  if (ride.ride_pin) card.dataset.ridePin = ride.ride_pin;
  if (ride.driver_id) card.dataset.driverId = ride.driver_id;
  if (ride.rating) card.dataset.rating = ride.rating;
  if (ride.rating_comment) card.dataset.ratingComment = ride.rating_comment;

  const top = document.createElement('div');
  top.className = 'ride-top';

  const title = document.createElement('div');
  title.className = 'ride-title';
  title.textContent = `مشوار ${(ride.route_distance_km ?? ride.distance_km).toFixed(1)} كم — ${ride.final_price ?? ride.price} جنيه — ${ride.payment_method === 'wallet' ? 'محفظة' : 'كاش'}`;

  const badge = document.createElement('span');
  badge.className = `status-badge status-${ride.status}`;
  badge.textContent = STATUS_TEXT[ride.status] || ride.status;

  top.appendChild(title);
  top.appendChild(badge);

  const meta = document.createElement('div');
  meta.className = 'muted';
  meta.style.marginTop = '8px';
  const date = new Date(ride.created_at);
  meta.textContent = `${window.sikkaRidePlaceLabel(ride, 'pickup')} ← ${window.sikkaRidePlaceLabel(ride, 'dest')}${ride.route_duration_min ? ` — ${Math.round(ride.route_duration_min)} دقيقة` : ''} — ${date.toLocaleString('ar-EG')}`;

  card.appendChild(top);
  card.appendChild(meta);
  const extras = [];
  if (ride.scheduled_for) extras.push(`مجدولة: ${new Date(ride.scheduled_for).toLocaleString('ar-EG')}`);
  if (ride.stops?.length) extras.push(`محطات: ${ride.stops.map((st) => st.label).join(' ← ')}`);
  if (ride.preference_labels?.length) extras.push(ride.preference_labels.join('، '));
  if (ride.price_locked) extras.push('السعر مثبت');
  if (ride.ride_pin && ['requested','accepted','arrived'].includes(ride.status)) extras.push(`كود PIN: ${ride.ride_pin}`);
  if (extras.length) {
    const ex = document.createElement('div');
    ex.className = 'muted'; ex.style.marginTop = '6px';
    ex.textContent = extras.join(' • ');
    card.appendChild(ex);
  }
  if (ride.driver) {
    const d = document.createElement('div');
    d.className = 'muted'; d.style.marginTop = '8px';
    const car = [ride.driver.vehicle_model, ride.driver.vehicle_color, ride.driver.plate_number].filter(Boolean).join(' • ');
    const driverRating = ride.driver.rating == null
      ? ' — لا تقييمات بعد'
      : ` — ★ ${Number(ride.driver.rating).toFixed(2)} (${ride.driver.ratings_count} تقييم)`;
    d.textContent = `السواق: ${ride.driver.full_name}${ride.driver.driver_verified ? ' ✓ موثّق' : ''}${driverRating}${car ? ' — ' + car : ''}`;
    card.appendChild(d);
  }
  if (ride.status === 'requested' && ride.offers?.length) card.appendChild(buildOffersBlock(ride));

  // تتبع السواق: لو الرحلة مقبولة
  if (['accepted','arrived','started'].includes(ride.status)) {
    const trackBtn = document.createElement('button');
    trackBtn.className = 'btn-primary';
    trackBtn.style.marginTop = '10px';
    trackBtn.textContent = 'تتبع السواق 🗺️';
    trackBtn.addEventListener('click', () => openTrack(ride));
    card.appendChild(trackBtn);
  }

  // إلغاء الرحلة: لو مستنية أو مقبولة
  if (['requested','accepted','arrived'].includes(ride.status)) {
    const btn = document.createElement('button');
    btn.className = 'btn-outline small';
    btn.style.marginTop = '10px';
    btn.textContent = ride.status === 'requested'
      ? 'إلغاء الطلب' : '💬 تواصل مع الإدارة للإلغاء';
    btn.addEventListener('click', () => cancelRide(ride.id, btn, ride.status));
    card.appendChild(btn);
  }

  const cancelLine = cancelReasonLine(ride);
  if (cancelLine) card.appendChild(cancelLine);
  const cancelResponse = buildCancelResponseBlock(ride, loadRides);
  if (cancelResponse) card.appendChild(cancelResponse);

  // التقييم: لو الرحلة خلصت
  if (ride.status === 'completed') {
    card.appendChild(buildRatingBlock(ride));
  }

  return card;
}

function buildOffersBlock(ride) {
  const wrap = document.createElement('div'); wrap.style.marginTop = '12px';
  const label = document.createElement('div'); label.className = 'muted'; label.textContent = 'عروض السواقين:'; wrap.appendChild(label);
  ride.offers.forEach((offer) => {
    const row = document.createElement('div'); row.className = 'offer-row';
    const text = document.createElement('span');
    const car = [offer.vehicle_model, offer.vehicle_color, offer.plate_number].filter(Boolean).join(' • ');
    text.textContent = `${offer.driver_name} — ${offer.price} جنيه${car ? ' • ' + car : ''}`;
    // متوسط تقييم الكابتن من الركاب يظهر للعميل قبل ما يقبل العرض.
    const ratingLine = document.createElement('span');
    ratingLine.className = 'offer-driver-rating';
    ratingLine.textContent = offer.driver_rating == null
      ? '★ لا تقييمات بعد'
      : `★ ${Number(offer.driver_rating).toFixed(2)} من 5 (${offer.driver_ratings_count} تقييم)`;
    text.appendChild(document.createElement('br'));
    text.appendChild(ratingLine);
    const btn = document.createElement('button'); btn.className = 'btn-primary small'; btn.textContent = 'قبول العرض';
    btn.addEventListener('click', () => { if (confirm(`هتقبل عرض ${offer.driver_name} بسعر ${offer.price} جنيه وتثبت المشوار. أكمل؟`)) acceptOffer(ride.id, offer.id, btn); });
    if (offer.driver_verified) {
      const verified = document.createElement('span');
      verified.className = 'offer-driver-verified';
      verified.textContent = ' ✓ موثّق';
      text.appendChild(verified);
    }
    row.append(text, btn); wrap.appendChild(row);
  });
  return wrap;
}
async function acceptOffer(rideId, offerId, btn) {
  btn.disabled = true; btn.textContent = 'جاري القبول...';
  window.primeSikkaSuccessCheck?.();
  try {
    const res = await fetch(`/api/rides/${rideId}/offers/${offerId}/accept`, { method: 'POST', headers: { Authorization: 'Bearer ' + localStorage.getItem('sikka_token') } });
    const data = await res.json(); if (!res.ok) throw new Error(data.error || 'حصلت مشكلة');
    window.showSikkaSuccessCheck?.({ title: 'تم تأكيد المشوار', subtitle: 'الكابتن جاي في الطريق' });
    loadRides();
  } catch (err) { alert(err.message); btn.disabled = false; btn.textContent = 'قبول العرض'; }
}

// ---------- تتبع السواق على الخريطة ----------
let trackMap = null;
let trackLayer = null;
let trackTimer = null;
let trackFitted = false;
let trackMapSizeTimers = [];
let trackMapResizeObserver = null;
let trackRouteCache = { key: '', toPickup: null, toDest: null };

function refreshTrackMapSize() {
  if (!trackMap) return;
  trackMapSizeTimers.forEach(clearTimeout);
  trackMapSizeTimers = [];
  const run = () => {
    const el = document.getElementById('trackMap');
    if (!trackMap || !el || el.clientWidth < 1 || el.clientHeight < 1) return;
    trackMap.invalidateSize({ animate: false });
  };
  requestAnimationFrame(run);
  trackMapSizeTimers.push(setTimeout(run, 90), setTimeout(run, 340));
}
function observeTrackMapSize() {
  if (trackMapResizeObserver || typeof ResizeObserver === 'undefined') return;
  const el = document.getElementById('trackMap');
  if (!el) return;
  trackMapResizeObserver = new ResizeObserver(() => refreshTrackMapSize());
  trackMapResizeObserver.observe(el);
}
window.addEventListener('resize', refreshTrackMapSize);
window.addEventListener('orientationchange', () => setTimeout(refreshTrackMapSize, 250));
window.visualViewport?.addEventListener('resize', refreshTrackMapSize);
window.addEventListener('sikka:drawer-toggle', refreshTrackMapSize);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && document.getElementById('track')?.classList.contains('active')) {
    refreshTrackMapSize();
  }
});

function openTrack(ride) {
  const rideId = typeof ride === 'object' && ride ? ride.id : ride;
  const center = typeof ride === 'object' && ride && Number.isFinite(Number(ride.pickup_lat))
    ? [Number(ride.pickup_lat), Number(ride.pickup_lng)] : [27.1809, 31.1837];
  showScreen('track');
  trackFitted = false;
  const info = document.getElementById('trackInfo');
  if (info) info.textContent = 'جاري تحميل مكان السواق والطريق...';

  setTimeout(async () => {
    if (typeof L === 'undefined') {
      const leaflet = await window.ensureSikkaLeaflet?.().catch(() => null);
      if (!leaflet) {
        const info = document.getElementById('trackInfo');
        if (info) info.textContent = 'معرفناش نحمّل الخريطة، اتأكد من النت وحاول تاني.';
        return;
      }
    }
    if (!trackMap) {
      trackMap = (window.SikkaEgyptMap?.restrict || ((m) => m))(L.map('trackMap', window.SikkaEgyptMap?.options() || { minZoom: 5, maxBounds: [[21.99, 24.70], [31.67, 36.90]], maxBoundsViscosity: 1.0, worldCopyJump: false }).setView(center, 14));
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        minZoom: 5,
        maxZoom: 19,
        bounds: window.SikkaEgyptMap?.bounds || [[21.99, 24.70], [31.67, 36.90]],
        attribution: '&copy; OpenStreetMap',
      }).addTo(trackMap);
      trackLayer = L.layerGroup().addTo(trackMap);
      window.trackMap = trackMap;
    }
    observeTrackMapSize();
    refreshTrackMapSize();
    startTracking(rideId);
  }, 50);
}

function startTracking(rideId) {
  stopTracking();

  const tick = async () => {
    // لو الراكب خرج من الشاشة، نوقف التحديث
    if (!document.getElementById('track').classList.contains('active')) {
      stopTracking();
      return;
    }
    await fetchTrack(rideId);
  };

  tick();
  trackTimer = setInterval(tick, 5000);
}

function stopTracking() {
  if (trackTimer) clearInterval(trackTimer);
  trackTimer = null;
}

// دبوس خريطة التتبع: divIcon مرسوم بالCSS بدل علامة Leaflet الافتراضية
// اللي صورة الماركر بتاعتها بتظهر مكسورة («Mark»).
function trackPinIcon(kind) {
  return L.divIcon({
    className: 'track-pin-icon',
    html: '<span class="track-pin track-pin-' + kind + '" aria-hidden="true"></span>',
    iconSize: [34, 34],
    iconAnchor: [17, 32],
    popupAnchor: [0, -30],
  });
}

async function fetchTrack(rideId) {
  const info = document.getElementById('trackInfo');
  const token = localStorage.getItem('sikka_token');

  try {
    const res = await fetch(`/api/rides/${rideId}/location`, {
      headers: { Authorization: 'Bearer ' + token },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'حصلت مشكلة في التتبع');

    trackLayer.clearLayers();

    const pickup = [data.pickup.lat, data.pickup.lng];
    const dest = [data.dest.lat, data.dest.lng];
    const points = [pickup, dest];

    const pickupPoint = { lat: pickup[0], lng: pickup[1] };
    const destPoint = { lat: dest[0], lng: dest[1] };
    const driverPoint = data.driver ? { lat: data.driver.lat, lng: data.driver.lng } : null;
    const routeKey = [rideId, data.status, driverPoint ? driverPoint.lat.toFixed(3) + ',' + driverPoint.lng.toFixed(3) : 'none'].join(':');
    if (trackRouteCache.key !== routeKey) {
      const fetchLeg = async (from, to) => {
        try {
          const route = await window.authFetch('/api/geo/route', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pickup: from, dest: to }),
          });
          return Array.isArray(route.geometry) && route.geometry.length > 1
            ? route.geometry : [[from.lat, from.lng], [to.lat, to.lng]];
        } catch { return [[from.lat, from.lng], [to.lat, to.lng]]; }
      };
      const [toPickup, toDest] = await Promise.all([
        driverPoint && data.status !== 'started' ? fetchLeg(driverPoint, pickupPoint) : Promise.resolve(null),
        fetchLeg(data.status === 'started' && driverPoint ? driverPoint : pickupPoint, destPoint),
      ]);
      trackRouteCache = { key: routeKey, toPickup, toDest };
    }
    if (trackRouteCache.toDest) {
      L.polyline(trackRouteCache.toDest, {
        color: '#e8112d', weight: 8, opacity: .95,
        dashArray: data.status === 'started' ? null : '10 8',
        lineCap: 'round', lineJoin: 'round', interactive: false,
      }).addTo(trackLayer);
    }
    if (trackRouteCache.toPickup) {
      L.polyline(trackRouteCache.toPickup, {
        color: '#123a7a', weight: 6, opacity: .96,
        lineCap: 'round', lineJoin: 'round', interactive: false,
      }).addTo(trackLayer);
    }
    L.marker(pickup, { icon: trackPinIcon('pickup') }).addTo(trackLayer).bindPopup('العميل');
    L.marker(dest, { icon: trackPinIcon('dest') }).addTo(trackLayer).bindPopup('الوجهة');

    if (data.driver) {
      const driverPos = [data.driver.lat, data.driver.lng];
      points.push(driverPos);
      L.marker(driverPos, { icon: trackPinIcon('driver') }).addTo(trackLayer).bindPopup('مكان السواق');

      if (data.location_at) {
        const t = new Date(data.location_at);
        info.textContent = `آخر تحديث للمكان: ${t.toLocaleTimeString('ar-EG')}`;
      } else {
        info.textContent = 'السواق بعت مكانه';
      }
    } else {
      info.textContent = 'السواق لسه ماببعتش مكانه...';
    }

    // نظبط الخريطة على النقط مرة واحدة بس، عشان ما تتحركش كل 5 ثواني
    if (!trackFitted) {
      trackMap.fitBounds(points, { padding: [40, 40] });
      trackFitted = true;
    }

    // لو الرحلة خلصت أو اتلغت، نوقف التتبع
    if (!['accepted','arrived','started'].includes(data.status)) {
      info.textContent = 'الرحلة دي خلصت أو اتلغت';
      stopTracking();
    }
  } catch (err) {
    info.textContent = err.message;
  }
}

// ---------- تفاصيل الرحلة + تقييم سهل وواضح على الموبايل ----------
function rideDetailsRows(ride) {
  const fmtDate = (value) => value ? new Date(value).toLocaleString('ar-EG') : '—';
  const rows = [
    ['رقم الرحلة', '#' + ride.id],
    ['الحالة', STATUS_TEXT[ride.status] || ride.status || '—'],
    ['من', window.sikkaRidePlaceLabel(ride, 'pickup')],
    ['إلى', window.sikkaRidePlaceLabel(ride, 'dest')],
    ['تاريخ الطلب', fmtDate(ride.created_at)],
    ['تاريخ الإكمال', fmtDate(ride.completed_at)],
    ['المسافة', `${Number(ride.route_distance_km ?? ride.distance_km ?? 0).toFixed(1)} كم`],
    ['المدة التقريبية', ride.route_duration_min ? `${Math.round(ride.route_duration_min)} دقيقة` : '—'],
    ['السعر', `${ride.final_price ?? ride.price ?? '—'} جنيه`],
    ['الدفع', ride.payment_method === 'wallet' ? 'محفظة' : 'كاش'],
  ];
  if (ride.rider?.full_name || ride.rider_name) rows.push(['العميل', ride.rider?.full_name || ride.rider_name]);
  if (ride.driver?.full_name || ride.driver_name) rows.push(['الكابتن', ride.driver?.full_name || ride.driver_name]);
  const car = [ride.driver?.vehicle_model || ride.vehicle_model,
    ride.driver?.vehicle_color || ride.vehicle_color,
    ride.driver?.plate_number || ride.plate_number].filter(Boolean).join(' • ');
  if (car) rows.push(['العربية', car]);
  if (ride.rating) rows.push(['تقييم العميل للكابتن',
    '★'.repeat(ride.rating) + '☆'.repeat(5 - ride.rating) +
    (ride.rating_comment ? ' — ' + ride.rating_comment : '')]);
  if (ride.rider_rating) rows.push(['تقييم الكابتن للعميل',
    '★'.repeat(ride.rider_rating) + '☆'.repeat(5 - ride.rider_rating) +
    (ride.rider_rating_comment ? ' — ' + ride.rider_rating_comment : '')]);
  return rows;
}

function buildRideDetailsToggle(ride) {
  const wrap = document.createElement('div');
  wrap.className = 'ride-details-wrap';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn-outline small ride-details-btn';
  btn.textContent = 'إظهار تفاصيل الرحلة';
  btn.setAttribute('aria-expanded', 'false');
  const panel = document.createElement('div');
  panel.className = 'ride-details-panel';
  panel.hidden = true;
  rideDetailsRows(ride).forEach(([label, value]) => {
    const row = document.createElement('div');
    row.className = 'ride-details-row';
    const name = document.createElement('span'); name.textContent = label;
    const val = document.createElement('strong'); val.textContent = value;
    row.append(name, val);
    panel.appendChild(row);
  });
  btn.addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    btn.textContent = panel.hidden ? 'إظهار تفاصيل الرحلة' : 'إخفاء تفاصيل الرحلة';
    btn.setAttribute('aria-expanded', String(!panel.hidden));
  });
  wrap.append(btn, panel);
  return wrap;
}
window.buildRideDetailsToggle = buildRideDetailsToggle;
window.rideDetailsRows = rideDetailsRows;

function buildRatingSummaryCard(ride, title, rating, message) {
  const card = document.createElement('div');
  card.className = 'ride-rating-summary-card';
  const text = document.createElement('div');
  text.className = 'ride-rating-summary-text';
  const heading = document.createElement('strong');
  heading.textContent = title;
  const stars = document.createElement('div');
  stars.className = 'ride-rating-summary-stars';
  stars.setAttribute('aria-label', `التقييم ${rating} من 5`);
  stars.textContent = '★'.repeat(rating) + '☆'.repeat(5 - rating);
  const msg = document.createElement('p');
  msg.className = 'ride-rating-summary-message';
  msg.textContent = message ? 'رسالتك: ' + message : 'من غير رسالة';
  text.append(heading, stars, msg);
  card.append(text, buildRideDetailsToggle(ride));
  return card;
}
window.buildRatingSummaryCard = buildRatingSummaryCard;

// نجوم كبيرة سهلة اللمس على الموبايل مع وصف واضح لكل اختيار.
function buildMobileRatingStars(onSelect, label) {
  const labels = ['ضعيف', 'مقبول', 'جيد', 'جيد جدًا', 'ممتاز'];
  const wrap = document.createElement('div');
  wrap.className = 'mobile-rating-picker';
  const stars = document.createElement('div');
  stars.className = 'ride-rating-stars mobile-rating-stars';
  stars.setAttribute('role', 'radiogroup');
  stars.setAttribute('aria-label', label);
  const hint = document.createElement('p');
  hint.className = 'mobile-rating-hint';
  hint.textContent = 'دوس على عدد النجوم اللي تختاره';
  let selected = 0;
  for (let n = 1; n <= 5; n++) {
    const b = document.createElement('button');
    b.className = 'mobile-rating-star';
    b.type = 'button';
    b.innerHTML = '<span aria-hidden="true">★</span><small>' + n + '</small>';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', 'false');
    b.setAttribute('aria-label', `${n} من 5 — ${labels[n - 1]}`);
    b.addEventListener('click', () => {
      selected = n;
      [...stars.children].forEach((star, index) => {
        star.classList.toggle('is-selected', index < n);
        star.setAttribute('aria-checked', String(index + 1 === n));
      });
      hint.textContent = `اخترت ${n} من 5 — ${labels[n - 1]}`;
      onSelect(n);
    });
    stars.appendChild(b);
  }
  wrap.append(stars, hint);
  wrap.getSelected = () => selected;
  return wrap;
}
window.buildMobileRatingStars = buildMobileRatingStars;

function buildRatingBlock(ride) {
  const wrap = document.createElement('div');
  wrap.className = 'ride-rating-block';
  if (ride.rating) {
    wrap.appendChild(buildRatingSummaryCard(
      ride, 'تقييمك للكابتن', ride.rating, ride.rating_comment));
    return wrap;
  }
  const label = document.createElement('div');
  label.className = 'ride-rating-title';
  label.textContent = 'قيّم الكابتن';
  const note = document.createElement('p');
  note.className = 'muted ride-rating-note';
  note.textContent = 'اختار النجوم واكتب رسالة لو حابب، وبعدين دوس إرسال التقييم.';
  let selectedRating = 0;
  const submit = document.createElement('button');
  submit.className = 'btn-primary ride-rating-submit mobile-rating-submit';
  submit.type = 'button';
  submit.textContent = 'إرسال التقييم';
  submit.disabled = true;
  const picker = buildMobileRatingStars((n) => {
    selectedRating = n;
    submit.disabled = false;
    submit.textContent = `إرسال التقييم (${n} ★)`;
  }, 'تقييم الكابتن من 5');
  const commentInput = document.createElement('textarea');
  commentInput.className = 'ride-rating-comment mobile-rating-comment';
  commentInput.rows = 3;
  commentInput.maxLength = 500;
  commentInput.placeholder = 'اكتب رسالتك عن الكابتن (اختياري)...';
  commentInput.setAttribute('aria-label', 'رسالتك عن الكابتن');
  submit.addEventListener('click', () => {
    if (selectedRating) rateRide(ride, selectedRating, commentInput.value.trim(), wrap, submit);
  });
  wrap.append(label, note, picker, commentInput, submit);
  return wrap;
}

async function rateRide(ride, rating, comment, wrap, submit) {
  const token = localStorage.getItem('sikka_token');
  if (submit) { submit.disabled = true; submit.textContent = 'جاري إرسال التقييم...'; }
  try {
    const res = await fetch(`/api/rides/${ride.id}/rate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
      },
      body: JSON.stringify({ rating, comment }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'حصلت مشكلة، حاول تاني');
    ride.rating = rating;
    ride.rating_comment = comment || null;
    wrap.replaceChildren(buildRatingSummaryCard(
      ride, 'تقييمك للكابتن', rating, comment));
  } catch (err) {
    alert(err.message);
    if (submit) { submit.disabled = false; submit.textContent = `إرسال التقييم (${rating} ★)`; }
  }
}

// ---------- الإلغاء ----------
async function cancelRide(id, btn, status) {
  const choice = await askCancelReason('rider');
  if (!choice) return;

  const token = localStorage.getItem('sikka_token');
  btn.disabled = true;
  btn.textContent = 'جاري إرسال السبب للإدارة...';

  try {
    const endpoint = ['accepted', 'arrived'].includes(status)
      ? `/api/rides/${id}/cancel-request` : `/api/rides/${id}/cancel`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(choice),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'حصلت مشكلة، حاول تاني');
    if (data.message) window.showToast?.(data.message);
    loadRides();
  } catch (err) {
    alert(err.message);
    btn.disabled = false;
    btn.textContent = status === 'requested'
      ? 'إلغاء الطلب' : '💬 تواصل مع الإدارة للإلغاء';
  }
}