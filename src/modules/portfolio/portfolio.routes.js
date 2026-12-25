import { Router } from 'express';
import * as PortfolioController from './portfolio.controller.js';
import { portfolioLimiter } from '../../middleware/rateLimiter.js';

const router = Router();

// Publicly accessible portfolio endpoint (no login required, rate-limited against scraping).
router.get('/:identifier', portfolioLimiter, PortfolioController.getPublicPortfolio);

export default router;
