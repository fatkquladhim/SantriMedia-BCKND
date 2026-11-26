// src/jobs/jobs.routes.js
import { Router } from 'express';
import { runDeadlineScan } from './scheduler.js';

const router = Router();

// shortcut: Hobby Vercel hanya mengizinkan cron 1x/hari dengan presisi ±1 jam,
// pindah ke Pro atau Supabase pg_cron kalau jam jalannya harus tepat 07:00.
router.get('/deadline-scan', async (req, res, next) => {
    try {
        res.json({ success: true, data: await runDeadlineScan() });
    } catch (err) {
        next(err);
    }
});

export default router;
