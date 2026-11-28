import { Router } from 'express';
import * as PortfolioController from './portfolio.controller.js';

const router = Router();

// Publicly accessible portfolio endpoint (no login required).
router.get('/:identifier', PortfolioController.getPublicPortfolio);

export default router;
