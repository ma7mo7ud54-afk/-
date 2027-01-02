'use strict';

// إعلان تحديث المنصة عند نشر إصدار جديد:
// - رقم الإصدار وملخصه يُقرآن من public/sw.js نفسه، فلا يوجد رقم ثانٍ
//   يحتاج تحديثًا يدويًا عند كل نشر.
// - جدول platform_update_announcements يمنع تكرار الإعلان عند إعادة تشغيل
//   السيرفر أو تعدد النسخ، ويسمح باستكمال إعلان توقف في المنتصف.
// - المستلمون هم أصحاب اشتراكات Web Push النشطة فقط. الإشعار يُحفظ داخل
//   المنصة ويُرسل Push حتى لو التطبيق مغلق، مع انتظار اكتمال محاولة الإرسال
//   قبل اعتبار الإعلان مكتملًا.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PLATFORM_UPDATE_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS platform_update_announcements (
    version TEXT PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'sending'
      CHECK (status IN ('sending', 'completed', 'failed')),
    claim_token TEXT,
    claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ,
    recipient_count INTEGER NOT NULL DEFAULT 0,
    notified_count INTEGER NOT NULL DEFAULT 0,
    skipped_count INTEGER NOT NULL DEFAULT 0,
    failed_count INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
`;

async function ensurePlatformUpdateSchema({ query }) {
  await query(PLATFORM_UPDATE_SCHEMA_SQL);
}

function parsePlatformUpdate(source) {
  const text = String(source || '');
  const versionMatch = text.match(/var\s+CACHE_VERSION\s*=\s*['"](v\d+)['"]/);
  if (!versionMatch) return null;

  const notesMatch = text.match(/var\s+UPDATE_NOTES\s*=\s*\[([\s\S]*?)\];/);
  const notes = [];
  if (notesMatch) {
    const notePattern = /'((?:\\'|[^'])*)'/g;
    let match;
    while ((match = notePattern.exec(notesMatch[1])) && notes.length < 4) {
      const note = match[1]
        .replace(/\\'/g, "'")
        .replace(/\\\\/g, '\\')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 220);
      if (note) notes.push(note);
    }
  }

  return {
    version: versionMatch[1],
    notes: notes.length ? notes : ['تحسينات وإصلاحات جديدة في منصة سكة.'],
  };
}

function readCurrentPlatformUpdate() {
  const swPath = path.join(__dirname, '..', 'public', 'sw.js');
  return parsePlatformUpdate(fs.readFileSync(swPath, 'utf8'));
}

function createPlatformUpdateAnnouncer({
  query,
  one,
  many,
  notifier,
  pushService,
  logger = console,
  now = () => Date.now(),
  readUpdate = readCurrentPlatformUpdate,
  concurrency = 10,
  staleClaimMs = 2 * 60 * 1000,
} = {}) {
  const batchSize = Math.max(1, Math.min(50, Number(concurrency) || 10));

  async function claim(version) {
    const token = crypto.randomUUID();
    const claimedAt = new Date(now()).toISOString();
    const staleBefore = new Date(now() - staleClaimMs).toISOString();
    const row = await one(
      `INSERT INTO platform_update_announcements
         (version, status, claim_token, claimed_at, created_at, updated_at)
       VALUES ($1, 'sending', $2, $3, $3, $3)
       ON CONFLICT (version) DO UPDATE SET
         status = 'sending',
         claim_token = EXCLUDED.claim_token,
         claimed_at = EXCLUDED.claimed_at,
         completed_at = NULL,
         updated_at = EXCLUDED.updated_at
       WHERE platform_update_announcements.status = 'failed'
          OR (platform_update_announcements.status = 'sending'
              AND platform_update_announcements.claimed_at < $4)
       RETURNING *`,
      [version, token, claimedAt, staleBefore],
    );
    return row ? { row, token } : null;
  }

  async function announceCurrentPlatformUpdate() {
    const update = readUpdate();
    if (!update?.version) {
      return { announced: false, skipped: true, reason: 'version_not_found' };
    }
    if (!pushService || pushService.enabled !== true) {
      // لا نحجز الإصدار قبل تفعيل VAPID؛ عند تفعيله وإعادة التشغيل يصل
      // الإعلان للمشتركين بدل أن يضيع نهائيًا.
      return {
        announced: false,
        skipped: true,
        reason: 'push_disabled',
        version: update.version,
      };
    }
    if (!notifier || typeof notifier.notifyUser !== 'function') {
      return {
        announced: false,
        skipped: true,
        reason: 'notifier_unavailable',
        version: update.version,
      };
    }

    await ensurePlatformUpdateSchema({ query });
    const claimed = await claim(update.version);
    if (!claimed) {
      return {
        announced: false,
        skipped: true,
        reason: 'already_announced_or_sending',
        version: update.version,
        retryAfterMs: staleClaimMs,
      };
    }

    const summary = update.notes.slice(0, 2).join(' ');
    const message = `فيه تحديث جديد لسكة (${update.version}): ${summary}`.slice(0, 500);
    const pushBody = `فيه تحديث جديد لسكة (${update.version}). افتح المنصة عشان تشوف الجديد وتحدّث.`;
    let recipients = [];
    let notified = 0;
    let skipped = 0;
    let failed = 0;

    try {
      recipients = await many(
        `SELECT DISTINCT ps.user_id AS id
           FROM push_subscriptions ps
           JOIN users u ON u.id = ps.user_id
          WHERE COALESCE(u.is_active, TRUE) = TRUE
          ORDER BY ps.user_id`,
      );

      for (let start = 0; start < recipients.length; start += batchSize) {
        const batch = recipients.slice(start, start + batchSize);
        const results = await Promise.all(batch.map(async (recipient) => {
          const userId = Number(recipient.id);
          const dedupeKey = `platform-update:${update.version}:user:${userId}`;
          try {
            const row = await notifier.notifyUser(userId, {
              type: 'platform_update',
              message,
              dedupeKey,
              extra: { version: update.version },
              push: {
                title: 'فيه تحديث جديد لسكة',
                body: pushBody,
                url: `/?update=${encodeURIComponent(update.version)}`,
                tag: `sikka-platform-update-${update.version}`,
                ttlSeconds: 7 * 24 * 60 * 60,
                urgency: 'normal',
              },
              awaitPush: true,
            });
            if (row) return 'notified';
            const existing = await one(
              'SELECT id FROM notifications WHERE dedupe_key = $1',
              [dedupeKey],
            );
            return existing ? 'skipped' : 'failed';
          } catch {
            return 'failed';
          }
        }));
        for (const result of results) {
          if (result === 'notified') notified += 1;
          else if (result === 'skipped') skipped += 1;
          else failed += 1;
        }
      }
    } catch (err) {
      failed = Math.max(failed, 1);
      if (logger && typeof logger.error === 'function') {
        logger.error('Platform update announcement failed:', err.message);
      }
    }

    const completed = failed === 0;
    const stamp = new Date(now()).toISOString();
    await query(
      `UPDATE platform_update_announcements
          SET status = $3,
              completed_at = CASE WHEN $3 = 'completed' THEN $4::timestamptz ELSE NULL END,
              recipient_count = $5,
              notified_count = $6,
              skipped_count = $7,
              failed_count = $8,
              updated_at = $4
        WHERE version = $1 AND claim_token = $2`,
      [
        update.version,
        claimed.token,
        completed ? 'completed' : 'failed',
        stamp,
        recipients.length,
        notified,
        skipped,
        failed,
      ],
    );

    return {
      announced: completed,
      skipped: false,
      version: update.version,
      recipients: recipients.length,
      notified,
      skippedRecipients: skipped,
      failed,
      retryAfterMs: completed ? null : 60 * 1000,
    };
  }

  return { announceCurrentPlatformUpdate };
}

module.exports = {
  PLATFORM_UPDATE_SCHEMA_SQL,
  ensurePlatformUpdateSchema,
  parsePlatformUpdate,
  readCurrentPlatformUpdate,
  createPlatformUpdateAnnouncer,
};
