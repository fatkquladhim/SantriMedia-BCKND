import { ApiResponse } from '../../shared/apiResponse.js';
import { PortfolioService } from './portfolio.service.js';

const portfolioService = new PortfolioService();

export const getPublicPortfolio = async (req, res, next) => {
    try {
        const data = await portfolioService.getPublicPortfolio(req.params.identifier);
        return ApiResponse.success(res, data);
    } catch (err) { next(err); }
};
