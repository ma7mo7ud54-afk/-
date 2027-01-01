const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const {
  ensureGrowthSchema,
  createGrowthRouter,
  createGrowthHelpers,
  recordServiceEvent,
  GROWTH_SCHEMA_SQL,
  deliveryQuote,
  deliveryPin,
  validateBannerLink,
  validateImageDataUrl,
  sanitizeServiceMessage,
  calculateSubscriptionDiscountCents,
  csvEscape,
  manualTopupNumbers,
} = require('../src/features-growth');

// Fake DB بنفس أسلوب بقية المشروع: حالة في الذاكرة وتمييز الاستعلامات
// بعلامات /*growth:...*/ الموجودة في SQL نفسه، وtx يعمل snapshot ويرجع
// بيه عند throw محاكاةً لـrollback.
const SECRET = 'growth-test-secret';
const JPEG_DATA_URL = `data:image/jpeg;base64,${
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01])
    .toString('base64')}`;

function seedState() {
  const now = new Date();
  const iso = (d) => d.toISOString();
  return {
    users: [
      { id: 1, full_name: 'مرسل', phone: '01012345678', email: 'sender@example.com', role: 'rider', is_driver: false, is_active: true, verified: true, wallet_balance_cents: 100000, loyalty_points: 250, referral_code: 'SIKKA-SEND01' },
      { id: 2, full_name: 'موظف', phone: '01112345678', email: 'emp@example.com', role: 'rider', is_driver: false, is_active: true, verified: true, wallet_balance_cents: 3000, loyalty_points: 0, referral_code: null },
      { id: 3, full_name: 'أدمن', phone: '01098765432', email: 'admin@example.com', role: 'admin', is_driver: false, is_active: true, verified: true, wallet_balance_cents: 0, loyalty_points: 0, referral_code: null },
      { id: 4, full_name: 'سواق', phone: '01512345678', email: 'driver@example.com', role: 'driver', is_driver: true, is_active: true, verified: true, wallet_balance_cents: 5000, loyalty_points: 0, referral_code: null, vehicle_model: 'هيونداي', vehicle_color: 'أبيض', plate_number: 'أ ب ج 123', driver_verification_status: 'verified' },
      { id: 5, full_name: 'سواق تاني', phone: '01212345678', email: 'driver2@example.com', role: 'rider', is_driver: true, is_active: true, verified: true, wallet_balance_cents: 5000, loyalty_points: 0, referral_code: null, vehicle_model: 'كيا', vehicle_color: 'أسود', plate_number: 'د هـ و 456', driver_verification_status: 'pending' },
      { id: 6, full_name: 'غريب', phone: '01198765432', email: 'other@example.com', role: 'rider', is_driver: false, is_active: true, verified: true, wallet_balance_cents: 10000, loyalty_points: 0, referral_code: null },
    ],
    rides: [
      { id: 101, rider_id: 1, driver_id: null, status: 'requested', price: 60, final_price: null, pickup_label: 'البيت', dest_label: 'الشغل', scheduled_for: iso(new Date(now.getTime() + 86400000)), company_id: null, subscription_id: null, subscription_discount_cents: 0, created_at: iso(now) },
      { id: 103, rider_id: 2, driver_id: 4, status: 'completed', price: 50, final_price: 50, company_id: null, subscription_id: null, subscription_discount_cents: 0, created_at: iso(now) },
      { id: 104, rider_id: 1, driver_id: 4, status: 'completed', price: 100, final_price: 100, company_id: null, subscription_id: null, subscription_discount_cents: 0, created_at: iso(now) },
    ],
    banners: [
      { id: 1, code: 'storexia', title: 'Storexia', body: 'متجرك جاهز', link_url: 'https://storexia.site', placement: 'landing', sort_order: 10, is_active: true, starts_at: null, ends_at: null, created_by: null, impressions: 0, clicks: 0, created_at: iso(now), updated_at: iso(now) },
      { id: 2, code: 'referral', title: 'ادعُ صاحبك', body: null, link_url: '/?tab=referral', placement: 'drawer', sort_order: 10, is_active: true, starts_at: null, ends_at: null, created_by: null, impressions: 0, clicks: 0, created_at: iso(now), updated_at: iso(now) },
      { id: 3, code: 'driver_recruitment', title: 'اشتغل سواق', body: null, link_url: '/?driver=1', placement: 'rider_sheet', sort_order: 10, is_active: true, starts_at: null, ends_at: null, created_by: null, impressions: 0, clicks: 0, created_at: iso(now), updated_at: iso(now) },
      { id: 4, code: 'hidden', title: 'مخفي', body: null, link_url: null, placement: 'landing', sort_order: 1, is_active: false, starts_at: null, ends_at: null, created_by: null, impressions: 0, clicks: 0, created_at: iso(now), updated_at: iso(now) },
    ],
    plans: [
      { id: 1, code: 'student', name: 'اشتراك الطلاب', description: null, audience: 'student', price_cents: 4900, duration_days: 30, discount_percent_bps: 1500, max_discount_cents_per_ride: 1500, included_rides: 30, priority: false, is_active: true, created_at: iso(now), updated_at: iso(now) },
      { id: 2, code: 'employee', name: 'اشتراك الموظفين', description: null, audience: 'employee', price_cents: 9900, duration_days: 30, discount_percent_bps: 2000, max_discount_cents_per_ride: 2500, included_rides: 60, priority: true, is_active: true, created_at: iso(now), updated_at: iso(now) },
      { id: 3, code: 'rider', name: 'اشتراك سكة بلس', description: null, audience: 'rider', price_cents: 7900, duration_days: 30, discount_percent_bps: 1000, max_discount_cents_per_ride: 2000, included_rides: 40, priority: true, is_active: true, created_at: iso(now), updated_at: iso(now) },
    ],
    subscriptions: [],
    companies: [],
    members: [],
    companyTx: [],
    deliveries: [],
    offers: [],
    messages: [],
    transfers: [],
    documents: [],
    walletTx: [],
    serviceEvents: [],
    settings: [{ key: 'maintenance', value: { enabled: false, message: null }, updated_by: null, updated_at: iso(now) }],
    savedPlaces: [{ id: 1, user_id: 1 }, { id: 2, user_id: 1 }],
    supportMessages: [{ id: 1, status: 'open' }],
    counters: {},
  };
}

async function startGrowth() {
  const S = seedState();
  const notifications = [];
  const driverNotifications = [];
  const schemaCalls = [];
  const nowIso = () => new Date().toISOString();
  const clone = (row) => (row ? structuredClone(row) : null);
  const dup = () => { const err = new Error('duplicate'); err.code = '23505'; return err; };
  const nextId = (table) => {
    S.counters[table] = (S.counters[table] || 100) + 1;
    return S.counters[table];
  };
  const stamp = (row) => ({ created_at: nowIso(), updated_at: nowIso(), ...row });

  function execute(marker, sql, params) {
    const byId = (rows, id) => rows.find((row) => Number(row.id) === Number(id)) || null;
    switch (marker) {
      case 'banners_public': {
        const [placement, limit] = params;
        const now = Date.now();
        return S.banners
          .filter((b) => b.is_active !== false &&
            (!b.starts_at || new Date(b.starts_at).getTime() <= now) &&
            (!b.ends_at || new Date(b.ends_at).getTime() > now) &&
            (!placement || b.placement === placement))
          .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id)
          .slice(0, limit).map(clone);
      }
      case 'banner_event': {
        const banner = byId(S.banners, params[0]);
        if (!banner || banner.is_active === false) return [];
        const column = /SET clicks/.test(sql) ? 'clicks' : 'impressions';
        banner[column] += 1;
        return [clone(banner)];
      }
      case 'banners_admin':
        return [...S.banners].sort((a, b) => a.id - b.id).map(clone);
      case 'banner_by_id': {
        const row = byId(S.banners, params[0]);
        return row ? [clone(row)] : [];
      }
      case 'banner_insert': {
        if (params[0] && S.banners.some((b) => b.code === params[0])) throw dup();
        const row = stamp({
          id: nextId('banners'), code: params[0], title: params[1], body: params[2],
          link_url: params[3], placement: params[4], sort_order: params[5],
          is_active: params[6], starts_at: params[7], ends_at: params[8],
          created_by: params[9], impressions: 0, clicks: 0,
        });
        S.banners.push(row);
        return [clone(row)];
      }
      case 'banner_update': {
        const row = byId(S.banners, params[9]);
        if (!row) return [];
        if (params[0] && S.banners.some((b) => b.id !== row.id && b.code === params[0])) throw dup();
        Object.assign(row, {
          code: params[0], title: params[1], body: params[2], link_url: params[3],
          placement: params[4], sort_order: params[5], is_active: params[6],
          starts_at: params[7], ends_at: params[8], updated_at: nowIso(),
        });
        return [clone(row)];
      }
      case 'banner_delete': {
        const index = S.banners.findIndex((b) => b.id === params[0]);
        if (index < 0) return [];
        return [{ id: S.banners.splice(index, 1)[0].id }];
      }
      case 'user_by_id':
      case 'user_by_id_for_update': {
        const row = byId(S.users, params[0]);
        return row ? [clone(row)] : [];
      }
      case 'user_by_phone': {
        const row = S.users.find((u) => u.phone === params[0]);
        return row ? [clone(row)] : [];
      }
      case 'users_by_ids':
      case 'users_for_update':
        return S.users.filter((u) => params[0].includes(u.id))
          .sort((a, b) => a.id - b.id).map(clone);
      case 'wallet_debit': {
        const user = byId(S.users, params[1]);
        if (!user || user.wallet_balance_cents < params[0]) return [];
        user.wallet_balance_cents -= params[0];
        return [{ wallet_balance_cents: user.wallet_balance_cents }];
      }
      case 'wallet_credit': {
        const user = byId(S.users, params[1]);
        if (!user) return [];
        user.wallet_balance_cents += params[0];
        return [{ wallet_balance_cents: user.wallet_balance_cents }];
      }
      case 'wallet_tx_insert': {
        S.walletTx.push(stamp({
          id: nextId('walletTx'), user_id: params[0], ride_id: null, type: params[1],
          amount_cents: params[2], balance_after_cents: params[3], description: params[4],
        }));
        return [];
      }
      case 'saved_places_count':
        return [{ count: S.savedPlaces.filter((p) => p.user_id === params[0]).length }];
      case 'next_scheduled_ride': {
        const rows = S.rides.filter((r) => r.rider_id === params[0] &&
          r.scheduled_for && new Date(r.scheduled_for).getTime() > Date.now() &&
          ['requested', 'accepted'].includes(r.status))
          .sort((a, b) => new Date(a.scheduled_for) - new Date(b.scheduled_for));
        return rows.length ? [clone(rows[0])] : [];
      }
      case 'deliveries_counts': {
        const mine = S.deliveries;
        const uid = params[0];
        return [{
          sender_active: mine.filter((d) => d.sender_id === uid && ['requested', 'accepted', 'picked_up'].includes(d.status)).length,
          sender_delivered: mine.filter((d) => d.sender_id === uid && d.status === 'delivered').length,
          driver_active: mine.filter((d) => d.driver_id === uid && ['accepted', 'picked_up'].includes(d.status)).length,
          driver_delivered: mine.filter((d) => d.driver_id === uid && d.status === 'delivered').length,
        }];
      }
      case 'delivery_insert': {
        const row = stamp({
          id: nextId('deliveries'), sender_id: params[0], driver_id: null,
          pickup_lat: params[1], pickup_lng: params[2], pickup_label: params[3],
          dest_lat: params[4], dest_lng: params[5], dest_label: params[6],
          recipient_name: params[7], recipient_phone: params[8],
          package_size: params[9], weight_kg: params[10], description: params[11],
          suggested_price: params[12], price: params[13], final_price: null,
          status: 'requested', payment_method: params[14], payment_status: 'pending',
          commission_cents: 0, driver_earning_cents: 0,
          pickup_pin_attempts: 0, delivery_pin_attempts: 0,
          proof_note: null, proof_data_url: null, driver_lat: null, driver_lng: null,
          location_at: null, accepted_at: null, picked_up_at: null,
          delivered_at: null, cancelled_at: null,
        });
        S.deliveries.push(row);
        return [clone(row)];
      }
      case 'delivery_by_id':
      case 'delivery_by_id_for_update': {
        const row = byId(S.deliveries, params[0]);
        return row ? [clone(row)] : [];
      }
      case 'deliveries_mine': {
        const [uid, as] = params;
        return S.deliveries.filter((d) =>
          (as === 'sender' && d.sender_id === uid) ||
          (as === 'driver' && d.driver_id === uid) ||
          (!as && (d.sender_id === uid || d.driver_id === uid)))
          .sort((a, b) => b.id - a.id).map(clone);
      }
      case 'deliveries_available':
        return S.deliveries.filter((d) => d.status === 'requested' && d.sender_id !== params[0])
          .sort((a, b) => b.id - a.id).map(clone);
      case 'delivery_accept': {
        const row = byId(S.deliveries, params[2]);
        if (!row || row.status !== 'requested') return [];
        Object.assign(row, {
          status: 'accepted', driver_id: params[0], price: params[1],
          final_price: params[1], accepted_at: nowIso(), updated_at: nowIso(),
        });
        return [clone(row)];
      }
      case 'delivery_pin_attempt': {
        const row = byId(S.deliveries, params[0]);
        if (row) {
          if (params[1] === 'pickup') row.pickup_pin_attempts += 1;
          else row.delivery_pin_attempts += 1;
        }
        return [];
      }
      case 'delivery_pickup': {
        const row = byId(S.deliveries, params[0]);
        if (!row || row.status !== 'accepted') return [];
        Object.assign(row, { status: 'picked_up', picked_up_at: nowIso(), updated_at: nowIso() });
        return [clone(row)];
      }
      case 'delivery_deliver': {
        const row = byId(S.deliveries, params[5]);
        if (!row || row.status !== 'picked_up') return [];
        Object.assign(row, {
          status: 'delivered', delivered_at: nowIso(), updated_at: nowIso(),
          payment_status: params[0], commission_cents: params[1],
          driver_earning_cents: params[2], proof_note: params[3], proof_data_url: params[4],
        });
        return [clone(row)];
      }
      case 'delivery_cancel': {
        const row = byId(S.deliveries, params[0]);
        if (!row || !['requested', 'accepted'].includes(row.status)) return [];
        Object.assign(row, { status: 'cancelled', cancelled_at: nowIso(), updated_at: nowIso() });
        return [clone(row)];
      }
      case 'delivery_location': {
        const row = byId(S.deliveries, params[2]);
        if (!row) return [];
        Object.assign(row, {
          driver_lat: params[0], driver_lng: params[1],
          location_at: nowIso(), updated_at: nowIso(),
        });
        return [clone(row)];
      }
      case 'offer_upsert': {
        let row = S.offers.find((o) => o.delivery_id === params[0] && o.driver_id === params[1]);
        if (row) {
          Object.assign(row, { price: params[2], message: params[3], status: 'pending', updated_at: nowIso() });
        } else {
          row = stamp({
            id: nextId('offers'), delivery_id: params[0], driver_id: params[1],
            price: params[2], message: params[3], status: 'pending',
          });
          S.offers.push(row);
        }
        return [clone(row)];
      }
      case 'offers_for_delivery':
        return S.offers.filter((o) => o.delivery_id === params[0])
          .sort((a, b) => a.price - b.price || a.id - b.id).map(clone);
      case 'offer_by_id': {
        const row = byId(S.offers, params[0]);
        return row ? [clone(row)] : [];
      }
      case 'offer_accept_update': {
        const row = byId(S.offers, params[0]);
        if (row && row.delivery_id === params[1]) row.status = 'accepted';
        return [];
      }
      case 'offers_reject_others':
        for (const offer of S.offers) {
          if (offer.delivery_id === params[0] && offer.status === 'pending') {
            offer.status = 'rejected';
          }
        }
        return [];
      case 'messages_for_delivery':
        return S.messages.filter((m) => m.delivery_id === params[0])
          .sort((a, b) => a.id - b.id).map(clone);
      case 'message_insert': {
        const row = { id: nextId('messages'), delivery_id: params[0], sender_id: params[1], message: params[2], created_at: nowIso() };
        S.messages.push(row);
        return [clone(row)];
      }
      case 'plans_active':
        return S.plans.filter((p) => p.is_active !== false)
          .sort((a, b) => a.price_cents - b.price_cents).map(clone);
      case 'plans_all':
        return [...S.plans].sort((a, b) => a.id - b.id).map(clone);
      case 'plan_by_id': {
        const row = byId(S.plans, params[0]);
        return row ? [clone(row)] : [];
      }
      case 'plan_insert': {
        if (S.plans.some((p) => p.code === params[0])) throw dup();
        const row = stamp({
          id: nextId('plans'), code: params[0], name: params[1], description: params[2],
          audience: params[3], price_cents: params[4], duration_days: params[5],
          discount_percent_bps: params[6], max_discount_cents_per_ride: params[7],
          included_rides: params[8], priority: params[9], is_active: params[10],
        });
        S.plans.push(row);
        return [clone(row)];
      }
      case 'plan_update': {
        const row = byId(S.plans, params[11]);
        if (!row) return [];
        if (S.plans.some((p) => p.id !== row.id && p.code === params[0])) throw dup();
        Object.assign(row, {
          code: params[0], name: params[1], description: params[2], audience: params[3],
          price_cents: params[4], duration_days: params[5], discount_percent_bps: params[6],
          max_discount_cents_per_ride: params[7], included_rides: params[8],
          priority: params[9], is_active: params[10], updated_at: nowIso(),
        });
        return [clone(row)];
      }
      case 'plan_deactivate': {
        const row = byId(S.plans, params[0]);
        if (!row) return [];
        row.is_active = false;
        return [clone(row)];
      }
      case 'plan_delete': {
        const index = S.plans.findIndex((p) => p.id === params[0]);
        if (index < 0) return [];
        return [{ id: S.plans.splice(index, 1)[0].id }];
      }
      case 'subs_count_for_plan':
        return [{ count: S.subscriptions.filter((s) => s.plan_id === params[0]).length }];
      case 'subs_for_user':
      case 'subs_for_user_for_update':
        return S.subscriptions.filter((s) => s.user_id === params[0])
          .sort((a, b) => new Date(b.ends_at) - new Date(a.ends_at) || b.id - a.id)
          .slice(0, 10).map(clone);
      case 'sub_by_id_for_update': {
        const row = byId(S.subscriptions, params[0]);
        return row ? [clone(row)] : [];
      }
      case 'sub_insert': {
        const row = stamp({
          id: nextId('subscriptions'), user_id: params[0], plan_id: params[1],
          status: 'active', starts_at: params[2], ends_at: params[3],
          rides_used: 0, auto_renew: false,
        });
        S.subscriptions.push(row);
        return [clone(row)];
      }
      case 'sub_extend': {
        const row = byId(S.subscriptions, params[2]);
        if (!row) return [];
        Object.assign(row, {
          status: 'active', starts_at: params[0], ends_at: params[1],
          rides_used: 0, auto_renew: false, updated_at: nowIso(),
        });
        return [clone(row)];
      }
      case 'sub_update': {
        const row = byId(S.subscriptions, params[0]);
        if (!row) return [];
        row.status = /status = 'cancelled'/.test(sql) ? 'cancelled' : 'active';
        row.auto_renew = false;
        row.updated_at = nowIso();
        return [clone(row)];
      }
      case 'sub_consume_ride': {
        const row = byId(S.subscriptions, params[0]);
        if (!row) return [];
        row.rides_used += 1;
        return [clone(row)];
      }
      case 'ride_by_id_for_update': {
        const row = byId(S.rides, params[0]);
        return row ? [clone(row)] : [];
      }
      case 'ride_set_subscription': {
        const row = byId(S.rides, params[2]);
        if (row && row.subscription_id == null) {
          row.subscription_id = params[0];
          row.subscription_discount_cents = params[1];
        }
        return [];
      }
      case 'ride_set_company': {
        const row = byId(S.rides, params[1]);
        if (row && row.company_id == null) row.company_id = params[0];
        return [];
      }
      default:
        return undefined;
    }
  }

  function execute2(marker, sql, params) {
    const byId = (rows, id) => rows.find((row) => Number(row.id) === Number(id)) || null;
    switch (marker) {
      case 'companies_count_owner':
        return [{ count: S.companies.filter((c) => c.owner_id === params[0] && c.is_active !== false).length }];
      case 'company_insert': {
        const row = stamp({
          id: nextId('companies'), name: params[0], owner_id: params[1],
          wallet_balance_cents: 0, monthly_limit_cents: params[2], is_active: true,
        });
        S.companies.push(row);
        return [clone(row)];
      }
      case 'companies_by_ids':
        return S.companies.filter((c) => params[0].includes(c.id)).map(clone);
      case 'company_by_id':
      case 'company_by_id_for_update': {
        const row = byId(S.companies, params[0]);
        return row ? [clone(row)] : [];
      }
      case 'company_update': {
        const row = byId(S.companies, params[3]);
        if (!row) return [];
        Object.assign(row, {
          name: params[0], monthly_limit_cents: params[1],
          is_active: params[2], updated_at: nowIso(),
        });
        return [clone(row)];
      }
      case 'company_wallet_debit': {
        const row = byId(S.companies, params[1]);
        if (!row || row.wallet_balance_cents < params[0]) return [];
        row.wallet_balance_cents -= params[0];
        return [{ wallet_balance_cents: row.wallet_balance_cents }];
      }
      case 'company_wallet_credit': {
        const row = byId(S.companies, params[1]);
        if (!row) return [];
        row.wallet_balance_cents += params[0];
        return [{ wallet_balance_cents: row.wallet_balance_cents }];
      }
      case 'member_insert': {
        const ownerInsert = params.length === 2;
        const row = stamp({
          id: nextId('members'), company_id: params[0], user_id: params[1],
          role: ownerInsert ? 'manager' : params[2],
          status: ownerInsert ? 'accepted' : 'invited',
          monthly_limit_cents: ownerInsert ? null : params[3],
        });
        S.members.push(row);
        return [clone(row)];
      }
      case 'member_by_company_user': {
        const row = S.members.find((m) => m.company_id === params[0] && m.user_id === params[1]);
        return row ? [clone(row)] : [];
      }
      case 'member_by_id': {
        const row = byId(S.members, params[0]);
        return row ? [clone(row)] : [];
      }
      case 'member_update': {
        const row = byId(S.members, params[3]);
        if (!row) return [];
        Object.assign(row, {
          role: params[0], status: params[1],
          monthly_limit_cents: params[2], updated_at: nowIso(),
        });
        return [clone(row)];
      }
      case 'memberships_for_user':
        return S.members.filter((m) => m.user_id === params[0])
          .sort((a, b) => b.id - a.id).map(clone);
      case 'members_of_company':
        return S.members.filter((m) => m.company_id === params[0])
          .sort((a, b) => a.id - b.id).map(clone);
      case 'company_spent':
      case 'member_spent': {
        const companyId = params[0];
        const userId = marker === 'member_spent' ? params[1] : null;
        const start = new Date(marker === 'member_spent' ? params[2] : params[1]).getTime();
        const spent = S.companyTx
          .filter((t) => t.company_id === companyId &&
            (userId === null || t.user_id === userId) &&
            ['ride_debit', 'refund'].includes(t.type) &&
            new Date(t.created_at).getTime() >= start)
          .reduce((sum, t) => sum - t.amount_cents, 0);
        return [{ spent_cents: spent }];
      }
      case 'company_tx_by_ride': {
        const row = S.companyTx.find((t) =>
          t.company_id === params[0] && t.ride_id === params[1] && t.type === params[2]);
        return row ? [clone(row)] : [];
      }
      case 'company_tx_insert': {
        if (params[2] != null && S.companyTx.some((t) =>
          t.company_id === params[0] && t.ride_id === params[2] && t.type === params[3])) {
          throw dup();
        }
        const row = {
          id: nextId('companyTx'), company_id: params[0], user_id: params[1],
          ride_id: params[2], type: params[3], amount_cents: params[4],
          balance_after_cents: params[5], description: params[6], created_at: nowIso(),
        };
        S.companyTx.push(row);
        return [clone(row)];
      }
      case 'company_tx_period': {
        const [companyId, start, end] = params;
        return S.companyTx.filter((t) => t.company_id === companyId &&
          new Date(t.created_at).getTime() >= new Date(start).getTime() &&
          new Date(t.created_at).getTime() < new Date(end).getTime())
          .sort((a, b) => a.id - b.id).map(clone);
      }
      case 'rides_for_company_period': {
        const [companyId, start, end] = params;
        return S.rides.filter((r) => r.company_id === companyId &&
          new Date(r.created_at).getTime() >= new Date(start).getTime() &&
          new Date(r.created_at).getTime() < new Date(end).getTime())
          .sort((a, b) => a.id - b.id).map(clone);
      }
      case 'transfer_insert': {
        if (S.transfers.some((t) => t.transaction_ref === params[5])) throw dup();
        const row = stamp({
          id: nextId('transfers'), user_id: params[0], company_id: params[1],
          kind: params[2], amount_cents: params[3], method: params[4],
          transaction_ref: params[5], proof_data_url: params[6], status: 'pending',
          admin_note: null, reviewed_by: null, reviewed_at: null,
        });
        S.transfers.push(row);
        return [clone(row)];
      }
      case 'transfers_for_user':
        return S.transfers.filter((t) => t.user_id === params[0])
          .sort((a, b) => b.id - a.id)
          .map((t) => ({ ...clone(t), has_proof: Boolean(t.proof_data_url), proof_data_url: undefined }));
      case 'transfers_admin': {
        const [status, kind] = params;
        return S.transfers
          .filter((t) => (!status || t.status === status) && (!kind || t.kind === kind))
          .sort((a, b) => ((a.status === 'pending' ? 0 : 1) - (b.status === 'pending' ? 0 : 1)) || b.id - a.id)
          .map((t) => ({ ...clone(t), has_proof: Boolean(t.proof_data_url), proof_data_url: undefined }));
      }
      case 'transfer_by_id_for_update': {
        const row = byId(S.transfers, params[0]);
        return row ? [clone(row)] : [];
      }
      case 'transfer_proof': {
        const row = byId(S.transfers, params[0]);
        return row ? [{ id: row.id, proof_data_url: row.proof_data_url }] : [];
      }
      case 'transfer_update': {
        const row = byId(S.transfers, params[4]);
        if (!row) return [];
        if (S.transfers.some((t) => t.id !== row.id && t.transaction_ref === params[2])) throw dup();
        row.status = params[0];
        if (params[1]) row.admin_note = params[1];
        row.transaction_ref = params[2];
        if (params[0] !== 'pending') {
          row.reviewed_by = params[3];
          row.reviewed_at = nowIso();
        }
        row.updated_at = nowIso();
        return [clone(row)];
      }
      case 'document_upsert': {
        let row = S.documents.find((d) => d.user_id === params[0] && d.type === params[1]);
        if (row) {
          Object.assign(row, {
            data_url: params[2], mime: params[3], size_bytes: params[4],
            status: 'pending', admin_note: null, reviewed_by: null, reviewed_at: null,
            expires_at: params[5], delete_after: params[6], updated_at: nowIso(),
          });
        } else {
          row = stamp({
            id: nextId('documents'), user_id: params[0], type: params[1],
            data_url: params[2], mime: params[3], size_bytes: params[4],
            status: 'pending', admin_note: null, reviewed_by: null, reviewed_at: null,
            expires_at: params[5], delete_after: params[6],
          });
          S.documents.push(row);
        }
        const { data_url, ...meta } = clone(row);
        void data_url;
        return [meta];
      }
      case 'documents_for_user':
        return S.documents.filter((d) => d.user_id === params[0])
          .map((d) => { const { data_url, ...meta } = clone(d); void data_url; return meta; });
      case 'document_delete': {
        const deleted = S.documents.filter((d) =>
          d.user_id === params[0] && params[1].includes(d.type));
        S.documents = S.documents.filter((d) => !deleted.includes(d));
        return deleted.map((d) => ({ id: d.id }));
      }
      case 'documents_admin': {
        const [status, type, alias] = params;
        return S.documents
          .filter((d) => (!status || d.status === status) &&
            (!type || d.type === type || d.type === alias))
          .sort((a, b) => ((a.status === 'pending' ? 0 : 1) - (b.status === 'pending' ? 0 : 1)) || b.id - a.id)
          .map((d) => { const { data_url, ...meta } = clone(d); void data_url; return meta; });
      }
      case 'document_by_id': {
        const row = byId(S.documents, params[0]);
        return row ? [clone(row)] : [];
      }
      case 'document_review': {
        const row = byId(S.documents, params[4]);
        if (!row) return [];
        row.status = params[0];
        if (params[1]) row.admin_note = params[1];
        row.reviewed_by = params[2];
        row.reviewed_at = nowIso();
        row.delete_after = params[3];
        row.updated_at = nowIso();
        const { data_url, ...meta } = clone(row);
        void data_url;
        return [meta];
      }
      case 'documents_purge': {
        const deleted = S.documents.filter((d) =>
          d.delete_after && new Date(d.delete_after).getTime() <= Date.now());
        S.documents = S.documents.filter((d) => !deleted.includes(d));
        return deleted.map((d) => ({ id: d.id }));
      }
      case 'settings_get': {
        const row = S.settings.find((s) => s.key === params[0]);
        return row ? [clone(row)] : [];
      }
      case 'settings_upsert': {
        let row = S.settings.find((s) => s.key === 'maintenance');
        const value = JSON.parse(params[0]);
        if (row) Object.assign(row, { value, updated_by: params[1], updated_at: nowIso() });
        else {
          row = { key: 'maintenance', value, updated_by: params[1], updated_at: nowIso() };
          S.settings.push(row);
        }
        return [clone(row)];
      }
      case 'service_event_insert': {
        const row = {
          id: nextId('serviceEvents'), service: params[0], status: params[1],
          code: params[2], message_safe: params[3], created_at: nowIso(),
        };
        S.serviceEvents.push(row);
        return [clone(row)];
      }
      case 'service_events_recent':
        return [...S.serviceEvents].sort((a, b) => b.id - a.id).slice(0, 100).map(clone);
      case 'counts_all':
        return [{
          users: S.users.length,
          drivers: S.users.filter((u) => u.is_driver || u.role === 'driver').length,
          rides: S.rides.length,
          deliveries: S.deliveries.length,
          companies: S.companies.length,
          active_subscriptions: S.subscriptions.filter((s) =>
            ['active', 'cancelled'].includes(s.status) &&
            new Date(s.ends_at).getTime() > Date.now()).length,
          pending_manual_transfers: S.transfers.filter((t) => t.status === 'pending').length,
          pending_driver_documents: S.documents.filter((d) => d.status === 'pending').length,
          pending_deliveries: S.deliveries.filter((d) => d.status === 'requested').length,
          open_support_messages: S.supportMessages.filter((m) => m.status === 'open').length,
        }];
      default:
        return undefined;
    }
  }

  function run(sql, params = []) {
    if (/CREATE TABLE IF NOT EXISTS app_settings/.test(sql)) {
      schemaCalls.push(sql);
      return [];
    }
    const marker = (sql.match(/\/\*growth:([a-z_]+)\*\//) || [])[1];
    const rows = execute(marker, sql, params) ?? execute2(marker, sql, params);
    if (rows === undefined) throw new Error(`Unexpected SQL (${marker}): ${sql}`);
    return rows;
  }
  async function one(sql, params = []) {
    return run(sql, params)[0] || null;
  }
  async function many(sql, params = []) {
    return run(sql, params);
  }
  async function query(sql, params = []) {
    return { rows: run(sql, params) };
  }
  async function tx(fn) {
    const snapshot = structuredClone(S);
    try {
      return await fn(null);
    } catch (err) {
      for (const key of Object.keys(S)) S[key] = snapshot[key];
      throw err;
    }
  }
  const requireAuth = (req, res, next) => {
    const user = S.users.find((u) => u.id === Number(req.headers['x-user-id'] || 1));
    if (!user) return res.status(401).json({ error: 'unauthorized' });
    req.user = { id: user.id, role: user.role };
    req.dbUser = structuredClone(user);
    return next();
  };
  const requireAdmin = (req, res, next) =>
    (req.user.role === 'admin' ? next() : res.status(403).json({ error: 'admin only' }));
  const notifier = {
    notifyUser: async (userId, payload) => { notifications.push({ userId, ...payload }); },
    notifyDrivers: async (payload) => { driverNotifications.push(payload); },
  };
  const deps = {
    query, one, many, tx, requireAuth, requireAdmin, notifier,
    commissionPercent: 15, secret: SECRET,
  };
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', createGrowthRouter(deps));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(method, path, { user = 1, body } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', 'x-user-id': String(user) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  }
  return {
    S, notifications, driverNotifications, schemaCalls, deps,
    helpers: createGrowthHelpers(deps),
    call,
    balance: (id) => S.users.find((u) => u.id === id).wallet_balance_cents,
    close: () => server.close(),
  };
}

test('schema: tables, widened wallet types, seeds, document types', async () => {
  const calls = [];
  await ensureGrowthSchema({ query: async (sql) => { calls.push(sql); } });
  assert.equal(calls.length, 1);
  const sql = calls[0];
  for (const table of [
    'app_settings', 'service_events', 'driver_documents', 'manual_transfers',
    'deliveries', 'delivery_offers', 'delivery_messages', 'subscription_plans',
    'user_subscriptions', 'companies', 'company_members', 'company_transactions',
    'banners',
  ]) {
    assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS ${table} `), table);
  }
  for (const type of [
    'test_topup', 'ride_debit', 'family_debit', 'subscription_debit',
    'manual_topup', 'delivery_debit', 'delivery_credit', 'company_debit',
  ]) {
    assert.ok(sql.includes(`'${type}'`), type);
  }
  assert.match(sql, /ALTER TABLE rides ADD COLUMN IF NOT EXISTS company_id/);
  assert.match(sql, /ALTER TABLE rides ADD COLUMN IF NOT EXISTS subscription_id/);
  assert.match(sql, /subscription_discount_cents INTEGER\s+NOT NULL DEFAULT 0/);
  assert.match(sql, /'national_id','driving_license','vehicle_license','id_front','license','vehicle'/);
  for (const code of ['student', 'employee', 'rider', 'storexia', 'referral', 'driver_recruitment']) {
    assert.ok(sql.includes(`'${code}'`), code);
  }
  assert.match(sql, /ON CONFLICT \(code\) DO NOTHING/);
  assert.equal(GROWTH_SCHEMA_SQL, sql);
  await assert.rejects(() => ensureGrowthSchema({}), /يحتاج/);
});

test('pure helpers: quote, pin, link, image, sanitize, discount, csv, topup numbers', () => {
  const quote = deliveryQuote({
    pickup: { lat: 30.0444, lng: 31.2357 }, dest: { lat: 30.06, lng: 31.25 },
    packageSize: 'medium', weightKg: 5,
  });
  assert.ok(quote.suggested_price >= 20);
  assert.equal(quote.min_price, Math.max(10, Math.ceil(quote.suggested_price * 0.5)));
  assert.equal(quote.max_price, quote.suggested_price * 2);
  const heavy = deliveryQuote({
    pickup: { lat: 30.0444, lng: 31.2357 }, dest: { lat: 30.06, lng: 31.25 },
    packageSize: 'large', weightKg: 10,
  });
  assert.ok(heavy.suggested_price > quote.suggested_price);

  assert.match(deliveryPin(SECRET, 7, 1, 'pickup'), /^[0-9]{4}$/);
  assert.equal(deliveryPin(SECRET, 7, 1, 'pickup'), deliveryPin(SECRET, 7, 1, 'pickup'));
  assert.notEqual(deliveryPin(SECRET, 7, 1, 'pickup'), deliveryPin(SECRET, 7, 1, 'delivery'));

  assert.ok(validateBannerLink('javascript:alert(1)').error);
  assert.ok(validateBannerLink('http://example.com').error);
  assert.ok(validateBannerLink('//evil.example.com').error);
  assert.equal(validateBannerLink('https://storexia.site').link, 'https://storexia.site');
  assert.equal(validateBannerLink('/?tab=referral').link, '/?tab=referral');

  assert.equal(validateImageDataUrl(JPEG_DATA_URL).mime, 'image/jpeg');
  assert.ok(validateImageDataUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=').error);
  assert.ok(validateImageDataUrl(
    `data:image/png;base64,${Buffer.from([0xff, 0xd8, 0xff]).toString('base64')}`,
  ).error); // magic bytes لا تطابق النوع المعلن

  const safe = sanitizeServiceMessage(
    'failed for user@example.com phone 01012345678 token=abc123 Bearer xyz.123 id 123456789',
  );
  assert.equal(safe.includes('user@example.com'), false);
  assert.equal(safe.includes('01012345678'), false);
  assert.equal(safe.includes('abc123'), false);
  assert.equal(safe.includes('123456789'), false);

  assert.equal(calculateSubscriptionDiscountCents(
    { discount_percent_bps: 1500, max_discount_cents_per_ride: 1500 }, 20000,
  ), 1500);
  assert.equal(calculateSubscriptionDiscountCents(
    { discount_percent_bps: 1000, max_discount_cents_per_ride: null }, 5000,
  ), 500);

  assert.equal(csvEscape('=SUM(A1:A2)'), '"\'=SUM(A1:A2)"');
  assert.equal(csvEscape('شركة "أ", ب'), '"شركة ""أ"", ب"');

  const previous = process.env.MANUAL_TOPUP_NUMBERS;
  try {
    delete process.env.MANUAL_TOPUP_NUMBERS;
    assert.deepEqual(manualTopupNumbers(), {});
    process.env.MANUAL_TOPUP_NUMBERS = '{"vodafone_cash":"01012345678","instapay":"sikka@instapay"}';
    assert.deepEqual(manualTopupNumbers(), {
      vodafone_cash: '01012345678', instapay: 'sikka@instapay',
    });
    process.env.MANUAL_TOPUP_NUMBERS = 'not-json';
    assert.deepEqual(manualTopupNumbers(), {});
  } finally {
    if (previous === undefined) delete process.env.MANUAL_TOPUP_NUMBERS;
    else process.env.MANUAL_TOPUP_NUMBERS = previous;
  }
});

test('banners: public filter, admin CRUD validation, aggregate event rate limit, growth home', async (t) => {
  const ctx = await startGrowth();
  t.after(ctx.close);
  process.env.MANUAL_TOPUP_NUMBERS = '{"vodafone_cash":"01012345678"}';
  t.after(() => { delete process.env.MANUAL_TOPUP_NUMBERS; });

  let r = await ctx.call('GET', '/api/banners?placement=landing');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.banners.map((b) => b.code), ['storexia']); // المخفي لا يظهر
  r = await ctx.call('GET', '/api/banners?placement=nope');
  assert.equal(r.status, 400);

  r = await ctx.call('POST', '/api/admin/banners', {
    user: 3,
    body: { title: 'شرير', link_url: 'javascript:alert(1)', placement: 'landing' },
  });
  assert.equal(r.status, 400);
  r = await ctx.call('POST', '/api/admin/banners', {
    user: 1, body: { title: 'مش أدمن', placement: 'landing' },
  });
  assert.equal(r.status, 403);
  r = await ctx.call('POST', '/api/admin/banners', {
    user: 3,
    body: {
      code: 'promo', title: 'عرض', body: 'خصم', link_url: '/?tab=promos',
      placement: 'home', sort_order: 5, extra_field: 'ignored',
    },
  });
  assert.equal(r.status, 201);
  const promoId = r.data.banner.id;
  r = await ctx.call('PATCH', `/api/admin/banners/${promoId}`, {
    user: 3, body: { sort_order: 1 },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.banner.title, 'عرض');

  r = await ctx.call('POST', '/api/banners/1/event', { body: { event: 'impression' } });
  assert.equal(r.data.counted, true);
  assert.equal(r.data.impressions, 1);
  r = await ctx.call('POST', '/api/banners/1/event', { body: { event: 'impression' } });
  assert.equal(r.data.counted, false); // rate limit
  assert.equal(ctx.S.banners[0].impressions, 1);
  r = await ctx.call('POST', '/api/banners/1/event', { body: { event: 'click' } });
  assert.equal(r.data.clicks, 1);
  r = await ctx.call('POST', '/api/banners/1/event', { body: { event: 'hover' } });
  assert.equal(r.status, 400);

  r = await ctx.call('DELETE', `/api/admin/banners/${promoId}`, { user: 3 });
  assert.equal(r.data.deleted, true);

  r = await ctx.call('GET', '/api/growth/home', { user: 1 });
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.data.banners));
  assert.equal(r.data.banners_by_placement.landing[0].code, 'storexia');
  assert.equal(r.data.banners_by_placement.drawer[0].code, 'referral');
  assert.equal(r.data.loyalty_points, 250);
  assert.equal(r.data.referral_code, 'SIKKA-SEND01');
  assert.deepEqual(r.data.manual_topup_numbers, { vodafone_cash: '01012345678' });
  assert.ok(r.data.manual_topup_methods.includes('instapay'));
  assert.equal(r.data.saved_places_count, 2);
  assert.equal(r.data.next_scheduled_ride.id, 101);
  assert.equal(r.data.subscription, null);
  assert.ok(r.data.empty_state_actions.some((a) => a.key === 'subscribe'));
});

test('delivery: price bounds, PIN privacy, offer accept, wallet settlement once, messages', async (t) => {
  const ctx = await startGrowth();
  t.after(ctx.close);
  const base = {
    pickup: { lat: 30.0444, lng: 31.2357 }, pickup_label: 'وسط البلد',
    dest: { lat: 30.06, lng: 31.25 }, dest_label: 'مدينة نصر',
    recipient_name: 'أحمد', recipient_phone: '01055554444',
    package_size: 'small', weight_kg: 1, description: 'مستندات',
    payment_method: 'wallet',
  };
  let r = await ctx.call('POST', '/api/deliveries', { body: { ...base, price: 1 } });
  assert.equal(r.status, 400); // أقل من 50% من المقترح
  r = await ctx.call('POST', '/api/deliveries', {
    body: { ...base, recipient_phone: '123' },
  });
  assert.equal(r.status, 400);

  // price + price_egp معًا: price يكسب والزائد يُتجاهل بأمان.
  const quote = deliveryQuote({
    pickup: base.pickup, dest: base.dest, packageSize: 'small', weightKg: 1,
  });
  r = await ctx.call('POST', '/api/deliveries', {
    body: { ...base, price: quote.suggested_price, price_egp: 9999, junk: true },
  });
  assert.equal(r.status, 201);
  const delivery = r.data.delivery;
  assert.equal(delivery.suggested_price, quote.suggested_price);
  assert.match(delivery.pickup_pin, /^[0-9]{4}$/);
  assert.match(delivery.delivery_pin, /^[0-9]{4}$/);
  assert.equal(delivery.recipient_phone, '01055554444');
  assert.equal(ctx.driverNotifications.length, 1);

  // معاينة السواق: بلا رقم مستلم وبلا PIN.
  r = await ctx.call('GET', '/api/deliveries/available', { user: 4 });
  assert.equal(r.status, 200);
  assert.equal(r.data.deliveries[0].recipient_phone, null);
  assert.equal('pickup_pin' in r.data.deliveries[0], false);
  r = await ctx.call('GET', '/api/deliveries/available', { user: 6 });
  assert.equal(r.status, 403); // مش سواق

  // عرض سعر بصيغة price_egp، وقبوله من المرسل.
  r = await ctx.call('POST', `/api/deliveries/${delivery.id}/offers`, {
    user: 4, body: { price_egp: quote.suggested_price, message: 'قريب منك' },
  });
  assert.equal(r.status, 201);
  const offerId = r.data.offer.id;
  r = await ctx.call('GET', `/api/deliveries/${delivery.id}/offers`, { user: 6 });
  assert.equal(r.status, 403);
  r = await ctx.call('GET', `/api/deliveries/${delivery.id}/offers`, { user: 1 });
  assert.equal(r.data.offers[0].driver_name, 'سواق');
  r = await ctx.call('POST', `/api/deliveries/${delivery.id}/offers/${offerId}/accept`, { user: 1 });
  assert.equal(r.status, 200);
  assert.equal(r.data.delivery.status, 'accepted');

  // بعد القبول السواق يشوف رقم المستلم، ولسه مش شايف PIN.
  r = await ctx.call('GET', '/api/deliveries/mine?as=driver', { user: 4 });
  assert.equal(r.data.deliveries[0].recipient_phone, '01055554444');
  assert.equal('delivery_pin' in r.data.deliveries[0], false);

  // رسائل بين الطرفين فقط.
  r = await ctx.call('POST', `/api/deliveries/${delivery.id}/messages`, {
    user: 4, body: { message: 'أنا في الطريق' },
  });
  assert.equal(r.status, 201);
  r = await ctx.call('GET', `/api/deliveries/${delivery.id}/messages`, { user: 6 });
  assert.equal(r.status, 403);
  r = await ctx.call('GET', `/api/deliveries/${delivery.id}/messages`, { user: 1 });
  assert.equal(r.data.messages.length, 1);

  r = await ctx.call('POST', `/api/deliveries/${delivery.id}/location`, {
    user: 4, body: { lat: 30.05, lng: 31.24 },
  });
  assert.equal(r.status, 200);

  // PIN غلط بصيغة code يزود المحاولات، والصح يكمل.
  const wrongPin = delivery.pickup_pin === '0000' ? '1111' : '0000';
  r = await ctx.call('POST', `/api/deliveries/${delivery.id}/pickup`, {
    user: 4, body: { code: wrongPin },
  });
  assert.equal(r.status, 400);
  assert.equal(ctx.S.deliveries[0].pickup_pin_attempts, 1);
  r = await ctx.call('POST', `/api/deliveries/${delivery.id}/pickup`, {
    user: 4, body: { pin: delivery.pickup_pin, code: wrongPin },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.delivery.status, 'picked_up');
  // الإلغاء بعد الاستلام ممنوع.
  r = await ctx.call('POST', `/api/deliveries/${delivery.id}/cancel`, { user: 1 });
  assert.equal(r.status, 409);

  const senderBefore = ctx.balance(1);
  const driverBefore = ctx.balance(4);
  r = await ctx.call('POST', `/api/deliveries/${delivery.id}/deliver`, {
    user: 4, body: { code: delivery.delivery_pin, proof_note: 'اتسلم باليد' },
  });
  assert.equal(r.status, 200);
  const gross = quote.suggested_price * 100;
  const commission = Math.round(gross * 0.15);
  assert.equal(r.data.delivery.payment_status, 'paid');
  assert.equal(r.data.delivery.commission_cents, commission);
  assert.equal(ctx.balance(1), senderBefore - gross);
  assert.equal(ctx.balance(4), driverBefore + gross - commission);
  assert.deepEqual(
    ctx.S.walletTx.map((x) => [x.type, x.amount_cents]),
    [['delivery_debit', -gross], ['delivery_credit', gross - commission]],
  );
  // إعادة التسليم لا تخصم ثانية.
  r = await ctx.call('POST', `/api/deliveries/${delivery.id}/deliver`, {
    user: 4, body: { pin: delivery.delivery_pin },
  });
  assert.equal(r.data.already_delivered, true);
  assert.equal(ctx.balance(1), senderBefore - gross);
  assert.equal(ctx.S.walletTx.length, 2);

  // توصيل كاش: قبول مباشر ثم إلغاء السواق قبل الاستلام.
  r = await ctx.call('POST', '/api/deliveries', {
    body: { ...base, payment_method: 'cash' },
  });
  const cashDelivery = r.data.delivery;
  r = await ctx.call('POST', `/api/deliveries/${cashDelivery.id}/accept`, { user: 5 });
  assert.equal(r.status, 200);
  r = await ctx.call('POST', `/api/deliveries/${cashDelivery.id}/cancel`, { user: 5 });
  assert.equal(r.data.delivery.status, 'cancelled');
  assert.equal(ctx.S.walletTx.length, 2); // الكاش بلا حركة محفظة
});

test('subscriptions: buy once, benefit, consume once, cancel keeps benefits, renew expired', async (t) => {
  const ctx = await startGrowth();
  t.after(ctx.close);

  let r = await ctx.call('GET', '/api/subscriptions/plans');
  assert.deepEqual(r.data.plans.map((p) => p.code), ['student', 'rider', 'employee']);

  const before = ctx.balance(1);
  r = await ctx.call('POST', '/api/subscriptions/1/buy', { user: 1, body: { price: 1 } });
  assert.equal(r.status, 201);
  assert.equal(r.data.charged_cents, 4900);
  assert.equal(ctx.balance(1), before - 4900);
  assert.equal(ctx.S.walletTx[0].type, 'subscription_debit');
  const subId = r.data.subscription.id;

  r = await ctx.call('POST', '/api/subscriptions/1/buy', { user: 1 });
  assert.equal(r.status, 409); // نشط ولسه بدري على التجديد
  r = await ctx.call('POST', '/api/subscriptions/2/buy', { user: 1 });
  assert.equal(r.status, 409); // خطة مختلفة أثناء السريان
  assert.equal(ctx.balance(1), before - 4900);

  let benefit = await ctx.helpers.subscriptionBenefit({ userId: 1, fareCents: 20000 });
  assert.equal(benefit.subscription_id, subId);
  assert.equal(benefit.discount_cents, 1500); // 15% بسقف 15 جنيه
  assert.equal(benefit.priority, false);
  assert.equal(benefit.rides_remaining, 30); // الحساب لا يستهلك

  let consumed = await ctx.helpers.consumeSubscriptionRide({
    subscriptionId: subId, rideId: 104, discountCents: 1500,
  });
  assert.equal(consumed.ok, true);
  assert.equal(consumed.rides_used, 1);
  assert.equal(ctx.S.rides.find((ride) => ride.id === 104).subscription_id, subId);
  consumed = await ctx.helpers.consumeSubscriptionRide({
    subscriptionId: subId, rideId: 104,
  });
  assert.equal(consumed.already_consumed, true);
  assert.equal(ctx.S.subscriptions[0].rides_used, 1);

  // إلغاء التجديد: المزايا تفضل حتى نهاية المدة، وإعادة الشراء تفعيل بلا خصم.
  r = await ctx.call('POST', '/api/subscriptions/me/cancel', { user: 1 });
  assert.equal(r.data.subscription.status, 'cancelled');
  assert.equal(r.data.subscription.benefits_active, true);
  benefit = await ctx.helpers.subscriptionBenefit({ userId: 1, fareCents: 10000 });
  assert.equal(benefit.discount_cents, 1500);
  r = await ctx.call('POST', '/api/subscriptions/1/buy', { user: 1 });
  assert.equal(r.data.reactivated, true);
  assert.equal(r.data.charged_cents, 0);
  assert.equal(ctx.balance(1), before - 4900);

  r = await ctx.call('GET', '/api/subscriptions/me', { user: 1 });
  assert.equal(r.data.subscription.plan.code, 'student');
  assert.equal(r.data.subscription.rides_remaining, 29);

  // انتهاء ثم تجديد يدوي: تمديد وتصفير الاستهلاك وخصم جديد.
  ctx.S.subscriptions[0].ends_at = new Date(Date.now() - 1000).toISOString();
  benefit = await ctx.helpers.subscriptionBenefit({ userId: 1, fareCents: 10000 });
  assert.equal(benefit.subscription_id, null);
  r = await ctx.call('POST', '/api/subscriptions/1/buy', { user: 1 });
  assert.equal(r.status, 201);
  assert.equal(r.data.subscription.rides_used, 0);
  assert.equal(ctx.balance(1), before - 9800);
  assert.equal(ctx.S.subscriptions.length, 1); // نفس الصف اتمدد

  // رصيد غير كافٍ وخطة أدمن CRUD.
  ctx.S.users.find((u) => u.id === 6).wallet_balance_cents = 100;
  r = await ctx.call('POST', '/api/subscriptions/3/buy', { user: 6 });
  assert.equal(r.status, 402);
  r = await ctx.call('POST', '/api/admin/subscription-plans', {
    user: 3,
    body: {
      code: 'weekly', name: 'أسبوعي', audience: 'rider', price: 25,
      duration_days: 7, discount_percent: 5, included_rides: 10,
    },
  });
  assert.equal(r.status, 201);
  assert.equal(r.data.plan.price_cents, 2500);
  assert.equal(r.data.plan.discount_percent_bps, 500);
  const weeklyId = r.data.plan.id;
  r = await ctx.call('PATCH', `/api/admin/subscription-plans/${weeklyId}`, {
    user: 3, body: { is_active: false },
  });
  assert.equal(r.data.plan.is_active, false);
  r = await ctx.call('DELETE', `/api/admin/subscription-plans/${weeklyId}`, { user: 3 });
  assert.equal(r.data.deleted, true);
  r = await ctx.call('DELETE', '/api/admin/subscription-plans/1', { user: 3 });
  assert.equal(r.data.deactivated, true); // عليها اشتراكات
});

test('companies: invite/respond, topup approve once, settle/refund once, report and CSV', async (t) => {
  const ctx = await startGrowth();
  t.after(ctx.close);

  let r = await ctx.call('POST', '/api/companies', {
    user: 1, body: { name: '=شركة "أ", ب', monthly_limit: 1000 },
  });
  assert.equal(r.status, 201);
  const companyId = r.data.company.id;
  assert.equal(r.data.company.my_role, 'manager');

  r = await ctx.call('POST', `/api/companies/${companyId}/members`, {
    user: 1, body: { phone: '01055555555' },
  });
  assert.equal(r.status, 404); // غير مسجل
  r = await ctx.call('POST', `/api/companies/${companyId}/members`, {
    user: 1, body: { phone: '+201112345678', role: 'employee', monthly_limit: 500 },
  });
  assert.equal(r.status, 201);
  const memberId = r.data.member.id;
  assert.equal(r.data.member.status, 'invited');

  // قبل القبول لا دفع شركة.
  let validation = await ctx.helpers.validateCompanyPayer({
    companyId, userId: 2, netCents: 1000,
  });
  assert.equal(validation.ok, false);
  r = await ctx.call('POST', `/api/companies/${companyId}/respond`, {
    user: 2, body: { accept: true },
  });
  assert.equal(r.data.member.status, 'accepted');

  // رصيد الشركة صفر: التسوية ترفض قبل الشحن.
  let settled = await ctx.helpers.settleCompanyRide({
    companyId, userId: 2, rideId: 103, netCents: 5000,
  });
  assert.equal(settled.ok, false);
  assert.equal(settled.code, 'company_balance_low');

  // شحن شركة بتحويل يدوي واعتماده مرة واحدة.
  r = await ctx.call('POST', `/api/companies/${companyId}/topup-request`, {
    user: 1,
    body: { amount: 200, method: 'instapay', transaction_ref: 'COMP-TOPUP-1' },
  });
  assert.equal(r.status, 201);
  const transferId = r.data.transfer.id;
  assert.equal(r.data.transfer.kind, 'company_topup');
  r = await ctx.call('PATCH', `/api/admin/manual-transfers/${transferId}`, {
    user: 3, body: { status: 'approved' },
  });
  assert.equal(r.data.credited_cents, 20000);
  assert.equal(ctx.S.companies[0].wallet_balance_cents, 20000);
  r = await ctx.call('PATCH', `/api/admin/manual-transfers/${transferId}`, {
    user: 3, body: { status: 'approved' },
  });
  assert.equal(r.data.already_processed, true);
  assert.equal(ctx.S.companies[0].wallet_balance_cents, 20000); // لا إضافة مكررة

  validation = await ctx.helpers.validateCompanyPayer({
    companyId, userId: 2, netCents: 5000,
  });
  assert.equal(validation.ok, true);
  settled = await ctx.helpers.settleCompanyRide({
    companyId, userId: 2, rideId: 103, netCents: 5000,
  });
  assert.equal(settled.ok, true);
  assert.equal(settled.company_balance_cents, 15000);
  assert.equal(ctx.S.rides.find((ride) => ride.id === 103).company_id, companyId);
  settled = await ctx.helpers.settleCompanyRide({
    companyId, userId: 2, rideId: 103, netCents: 5000,
  });
  assert.equal(settled.already_settled, true);
  assert.equal(ctx.S.companies[0].wallet_balance_cents, 15000);

  // تقرير وفاتورة للمدير فقط، وCSV آمن من حقن الصيغ والاقتباس.
  r = await ctx.call('GET', `/api/companies/${companyId}/report`, { user: 2 });
  assert.equal(r.status, 403);
  r = await ctx.call('GET', `/api/companies/${companyId}/report`, { user: 1 });
  assert.equal(r.status, 200);
  assert.equal(r.data.rides_count, 1);
  assert.equal(r.data.total_cents, 5000);
  assert.equal(r.data.employees[0].full_name, 'موظف');
  assert.equal(r.data.topups_cents, 20000);
  r = await ctx.call('GET', `/api/companies/${companyId}/invoice.csv`, { user: 1 });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/csv/);
  assert.ok(r.data.includes('"\'=شركة ""أ"", ب"'));
  assert.ok(r.data.includes('ride_debit'));
  assert.ok(r.data.includes('-50.00'));

  // حد الموظف الشهري يمنع ما فوقه.
  r = await ctx.call('PATCH', `/api/companies/${companyId}/members/${memberId}`, {
    user: 1, body: { monthly_limit: 60 },
  });
  assert.equal(r.data.member.monthly_limit_cents, 6000);
  validation = await ctx.helpers.validateCompanyPayer({
    companyId, userId: 2, netCents: 2000,
  });
  assert.equal(validation.ok, false);
  assert.equal(validation.code, 'member_monthly_limit'); // صرف 50 من حد 60

  // رد مرة واحدة.
  let refunded = await ctx.helpers.refundCompanyRide({
    companyId, userId: 2, rideId: 103,
  });
  assert.equal(refunded.ok, true);
  assert.equal(refunded.company_balance_cents, 20000);
  refunded = await ctx.helpers.refundCompanyRide({ companyId, rideId: 103 });
  assert.equal(refunded.already_refunded, true);
  assert.equal(ctx.S.companies[0].wallet_balance_cents, 20000);
  settled = await ctx.helpers.settleCompanyRide({
    companyId, userId: 2, rideId: 103, netCents: 5000,
  });
  assert.equal(settled.ok, false);
  assert.equal(settled.code, 'already_refunded');

  r = await ctx.call('GET', '/api/companies/mine', { user: 2 });
  assert.equal(r.data.companies[0].my_status, 'accepted');
});

test('manual transfers: topup approve once, duplicate ref, withdrawal proof no second debit', async (t) => {
  const ctx = await startGrowth();
  t.after(ctx.close);
  const before = ctx.balance(1);

  let r = await ctx.call('POST', '/api/wallet/manual-topup', {
    user: 1,
    body: {
      amount: 50, method: 'vodafone_cash', transaction_ref: 'VF-1001',
      proof_data_url: JPEG_DATA_URL,
    },
  });
  assert.equal(r.status, 201);
  assert.equal(r.data.transfer.has_proof, true);
  assert.equal('proof_data_url' in r.data.transfer, false);
  const transferId = r.data.transfer.id;

  r = await ctx.call('POST', '/api/wallet/manual-topup', {
    user: 1,
    body: { amount: 50, method: 'orange_cash', transaction_ref: 'VF-1001' },
  });
  assert.equal(r.status, 409); // رقم عملية مكرر

  r = await ctx.call('GET', '/api/admin/manual-transfers?status=pending', { user: 3 });
  assert.equal(r.data.transfers.length, 1);
  assert.equal(JSON.stringify(r.data).includes('base64'), false);
  r = await ctx.call('GET', `/api/admin/manual-transfers/${transferId}/proof`, { user: 3 });
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.data.proof_data_url, JPEG_DATA_URL);

  r = await ctx.call('PATCH', `/api/admin/manual-transfers/${transferId}`, {
    user: 3, body: { status: 'approved', admin_note: 'وصل' },
  });
  assert.equal(r.data.credited_cents, 5000);
  assert.equal(ctx.balance(1), before + 5000);
  assert.equal(ctx.S.walletTx[0].type, 'manual_topup');
  r = await ctx.call('PATCH', `/api/admin/manual-transfers/${transferId}`, {
    user: 3, body: { status: 'approved' },
  });
  assert.equal(r.data.already_processed, true);
  assert.equal(ctx.balance(1), before + 5000);
  r = await ctx.call('PATCH', `/api/admin/manual-transfers/${transferId}`, {
    user: 3, body: { status: 'rejected' },
  });
  assert.equal(r.status, 409);

  // وسيلة بصيغة واجهة أخرى تُطبّع، والرفض لا يضيف شيئًا.
  r = await ctx.call('POST', '/api/wallet/manual-topup', {
    user: 1, body: { amount_cents: 3000, method: 'Etisalat Cash', transaction_ref: 'ET-2002' },
  });
  assert.equal(r.data.transfer.method, 'etisalat_cash');
  const rejectedId = r.data.transfer.id;
  r = await ctx.call('PATCH', `/api/admin/manual-transfers/${rejectedId}`, {
    user: 3, body: { status: 'rejected', admin_note: 'مش واضح' },
  });
  assert.equal(r.data.credited_cents, 0);
  assert.equal(ctx.balance(1), before + 5000);

  // إثبات سحب: اعتماد بلا خصم أو إضافة ثانية.
  r = await ctx.call('POST', '/api/wallet/manual-topup', {
    user: 1,
    body: {
      kind: 'withdrawal_proof', amount: 20, method: 'bank_transfer',
      transaction_ref: 'BANK-3003',
    },
  });
  assert.equal(r.status, 201);
  const proofId = r.data.transfer.id;
  r = await ctx.call('PATCH', `/api/admin/manual-transfers/${proofId}`, {
    user: 3, body: { status: 'approved' },
  });
  assert.equal(r.data.credited_cents, 0);
  assert.equal(ctx.balance(1), before + 5000);
  assert.equal(ctx.S.walletTx.length, 1);

  r = await ctx.call('GET', '/api/wallet/manual-transfers', { user: 1 });
  assert.equal(r.data.transfers.length, 3);
  assert.equal(JSON.stringify(r.data).includes('base64'), false);
});

test('driver documents: frontend types + aliases normalized, metadata only, review and purge', async (t) => {
  const ctx = await startGrowth();
  t.after(ctx.close);

  let r = await ctx.call('POST', '/api/driver/documents', {
    user: 1, body: { type: 'national_id', data_url: JPEG_DATA_URL },
  });
  assert.equal(r.status, 403); // مش سواق
  r = await ctx.call('POST', '/api/driver/documents', {
    user: 4, body: { type: 'passport', data_url: JPEG_DATA_URL },
  });
  assert.equal(r.status, 400);
  r = await ctx.call('POST', '/api/driver/documents', {
    user: 4, body: { type: 'national_id', data_url: 'data:image/svg+xml;base64,PHN2Zz4=' },
  });
  assert.equal(r.status, 400);

  // صورة أكبر من 380KB مرفوضة 413.
  const big = Buffer.alloc(390 * 1024, 0x11);
  big[0] = 0xff; big[1] = 0xd8; big[2] = 0xff;
  r = await ctx.call('POST', '/api/driver/documents', {
    user: 4,
    body: { type: 'national_id', data_url: `data:image/jpeg;base64,${big.toString('base64')}` },
  });
  assert.equal(r.status, 413);

  r = await ctx.call('POST', '/api/driver/documents', {
    user: 4, body: { type: 'national_id', data_url: JPEG_DATA_URL },
  });
  assert.equal(r.status, 201);
  assert.equal(r.data.document.type, 'national_id');
  assert.equal(r.data.document.status, 'pending');
  assert.equal('data_url' in r.data.document, false);
  const documentId = r.data.document.id;
  const deleteAfterDays = (new Date(r.data.document.delete_after) - Date.now()) / 86400000;
  assert.ok(deleteAfterDays > 89 && deleteAfterDays <= 90);

  // مرادف قديم يستبدل نفس المستند ويُطبّع للاسم المعياري.
  r = await ctx.call('POST', '/api/driver/documents', {
    user: 4, body: { type: 'id_front', data_url: JPEG_DATA_URL },
  });
  assert.equal(r.status, 201);
  assert.equal(r.data.document.type, 'national_id');
  assert.equal(ctx.S.documents.length, 1);
  r = await ctx.call('POST', '/api/driver/documents', {
    user: 4, body: { type: 'license', data_url: JPEG_DATA_URL },
  });
  assert.equal(r.data.document.type, 'driving_license');
  r = await ctx.call('POST', '/api/driver/documents', {
    user: 4, body: { type: 'vehicle_license', data_url: JPEG_DATA_URL },
  });
  assert.equal(r.data.document.type, 'vehicle_license');

  r = await ctx.call('GET', '/api/driver/documents/me', { user: 4 });
  assert.equal(r.data.documents.length, 3);
  assert.equal(JSON.stringify(r.data).includes('base64'), false);

  r = await ctx.call('GET', '/api/admin/driver-documents?status=pending', { user: 3 });
  assert.equal(r.data.documents.length, 3);
  assert.equal(r.data.documents[0].user_name, 'سواق');
  assert.equal(JSON.stringify(r.data).includes('base64'), false);
  r = await ctx.call('GET', `/api/admin/driver-documents/${documentId}/content`, { user: 3 });
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.data.data_url, JPEG_DATA_URL);
  r = await ctx.call('GET', `/api/admin/driver-documents/${documentId}/content`, { user: 4 });
  assert.equal(r.status, 403);

  r = await ctx.call('PATCH', `/api/admin/driver-documents/${documentId}`, {
    user: 3, body: { status: 'verified' },
  });
  assert.equal(r.data.document.status, 'verified');
  const verifiedDays = (new Date(r.data.document.delete_after) - Date.now()) / 86400000;
  assert.ok(verifiedDays > 29 && verifiedDays <= 30);

  // حذف بالمرادف، وتطهير المنتهي.
  r = await ctx.call('DELETE', '/api/driver/documents/vehicle', { user: 4 });
  assert.equal(r.data.deleted, true);
  assert.equal(r.data.type, 'vehicle_license');
  ctx.S.documents.find((d) => d.type === 'driving_license').delete_after =
    new Date(Date.now() - 1000).toISOString();
  r = await ctx.call('POST', '/api/admin/driver-documents/purge-expired', { user: 3 });
  assert.equal(r.data.deleted_count, 1);
  assert.equal(ctx.S.documents.length, 1);
});

test('admin system status, maintenance, service events sanitized', async (t) => {
  const ctx = await startGrowth();
  t.after(ctx.close);

  const recorded = await recordServiceEvent(ctx.deps, {
    service: 'otp_whatsapp', status: 'failure', code: 'provider_timeout',
    message: 'timeout for 01012345678 user@example.com token=secret123',
  });
  assert.equal(recorded.ok, true);
  assert.equal(recorded.event.message_safe.includes('01012345678'), false);
  assert.equal(recorded.event.message_safe.includes('secret123'), false);
  await ctx.helpers.recordServiceEvent({
    service: 'email', status: 'success', message: 'sent',
  });
  assert.equal(ctx.S.serviceEvents[1].status, 'ok');

  // طلب شحن ومستند معلقان يظهران في الطوابير.
  await ctx.call('POST', '/api/wallet/manual-topup', {
    user: 1, body: { amount: 10, method: 'instapay', transaction_ref: 'IP-9009' },
  });
  await ctx.call('POST', '/api/driver/documents', {
    user: 4, body: { type: 'national_id', data_url: JPEG_DATA_URL },
  });

  let r = await ctx.call('GET', '/api/admin/system-status', { user: 1 });
  assert.equal(r.status, 403);
  r = await ctx.call('GET', '/api/admin/system-status', { user: 3 });
  assert.equal(r.status, 200);
  assert.equal(r.data.counts.users, 6);
  assert.equal(r.data.counts.drivers, 2);
  assert.equal(r.data.pending_queues.manual_transfers, 1);
  assert.equal(r.data.pending_queues.driver_documents, 1);
  assert.equal(r.data.pending_queues.support_messages, 1);
  assert.equal(r.data.services.otp_whatsapp.status, 'failure');
  assert.equal(r.data.services.email.status, 'ok');
  assert.equal(r.data.maintenance.enabled, false);
  assert.equal(r.data.backup_last, null);

  r = await ctx.call('PATCH', '/api/admin/maintenance', {
    user: 3, body: { enabled: true, message: 'صيانة مجدولة الليلة' },
  });
  assert.equal(r.data.maintenance.enabled, true);
  r = await ctx.call('GET', '/api/system/maintenance');
  assert.equal(r.data.maintenance.message, 'صيانة مجدولة الليلة');
  r = await ctx.call('PATCH', '/api/admin/maintenance', {
    user: 3, body: { enabled: false },
  });
  assert.equal(r.data.maintenance.enabled, false);
  assert.equal(r.data.maintenance.message, null);
});

test('manual topup reference: frontend field name, plain digits and Arabic digits pass', async (t) => {
  const ctx = await startGrowth();
  t.after(ctx.close);
  // نفس ما تبعته الواجهة فعليًا: transaction_reference + reference + proof_image
  let r = await ctx.call('POST', '/api/wallet/manual-topup', {
    user: 1,
    body: {
      amount: 100, method: 'vodafone_cash',
      reference: '0123456789', transaction_reference: '0123456789',
      proof_image: JPEG_DATA_URL,
    },
  });
  assert.equal(r.status, 201);
  assert.equal(r.data.transfer.transaction_ref, '0123456789');
  assert.equal(r.data.transfer.has_proof, true);
  // أرقام عربية ومسافات تتحول وتعدي
  r = await ctx.call('POST', '/api/wallet/manual-topup', {
    user: 1,
    body: { amount: 50, method: 'instapay', transaction_reference: '٠١٢٣ ٤٥٦٧' },
  });
  assert.equal(r.status, 201);
  assert.equal(r.data.transfer.transaction_ref, '01234567');
});
