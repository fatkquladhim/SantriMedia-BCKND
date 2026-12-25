import { createRequire } from 'node:module';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { env } from './config/environment.js';

const require = createRequire(import.meta.url);
const { version: appVersion } = require('../package.json');
import { errorHandler } from './middleware/errorHandler.js';
import { apiLimiter } from './middleware/rateLimiter.js';

import authRoutes from './modules/auth/auth.routes.js';
import usersRoutes from './modules/users/users.routes.js';
import rbacRoutes from './modules/rbac/rbac.routes.js';
import tasksRoutes from './modules/tasks/tasks.routes.js';
import izinRoutes from './modules/izin/izin.routes.js';
import inventarisRoutes from './modules/inventaris/inventaris.routes.js';
import gradingRoutes from './modules/grading/grading.routes.js';
import divisiRoutes from './modules/divisi/divisi.routes.js';
import aiRoutes from './modules/ai-agent/ai.routes.js';
import uploadRoutes from './modules/upload/upload.routes.js';
import searchRoutes from './modules/search/search.routes.js';
import notificationsRoutes from './modules/notifications/notifications.routes.js';
import staffAlatRoutes from './modules/staff-alat/staffAlat.routes.js';
import registrationsRoutes from './modules/admin-registrations/registrations.routes.js';
import driveRoutes from './modules/drive/drive.routes.js';
import portfolioRoutes from './modules/portfolio/portfolio.routes.js';
import agendasRoutes from './modules/agendas/agendas.routes.js';

import { authGuard } from './middleware/authGuard.js';
import { accountActive } from './middleware/accountActive.js';
import { profileComplete } from './middleware/profileComplete.js';
import { cronGuard } from './middleware/cronGuard.js';
import jobsRoutes from './jobs/jobs.routes.js';

const allowedOrigins = env.frontendOrigins;

const corsOptions = {
    origin: (origin, callback) => {
        if (!origin) return callback(null, true);

        if (allowedOrigins.includes(origin)) {
            callback(null, true);
        } else {
            callback(null, false);
        }
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-AI-Base-Url', 'X-AI-Api-Key', 'X-AI-Model'],
    maxAge: 86400,
};

const app = express();

app.set('trust proxy', 1);

app.use(helmet({
    contentSecurityPolicy: false, // API doesn't serve HTML
    crossOriginEmbedderPolicy: false,
}));
app.use(cors(corsOptions));
app.use(express.json({ limit: '256kb' }));
app.use(apiLimiter);

app.get('/', (req, res) => {
    res.send('<h1>Halo, Selamat Datang di API ERP PESANTREN</h1>');
});
app.get('/info', (req, res) => {
    if (env.nodeEnv === 'production') {
        return res.status(404).json({ success: false, message: 'Not found' });
    }
    res.json({
        list_routes: {
            auth: '/api/v1/auth',
            users: '/api/v1/users',
            rbac: '/api/v1/rbac',
            tasks: '/api/v1/tasks',
            izin: '/api/v1/izin',
            inventaris: '/api/v1/inventaris',
            grading: '/api/v1/grading',
            divisi: '/api/v1/divisi',
            ai: '/api/v1/ai',
            notifications: '/api/v1/notifications',
            upload: '/api/v1/upload',
            search: '/api/v1/search',
            'staff-alat': '/api/v1/staff-alat',
            'admin/registrations': '/api/v1/admin/registrations',
            drive: '/api/v1/drive',
            portfolio: '/api/v1/portfolio',
            agendas: '/api/v1/agendas',
        }
    });
});

app.get('/api/health', (req, res) => {
    if (env.nodeEnv === 'production') {
        return res.json({ status: 'ok', timestamp: new Date().toISOString() });
    }
    res.json({
        status: 'ok',
        service: 'erp-pesantren-backend',
        version: appVersion,
        timestamp: new Date().toISOString(),
        environment: env.nodeEnv,
    });
});

// Urutan middleware: authGuard -> accountActive -> profileComplete.
// Modul auth dikecualikan agar tetap bisa diakses akun yang belum disetujui.
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/admin/registrations', authGuard, accountActive, registrationsRoutes);
app.use('/api/v1/users', authGuard, accountActive, usersRoutes);
app.use('/api/v1/rbac', authGuard, accountActive, profileComplete, rbacRoutes);
app.use('/api/v1/tasks', authGuard, accountActive, profileComplete, tasksRoutes);
app.use('/api/v1/izin', authGuard, accountActive, profileComplete, izinRoutes);
app.use('/api/v1/inventaris', authGuard, accountActive, profileComplete, inventarisRoutes);
app.use('/api/v1/grading', authGuard, accountActive, profileComplete, gradingRoutes);
app.use('/api/v1/divisi', authGuard, accountActive, divisiRoutes);
app.use('/api/v1/ai', authGuard, accountActive, profileComplete, aiRoutes);
app.use('/api/v1/notifications', authGuard, accountActive, profileComplete, notificationsRoutes);
// Upload avatar diizinkan saat onboarding; gate profileComplete dipasang per-route di upload.routes.js.
app.use('/api/v1/upload', authGuard, accountActive, uploadRoutes);
app.use('/api/v1/search', authGuard, accountActive, profileComplete, searchRoutes);
app.use('/api/v1/staff-alat', authGuard, accountActive, profileComplete, staffAlatRoutes);
app.use('/api/v1/agendas', authGuard, accountActive, profileComplete, agendasRoutes);
app.use('/api/v1/drive', driveRoutes);
app.use('/api/v1/portfolio', portfolioRoutes);

// Dipanggil Vercel Cron (Bearer CRON_SECRET), bukan oleh user.
app.use('/api/v1/jobs', cronGuard, jobsRoutes);

app.use((req, res) => {
    res.status(404).json({
        success: false,
        message: `Route ${req.method} ${req.originalUrl} not found`,
    });
});

app.use(errorHandler);

export default app;
