/**
 * ============================================================================
 *  Vercel Scheduled Function — Daily 07:00 WIB ORCA + MCR Google Sheets Sync
 *  Private function triggered exclusively by Vercel Schedules (`vercel.json`).
 * ============================================================================
 */

import { handleSchedule } from '@vercel/schedules';
import { metric } from '@vercel/functions';
import { runDailySheetsSync } from './_lib/daily-sheets-sync-core.mjs';

const completedExecutionIds = new Set();

export const POST = handleSchedule(async (metadata) => {
    const startedAt = performance.now();
    const executionId = metadata?.executionId || `run-${Date.now()}`;

    if (completedExecutionIds.has(executionId)) {
        metric('sheets_sync.daily.runs', 1, { outcome: 'skipped_duplicate' });
        console.info(`[daily-sheets-sync] duplicate delivery skipped executionId=${executionId}`);
        return;
    }

    const webhookUrl = process.env.SHEETS_WEBHOOK_URL || '';
    const lookbackDays = Number(process.env.SHEETS_SYNC_LOOKBACK_DAYS || 3);

    try {
        const result = await runDailySheetsSync({
            webhookUrl,
            now: metadata?.scheduledAt || new Date(),
            lookbackDays,
            allowFlexibleTime: true,
            executionId,
        });

        completedExecutionIds.add(executionId);
        if (completedExecutionIds.size > 100) {
            const oldest = completedExecutionIds.values().next().value;
            completedExecutionIds.delete(oldest);
        }

        const durationMs = Math.round(performance.now() - startedAt);
        metric('sheets_sync.daily.runs', 1, { outcome: 'success' });
        metric('sheets_sync.daily.duration_ms', durationMs, { outcome: 'success' });
        metric('sheets_sync.daily.rows_synced', result.sheetsResult.sentRows, { outcome: 'success' });
    } catch (error) {
        const durationMs = Math.round(performance.now() - startedAt);
        metric('sheets_sync.daily.runs', 1, { outcome: 'error' });
        metric('sheets_sync.daily.duration_ms', durationMs, { outcome: 'error' });
        console.error(`[daily-sheets-sync] failed executionId=${executionId}:`, error?.message || error);
        throw error;
    }
});
