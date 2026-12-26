import { TaskDispatcherService } from './taskDispatcher.service.js';
import { GradingAssistantService } from './gradingAssistant.service.js';
import { InventoryAnomalyService } from './inventoryAnomaly.service.js';
import { AssistantService, getUserAiCapabilities, resolveKetuaDivisiIds } from './assistant.service.js';
import { extractAiConfig, chatCompletion, listAiModels } from '../../config/openrouter.js';
import { ApiResponse } from '../../shared/apiResponse.js';
import { AppError } from '../../shared/errors.js';

const taskDispatcher = new TaskDispatcherService();
const gradingAssistant = new GradingAssistantService();
const inventoryAnomaly = new InventoryAnomalyService();
const assistantService = new AssistantService();

export const getCapabilities = async (req, res, next) => {
    try {
        return ApiResponse.success(res, getUserAiCapabilities(req.user));
    } catch (err) { next(err); }
};

export const chat = async (req, res, next) => {
    try {
        const aiConfig = extractAiConfig(req);
        const result = await assistantService.chat(req.user, {
            message: req.body.message,
            history: req.body.history,
        }, aiConfig);
        return ApiResponse.success(res, result);
    } catch (err) { next(err); }
};

export const listModels = async (req, res, next) => {
    try {
        const aiConfig = extractAiConfig(req);
        const models = await listAiModels(aiConfig, { allowServerFallback: true });
        return ApiResponse.success(res, models, 'Daftar model chat berhasil dimuat');
    } catch (err) { next(err); }
};

export const testConnection = async (req, res, next) => {
    try {
        const aiConfig = extractAiConfig(req);
        const reply = await chatCompletion(
            [{ role: 'user', content: 'Jawab singkat: OK' }],
            { aiConfig, allowServerFallback: true, max_tokens: 16, temperature: 0 }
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
        let scopedDivisiId = divisi_id;
        if (req.user.base_role !== 'admin') {
            const allowedIds = resolveKetuaDivisiIds(req.user);
            scopedDivisiId = (divisi_id && allowedIds.includes(divisi_id))
                ? divisi_id
                : allowedIds[0] || null;
        }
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
