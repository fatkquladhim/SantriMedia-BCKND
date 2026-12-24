import { Router } from 'express';
import * as DriveController from './drive.controller.js';
import { authGuard } from '../../middleware/authGuard.js';
import { accountActive } from '../../middleware/accountActive.js';
import { profileComplete } from '../../middleware/profileComplete.js';

const router = Router();

// Public Google OAuth redirect callback (verified with HMAC state).
router.get('/callback', DriveController.callback);

// Status, konfigurasi kredensial, dan penautan Drive boleh diakses selama akun aktif
// (termasuk anggota baru yang sedang menyelesaikan langkah onboarding di halaman Profil).
router.get('/status', authGuard, accountActive, DriveController.getStatus);
router.put('/config', authGuard, accountActive, DriveController.saveConfig);
router.delete('/config', authGuard, accountActive, DriveController.clearConfig);
router.get('/auth-url', authGuard, accountActive, DriveController.getAuthUrl);
router.get('/files', authGuard, accountActive, profileComplete, DriveController.listFiles);
router.delete('/disconnect', authGuard, accountActive, DriveController.disconnect);

export default router;
