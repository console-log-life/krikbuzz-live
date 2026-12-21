import { Commentary } from '../models/commentary.js';
import { logger } from '../util/logger.js';

/**
 * Small, idempotent fix-ups for a database created by an earlier version.
 *
 * Commentary used to be unique on (matchId, ballSeq). Now that a ball can have a
 * line in more than one language the index is unique on (matchId, ballSeq, lang),
 * and the old one has to go or the second language cannot be written. Existing
 * rows predate the column, so they are marked as the English they are.
 */
export async function runMigrations(): Promise<void> {
  await dropStaleCommentaryIndex();
  await backfillCommentaryLanguage();
}

async function dropStaleCommentaryIndex(): Promise<void> {
  try {
    const indexes = await Commentary.collection.indexes();
    const stale = indexes.find((index) => index.name === 'matchId_1_ballSeq_1');
    if (!stale) return;
    await Commentary.collection.dropIndex('matchId_1_ballSeq_1');
    logger.info('dropped the single-language commentary index');
  } catch (err) {
    // A fresh database has no such index, and that is the normal case.
    logger.debug('commentary index check skipped', { error: (err as Error).message });
  }
}

async function backfillCommentaryLanguage(): Promise<void> {
  try {
    const result = await Commentary.updateMany(
      { lang: { $exists: false } },
      { $set: { lang: 'en' } },
    );
    if ((result.modifiedCount ?? 0) > 0) {
      logger.info('marked existing commentary as English', { rows: result.modifiedCount });
    }
  } catch (err) {
    logger.warn('commentary language backfill skipped', { error: (err as Error).message });
  }
}
