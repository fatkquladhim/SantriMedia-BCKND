import { TaskDispatcherService } from './taskDispatcher.service.js';
import { GradingAssistantService } from './gradingAssistant.service.js';
import { InventoryAnomalyService } from './inventoryAnomaly.service.js';
import { AssistantService, getUserAiCapabilities, resolveKetuaDivisiIds } from './assistant.service.js';
import { AiRouterService } from './aiRouter.service.js';
import { AiHistoryService } from './aiHistory.service.js';
import { AiAttachmentService } from './aiAttachment.service.js';
import { AiToolsService } from './aiTools.service.js';
import { extractAiConfig, chatCompletion, listAiModels } from '../../config/openrouter.js';
import { ApiResponse } from '../../shared/apiResponse.js';
import { AppError } from '../../shared/errors.js';

const taskDispatcher = new TaskDispatcherService();
const gradingAssistant = new GradingAssistantService();
const inventoryAnomaly = new InventoryAnomalyService();
const assistantService = new AssistantService();
const aiRouter = new AiRouterService();
const aiHistory = new AiHistoryService();
const aiAttachments = new AiAttachmentService();
const aiTools = new AiToolsService();

async function buildEnrichedAiConfig(req) {
    const headerCfg = extractAiConfig(req);
    const candidates = await aiRouter.resolveCandidates(req.user.id, {
        comboId: req.body?.combo_id || req.query?.combo_id || null,
        providerConnectionId: req.body?.provider_connection_id || req.query?.provider_connection_id || null,
        headerAiConfig: headerCfg,
    });
    return { ...headerCfg, candidates };
}

export const getCapabilities = async (req, res, next) => {
    try {
        const [caps, providers, combos, aiPreferences] = await Promise.all([
            Promise.resolve(getUserAiCapabilities(req.user)),
            aiRouter.listProviders(req.user.id),
            aiRouter.listCombos(req.user.id),
            assistantService.getPreferences(req.user.id).catch(() => null),
        ]);
        return ApiResponse.success(res, {
            ...caps,
            connected_providers_count: providers.filter((p) => p.is_enabled).length,
            combos_count: combos.length,
            ai_preferences: aiPreferences,
        });
    } catch (err) { next(err); }
};

export const getPreferences = async (req, res, next) => {
    try {
        const prefs = await assistantService.getPreferences(req.user.id);
        return ApiResponse.success(res, prefs);
    } catch (err) { next(err); }
};

export const updatePreferences = async (req, res, next) => {
    try {
        const saved = await assistantService.updatePreferences(req.user.id, req.body || {});
        return ApiResponse.success(res, saved, 'Preferensi output Kang Ahmad tersimpan');
    } catch (err) { next(err); }
};

export const chat = async (req, res, next) => {
    try {
        const headerAiConfig = extractAiConfig(req);
        const result = await assistantService.chat(req.user, {
            message: req.body.message || '',
            history: req.body.history,
            conversationId: req.body.conversation_id || null,
            comboId: req.body.combo_id || null,
            providerConnectionId: req.body.provider_connection_id || null,
            modelOverride: req.body.model_override || null,
            attachmentIds: Array.isArray(req.body.attachment_ids) ? req.body.attachment_ids : [],
        }, headerAiConfig);
        return ApiResponse.success(res, result);
    } catch (err) { next(err); }
};

export const uploadAttachment = async (req, res, next) => {
    try {
        const uploaded = await aiAttachments.uploadAttachment(req.user.id, req.file);
        return ApiResponse.success(res, uploaded, 'File berhasil dilampirkan (otomatis terhapus setelah 14 hari)');
    } catch (err) { next(err); }
};

export const deleteAttachment = async (req, res, next) => {
    try {
        await aiAttachments.deleteAttachment(req.user.id, req.params.id);
        return ApiResponse.success(res, { deleted: true }, 'Lampiran dihapus');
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

// ===================== 9ROUTER-STYLE PROVIDERS & COMBOS =====================

export const listProviders = async (req, res, next) => {
    try {
        const providers = await aiRouter.listProviders(req.user.id);
        return ApiResponse.success(res, providers);
    } catch (err) { next(err); }
};

export const saveProvider = async (req, res, next) => {
    try {
        const saved = await aiRouter.saveProvider(req.user.id, req.body || {});
        return ApiResponse.success(res, saved, 'Koneksi provider AI tersimpan');
    } catch (err) { next(err); }
};

export const exchangeOpenRouterOAuth = async (req, res, next) => {
    try {
        const saved = await aiRouter.exchangeOpenRouterOAuth(req.user.id, {
            code: req.body?.code,
            codeVerifier: req.body?.code_verifier,
            label: req.body?.label,
        });
        return ApiResponse.success(res, saved, 'OpenRouter berhasil dihubungkan lewat OAuth');
    } catch (err) { next(err); }
};

export const toggleProvider = async (req, res, next) => {
    try {
        const updated = await aiRouter.toggleProvider(req.user.id, req.params.id, req.body?.is_enabled);
        return ApiResponse.success(res, updated, 'Status provider diperbarui');
    } catch (err) { next(err); }
};

export const reorderProviders = async (req, res, next) => {
    try {
        const list = await aiRouter.reorderProviders(req.user.id, req.body?.ordered_ids);
        return ApiResponse.success(res, list, 'Prioritas provider diperbarui');
    } catch (err) { next(err); }
};

export const deleteProvider = async (req, res, next) => {
    try {
        await aiRouter.deleteProvider(req.user.id, req.params.id);
        return ApiResponse.success(res, { deleted: true }, 'Koneksi provider dihapus');
    } catch (err) { next(err); }
};

export const testSavedProvider = async (req, res, next) => {
    try {
        const result = await aiRouter.testSavedProvider(req.user.id, req.params.id);
        return ApiResponse.success(res, result, 'Koneksi provider berhasil');
    } catch (err) { next(err); }
};

export const listModelsForSavedProvider = async (req, res, next) => {
    try {
        const models = await aiRouter.listModelsForSavedProvider(req.user.id, req.params.id);
        return ApiResponse.success(res, models, 'Daftar model provider dimuat');
    } catch (err) { next(err); }
};

export const listCombos = async (req, res, next) => {
    try {
        const combos = await aiRouter.listCombos(req.user.id);
        return ApiResponse.success(res, combos);
    } catch (err) { next(err); }
};

export const saveCombo = async (req, res, next) => {
    try {
        const saved = await aiRouter.saveCombo(req.user.id, req.body || {});
        return ApiResponse.success(res, saved, 'Combo fallback tersimpan');
    } catch (err) { next(err); }
};

export const deleteCombo = async (req, res, next) => {
    try {
        await aiRouter.deleteCombo(req.user.id, req.params.id);
        return ApiResponse.success(res, { deleted: true }, 'Combo dihapus');
    } catch (err) { next(err); }
};

// ===================== CONVERSATION HISTORY (30 DAYS) =====================

export const listConversations = async (req, res, next) => {
    try {
        const list = await aiHistory.listConversations(req.user.id, { limit: req.query.limit });
        return ApiResponse.success(res, list);
    } catch (err) { next(err); }
};

export const getConversation = async (req, res, next) => {
    try {
        const detail = await aiHistory.getConversation(req.user.id, req.params.id);
        return ApiResponse.success(res, detail);
    } catch (err) { next(err); }
};

export const deleteConversation = async (req, res, next) => {
    try {
        await aiHistory.deleteConversation(req.user.id, req.params.id);
        return ApiResponse.success(res, { deleted: true }, 'Riwayat percakapan dihapus');
    } catch (err) { next(err); }
};

export const clearConversations = async (req, res, next) => {
    try {
        await aiHistory.clearAllConversations(req.user.id);
        return ApiResponse.success(res, { cleared: true }, 'Semua riwayat percakapan dihapus');
    } catch (err) { next(err); }
};

// ===================== WRITE ACTION CONFIRMATION =====================

export const confirmAction = async (req, res, next) => {
    try {
        const updated = await aiTools.confirmAction(req.user, req.params.id);
        if (updated.conversation_id) {
            const msg = updated.result?.message || `Aksi "${updated.summary}" berhasil dijalankan.`;
            await aiHistory.appendMessages(req.user.id, updated.conversation_id, [
                {
                    role: 'assistant',
                    content: `Berhasil dijalankan: ${msg}`,
                    metadata: { executed_action_id: updated.id, tool_name: updated.tool_name },
                },
            ]).catch(() => {});
        }
        return ApiResponse.success(res, updated, 'Aksi berhasil dijalankan');
    } catch (err) { next(err); }
};

export const cancelAction = async (req, res, next) => {
    try {
        const updated = await aiTools.cancelAction(req.user, req.params.id);
        return ApiResponse.success(res, updated, 'Aksi dibatalkan');
    } catch (err) { next(err); }
};

// ===================== SPECIALIST TOOLS =====================

export const recommendAssignment = async (req, res, next) => {
    try {
        const aiConfig = await buildEnrichedAiConfig(req);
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
        const aiConfig = await buildEnrichedAiConfig(req);
        const result = await gradingAssistant.recommendGrade(req.params.userId, req.query.periode, aiConfig);
        return ApiResponse.success(res, result, 'AI grade recommendation generated');
    } catch (err) { next(err); }
};

export const detectAnomalies = async (req, res, next) => {
    try {
        const aiConfig = await buildEnrichedAiConfig(req);
        const result = await inventoryAnomaly.detectAnomalies(aiConfig);
        return ApiResponse.success(res, result, 'AI anomaly detection completed');
    } catch (err) { next(err); }
};
