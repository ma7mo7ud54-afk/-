/* Sikka home dashboard: real account data + shortcuts to existing features.
   No invented offers, places, rides, points, or subscription state. */
(function () {
  'use strict';

  var home = document.getElementById('home');
  if (!home) return;

  var lastLoadedAt = 0;
  var lastIdentity = '';
  var loading = null;
  var referralCode = '';

  var STATUS = {
    requested: 'تم الطلب', accepted: 'السواق جاي', arrived: 'السواق وصل',
    started: 'الرحلة بدأت', completed: 'خلصت', cancelled: 'اتلغت'
  };

  function $(id) { return document.getElementById(id); }
  function token() {
    try { return localStorage.getItem('sikka_token'); } catch (_) { return null; }
  }
  function identity() {
    var user = window.currentUser || {};
    return (token() || '') + ':' + (user.id || '') + ':' + (user.role || '');
  }
  function api(path) {
    if (typeof window.authFetch === 'function') return window.authFetch(path);
    return fetch(path, { headers: { Authorization: 'Bearer ' + token() } })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (!res.ok) throw new Error(data.error || 'حصلت مشكلة، حاول تاني');
          return data;
        });
      });
  }
  function clear(node) { if (node) node.textContent = ''; }
  function text(tag, value, className) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    node.textContent = value == null ? '' : String(value);
    return node;
  }
  function muted(value) { return text('p', value, 'muted'); }
  function dateText(value) {
    var date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('ar-EG', {
      day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit'
    });
  }
  function money(value) {
    var number = Number(value);
    return Number.isFinite(number) ? number.toFixed(2).replace(/\.00$/, '') + ' جنيه' : '—';
  }
  function toast(message) {
    if (typeof window.showToast === 'function') window.showToast(message);
  }
  function goRideWithPlace(place) {
    if (!place || !Number.isFinite(Number(place.lat)) || !Number.isFinite(Number(place.lng))) {
      if (typeof window.showScreen === 'function') window.showScreen('ride');
      return;
    }
    if (window.SikkaRide && typeof window.SikkaRide.usePlace === 'function') {
      window.SikkaRide.usePlace({
        name: place.name || place.label || 'الوجهة',
        label: place.label || place.name || 'الوجهة',
        lat: Number(place.lat), lng: Number(place.lng)
      }, 'dest');
    } else if (typeof window.showScreen === 'function') {
      window.showScreen('ride');
    }
  }

  function quickButton(title, place, detail) {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'home-quick-btn';
    button.appendChild(text('strong', title));
    button.appendChild(text('span', detail || place.label || place.name || 'اطلب لهناك'));
    button.addEventListener('click', function () { goRideWithPlace(place); });
    return button;
  }

  function renderQuick(quick, savedPlaces) {
    var box = $('homeQuickBody');
    if (!box) return;
    clear(box);
    quick = quick || {};
    var places = Array.isArray(savedPlaces) ? savedPlaces : [];
    var byName = function (names) {
      return places.find(function (place) {
        return names.indexOf(String(place.name || '').trim().toLowerCase()) !== -1;
      });
    };
    var homePlace = quick.home || byName(['home', 'البيت', 'المنزل', 'بيتي']);
    var workPlace = quick.work || byName(['work', 'الشغل', 'العمل', 'شغلي']);
    var last = quick.last_ride;
    var frequent = Array.isArray(quick.frequent_destinations) ? quick.frequent_destinations : [];
    var buttons = [];

    if (last) {
      buttons.push(quickButton('زي آخر مرة', {
        label: last.dest_label, lat: last.dest_lat, lng: last.dest_lng
      }, window.sikkaRidePlaceLabel(last, 'dest')));
    }
    if (homePlace) buttons.push(quickButton('البيت', homePlace));
    if (workPlace) buttons.push(quickButton('الشغل', workPlace));
    frequent.slice(0, 3).forEach(function (place) {
      var already = buttons.some(function (button) {
        return button.textContent.indexOf(place.label || '') !== -1 && place.label;
      });
      if (!already) {
        buttons.push(quickButton('وجهة متكررة', place,
          (place.label || 'وجهة سابقة') + (place.trips_count ? ' · ' + place.trips_count + ' مرة' : '')));
      }
    });

    if (!buttons.length) {
      box.appendChild(muted('لسه مفيش مشاوير أو أماكن محفوظة. اطلب أول مشوار أو احفظ البيت والشغل، وهتظهر اختصاراتك هنا.'));
      var actions = document.createElement('div');
      actions.className = 'home-inline-actions';
      actions.append(saved);
      box.appendChild(actions);
      return;
    }
    var grid = document.createElement('div');
    grid.className = 'home-quick-grid';
    buttons.slice(0, 6).forEach(function (button) { grid.appendChild(button); });
    box.appendChild(grid);
  }

  function renderHistory(history) {
    var box = $('homeHistoryBody');
    if (!box) return;
    clear(box);
    var rides = history && Array.isArray(history.rides) ? history.rides : [];
    if (!rides.length) {
      var empty = text('div', '', 'home-history-empty');
      empty.appendChild(text('strong', 'لسه مفيش طلبات في سجلك'));
      empty.appendChild(muted('أول مشوار تطلبه أو تقبله ككابتن هيظهر هنا بحالته وسعره، وتقدر تتابع كل طلباتك من «رحلاتي».'));
      box.appendChild(empty);
      return;
    }
    var list = text('div', '', 'home-history-list');
    rides.slice(0, 4).forEach(function (ride) {
      var item = text('article', '', 'home-history-item');
      var top = text('div', '', 'home-history-top');
      top.appendChild(text('strong',
        (window.sikkaRidePlaceLabel(ride, 'pickup')) + ' ← ' + (window.sikkaRidePlaceLabel(ride, 'dest')),
        'home-history-route'));
      top.appendChild(text('span', STATUS[ride.status] || ride.status || 'طلب',
        'home-history-status status-' + String(ride.status || 'requested')));
      item.appendChild(top);
      item.appendChild(muted([
        dateText(ride.created_at),
        money(ride.final_price != null ? ride.final_price : ride.price),
        ride.payment_method === 'wallet' ? 'محفظة' : 'كاش',
        ride.perspective === 'driver' ? 'كـكابتن' : 'كـراكب'
      ].filter(Boolean).join(' · ')));
      list.appendChild(item);
    });
    box.appendChild(list);
    if (rides.length > 4) {
      box.appendChild(muted('وآخر ' + Math.min(4, rides.length) + ' طلبات باينة هنا، والباقي في قسم رحلاتي.'));
    }
  }
  function renderPoints(profile, growth) {
    var points = growth && growth.loyalty_points != null
      ? Number(growth.loyalty_points)
      : profile && profile.loyalty_points != null ? Number(profile.loyalty_points) : null;
    referralCode = (growth && (growth.referral_code || (growth.referral && growth.referral.code))) ||
      (profile && profile.referral_code) || '';
    var stat = $('homePointsStat');
    if (stat) stat.textContent = points == null ? '—' : String(points);
  }

  function renderStats(profile) {
    if (!profile) return;
    var trips = Number(profile.rider_trips || 0) + Number(profile.driver_trips || 0);
    if ($('homeTripsStat')) $('homeTripsStat').textContent = String(trips);
    if ($('homeNotifStat')) $('homeNotifStat').textContent = String(Number(profile.unread_notifications || 0));
  }

  function renderUnavailable() {
    ['homeQuickBody', 'homeHistoryBody']
      .forEach(function (id) {
        var box = $(id);
        if (!box) return;
        clear(box);
        box.appendChild(muted('معرفناش نحمّل البيانات دي دلوقتي.'));
      });
  }

  function load(force) {
    if (!token() || !home.classList.contains('active')) return Promise.resolve();
    var currentIdentity = identity();
    if (!force && currentIdentity === lastIdentity && Date.now() - lastLoadedAt < 30000) {
      return Promise.resolve();
    }
    if (loading) return loading;
    lastIdentity = currentIdentity;

    loading = Promise.allSettled([
      api('/api/account/profile'),
      api('/api/growth/home'),
      api('/api/expansion/quick-suggestions'),
      api('/api/account/history'),
      api('/api/account/saved-places')
    ]).then(function (results) {
      var value = function (index) {
        return results[index].status === 'fulfilled' ? results[index].value : null;
      };
      var profile = value(0);
      var growth = value(1);
      var quick = value(2);
      var history = value(3);
      var saved = value(4);
      var places = saved && Array.isArray(saved.places) ? saved.places : [];

      if (!profile && !growth && !quick && !history && !saved) {
        renderUnavailable();
        return;
      }
      renderStats(profile);
      renderQuick(quick, places);
      renderHistory(history);
      renderPoints(profile, growth);
      lastLoadedAt = Date.now();
    }).catch(renderUnavailable).then(function () { loading = null; });
    return loading;
  }

  function bindActions() {
    var historyAll = $('homeHistoryAllBtn');
    if (historyAll) historyAll.addEventListener('click', function () {
      var isDriver = window.currentUser && window.currentUser.role === 'driver';
      if (typeof window.showScreen === 'function') {
        window.showScreen(isDriver ? 'driverRides' : 'rides');
      }
      setTimeout(function () {
        if (isDriver && typeof window.loadDriverRides === 'function') window.loadDriverRides();
        if (!isDriver && typeof window.loadRides === 'function') window.loadRides();
      }, 50);
    });
  }

  bindActions();

  if (window.MutationObserver) {
    new MutationObserver(function () {
      if (home.classList.contains('active')) load(false);
    }).observe(home, { attributes: true, attributeFilter: ['class'] });
  }
  window.addEventListener('focus', function () { load(false); });
  setInterval(function () {
    if (home.classList.contains('active') && identity() !== lastIdentity) load(true);
  }, 3000);
  load(true);
  window.refreshSikkaHomeDashboard = function () { return load(true); };
})();
