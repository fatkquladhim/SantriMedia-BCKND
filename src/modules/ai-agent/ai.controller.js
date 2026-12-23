import { TaskDispatcherService } from './taskDispatcher.service.js';
import { GradingAssistantService } from './gradingAssistant.service.js';
import { InventoryAnomalyService } from './inventoryAnomaly.service.js';
import { extractAiConfig, chatCompletion, listAiModels } from '../../config/openrouter.js';
import { ApiResponse } from '../../shared/apiResponse.js';
import { AppError } from '../../shared/errors.js';

const taskDispatcher = new TaskDispatcherService();
const gradingAssistant = new GradingAssistantService();
const inventoryAnomaly = new InventoryAnomalyService();

export const listModels = async (req, res, next) => {
    try {
        const aiConfig = extractAiConfig(req);
        const models = await listAiModels(aiConfig);
        return ApiResponse.success(res, models, 'Daftar model chat berhasil dimuat');
    } catch (err) { next(err); }
};

export const testConnection = async (req, res, next) => {
    try {
        const aiConfig = extractAiConfig(req);
        const reply = await chatCompletion(
            [{ role: 'user', content: 'Jawab singkat: OK' }],
            { aiConfig, max_tokens: 16, temperature: 0 }
        );
        return ApiResponse.success(res, {
            connected: true,
            base_url: aiConfig.baseUrl,
            model: aiConfig.model,
            reply: String(reply).slice(0, 120),
        }, 'Koneksi AI berhasil');
    } catch (err) { next(err); }
};

export const recommendAssignment = async (req, res, next) => {
    try {
        const aiConfig = extractAiConfig(req);
        const { divisi_id, task_description } = req.body;
        const scopedDivisiId = req.user.base_role === 'admin' ? divisi_id : req.user.divisi_id;
        if (!scopedDivisiId) {
            throw new AppError('Divisi target wajib ditentukan.', 400);
        }
        const result = await taskDispatcher.recommendAssignment(scopedDivisiId, task_description, aiConfig);
        return ApiResponse.success(res, result, 'AI recommendation generated');
    } catch (err) { next(err); }
};

export const recommendGrade = async (req, res, next) => {
    try {
        const aiConfig = extractAiConfig(req);
        const result = await gradingAssistant.recommendGrade(req.params.userId, req.query.periode, aiConfig);
        return ApiResponse.success(res, result, 'AI grade recommendation generated');
    } catch (err) { next(err); }
};

export const detectAnomalies = async (req, res, next) => {
    try {
        const aiConfig = extractAiConfig(req);
        const result = await inventoryAnomaly.detectAnomalies(aiConfig);
        return ApiResponse.success(res, result, 'AI anomaly detection completed');
    } catch (err) { next(err); }
};
