// src/jobs/scheduler.js
import { logger } from '../shared/logger.js';
import { StaffAlatService } from '../modules/staff-alat/staffAlat.service.js';
import { InventarisService } from '../modules/inventaris/inventaris.service.js';
import { IzinService } from '../modules/izin/izin.service.js';
import { NotificationService } from '../modules/notifications/notifications.service.js';
import { TasksService } from '../modules/tasks/tasks.service.js';
import { AiHistoryService } from '../modules/ai-agent/aiHistory.service.js';
import { AiAttachmentService } from '../modules/ai-agent/aiAttachment.service.js';

/**
 * Satu kali pemindaian deadline. Idempoten: memanggilnya dua kali pada hari
 * yang sama tidak menghasilkan duplikat notifikasi, jadi aman untuk cron yang
 * kadang terkirim ulang.
 *
 * Dipakai oleh initScheduler() (proses panjang, mis. dev/VPS) dan oleh endpoint
 * /api/v1/jobs/deadline-scan (Vercel, tempat in-process cron tidak hidup).
 */
export async function runDeadlineScan() {
    const hasil = { sewa: false, peminjaman: false, izinExpired: false, notifPruned: false, revisionImagesPurged: false, aiHistoryPruned: false, aiAttachmentsPruned: false };

    try {
        const service = new StaffAlatService();
        await service.markOverdueTransactions();
        await service.scanDeadlinesAndNotify();
        hasil.sewa = true;
    } catch (err) {
        logger.error({ err }, 'Staff-alat deadline scan failed');
    }

    try {
        await new InventarisService().markOverduePeminjaman();
        hasil.peminjaman = true;
    } catch (err) {
        logger.error({ err }, 'Peminjaman overdue scan failed');
    }

    try {
        await new IzinService().expireStalePending();
        hasil.izinExpired = true;
    } catch (err) {
        logger.error({ err }, 'Stale izin malam expiration failed');
    }

    try {
        await new NotificationService().pruneOld(30);
        hasil.notifPruned = true;
    } catch (err) {
        logger.error({ err }, 'Old notifications prune failed');
    }

    try {
        await new TasksService().purgeExpiredRevisionImages(14);
        hasil.revisionImagesPurged = true;
    } catch (err) {
        logger.error({ err }, 'Expired revision images purge failed');
    }

    try {
        await new AiHistoryService().pruneExpired();
        hasil.aiHistoryPruned = true;
    } catch (err) {
        logger.error({ err }, 'Expired AI conversations prune failed');
    }

    try {
        await new AiAttachmentService().pruneExpired();
        hasil.aiAttachmentsPruned = true;
    } catch (err) {
        logger.error({ err }, 'Expired AI attachments prune failed');
    }

    return hasil;
}

/**
 * Initialize all background job schedules.
 * Call this from server.js if you want to enable cron jobs.
 */
export async function initScheduler() {
    const { default: cron } = await import('node-cron');
    // Staff alat: notifikasi deadline sewa - setiap hari 07:00
    cron.schedule('0 7 * * *', async () => {
        logger.info('Running staff-alat deadline scan...');
        await runDeadlineScan();
    });

    logger.info('Background job scheduler initialized');
}
