// src/jobs/scheduler.js
import cron from 'node-cron';
import { logger } from '../shared/logger.js';
import { StaffAlatService } from '../modules/staff-alat/staffAlat.service.js';
import { InventarisService } from '../modules/inventaris/inventaris.service.js';

/**
 * Satu kali pemindaian deadline. Idempoten: memanggilnya dua kali pada hari
 * yang sama tidak menghasilkan duplikat notifikasi, jadi aman untuk cron yang
 * kadang terkirim ulang.
 *
 * Dipakai oleh initScheduler() (proses panjang, mis. dev/VPS) dan oleh endpoint
 * /api/v1/jobs/deadline-scan (Vercel, tempat in-process cron tidak hidup).
 */
export async function runDeadlineScan() {
    const hasil = { sewa: false, peminjaman: false };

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

    return hasil;
}

/**
 * Initialize all background job schedules.
 * Call this from server.js if you want to enable cron jobs.
 */
export function initScheduler() {
    // Grade calculation reminder — every 1st of the month at 8 AM
    cron.schedule('0 8 1 * *', async () => {
        logger.info('Running monthly grade calculation reminder...');
        // TODO: Trigger batch grade calculation
    });

    // Inventory alert check — every day at 9 AM
    cron.schedule('0 9 * * *', async () => {
        logger.info('Running daily inventory anomaly check...');
        // TODO: Trigger inventory anomaly detection
    });

    // Staff alat: notifikasi deadline sewa — setiap hari 07:00
    cron.schedule('0 7 * * *', async () => {
        logger.info('Running staff-alat deadline scan...');
        await runDeadlineScan();
    });

    logger.info('📅 Background job scheduler initialized');
}
