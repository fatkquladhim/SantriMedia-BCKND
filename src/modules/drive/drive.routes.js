import { Router } from 'express';
import * as DriveController from './drive.controller.js';
import { authGuard } from '../../middleware/authGuard.js';
import { accountActive } from '../../middleware/accountActive.js';
import { profileComplete } from '../../middleware/profileComplete.js';

const router = Router();

// Public Google OAuth redirect callback (verified with HMAC state).
router.get('/callback', DriveController.callback);

router.get('/status', authGuard, accountActive, profileComplete, DriveController.getStatus);
router.put('/config', authGuard, accountActive, profileComplete, DriveController.saveConfig);
router.delete('/config', authGuard, accountActive, profileComplete, DriveController.clearConfig);
router.get('/auth-url', authGuard, accountActive, profileComplete, DriveController.getAuthUrl);
router.get('/files', authGuard, accountActive, profileComplete, DriveController.listFiles);
router.delete('/disconnect', authGuard, accountActive, profileComplete, DriveController.disconnect);

export default router;
