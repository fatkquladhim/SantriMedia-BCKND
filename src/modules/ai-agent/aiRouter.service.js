/**
 * AI Multi-Provider Router & Vault Service (Konsep 9Router untuk Web Hosted)
 * - Menyimpan banyak koneksi LLM per user (terenkripsi AES-256-GCM di Supabase).
 * - Mendukung OpenRouter OAuth PKCE 1-Klik tanpa copy-paste API key.
 * - Mendukung Combo (rantai fallback terurut) + cooldown otomatis saat terkena 429/limit.
 */
import { supabaseAdmin } from '../../config/supabase.js';
import {
    DEFAULT_BASE_URL,
    hasServerAiKey,
    validateAiBaseUrl,
    listAiModels,
    chatCompletionFull,
    chatCompletionWithFallback,
} from '../../config/openrouter.js';
import { env } from '../../config/environment.js';
import { encryptSecret, decryptSecret } from '../drive/driveCrypto.js';
import { AppError, NotFoundError } from '../../shared/errors.js';
import { logger } from '../../shared/logger.js';

const OPENROUTER_OAUTH_EXCHANGE_URL = 'https://openrouter.ai/api/v1/auth/keys';
const MAX_PROVIDERS_PER_USER = 12;
const MAX_COMBOS_PER_USER = 8;

const ALLOWED_PROVIDER_IDS = new Set([
    'openrouter',
    'gemini',
    'groq',
    'openai',
    'deepseek',
    'mistral',
    'cerebras',
    'custom',
]);

export function maskApiKey(key) {
    const clean = String(key || '').trim();
    if (!clean) return '****';
    if (clean.length <= 10) return `${clean.slice(0, 3)}***${clean.slice(-2)}`;
    return `${clean.slice(0, 6)}...${clean.slice(-4)}`;
}

function normalizeSelectedModels(rawList, defaultModel) {
    const cleanDefault = String(defaultModel || '').trim().slice(0, 160);
    const list = Array.isArray(rawList) ? rawList : [];
    const seen = new Set();
    const out = [];
    if (cleanDefault) {
        seen.add(cleanDefault);
        out.push(cleanDefault);
    }
    for (const item of list) {
        const id = String(item || '').trim().slice(0, 160);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push(id);
        if (out.length >= 15) break;
    }
    return out;
}

function toPublicProvider(row) {
    const nowMs = Date.now();
    const cooldownMs = row.cooldown_until ? Date.parse(row.cooldown_until) : 0;
    const isCoolingDown = Boolean(cooldownMs && cooldownMs > nowMs);
    const selectedModels = normalizeSelectedModels(row.selected_models, row.default_model);
    return {
        id: row.id,
        provider_id: row.provider_id,
        label: row.label,
        auth_type: row.auth_type,
        base_url: row.base_url,
        api_key_masked: row.api_key_masked,
        default_model: row.default_model,
        selected_models: selectedModels,
        priority: row.priority,
        is_enabled: row.is_enabled,
        status: !row.is_enabled ? 'disabled' : isCoolingDown ? 'cooldown' : row.last_error ? 'warning' : 'active',
        cooldown_until: isCoolingDown ? row.cooldown_until : null,
        last_error: row.last_error || null,
        last_used_at: row.last_used_at || null,
        created_at: row.created_at,
        updated_at: row.updated_at,
    };
}

export class AiRouterService {
    async listProviders(userId) {
        const { data, error } = await supabaseAdmin
            .from('user_ai_providers')
            .select('id, provider_id, label, auth_type, base_url, api_key_masked, default_model, selected_models, priority, is_enabled, cooldown_until, last_error, last_used_at, created_at, updated_at')
            .eq('user_id', userId)
            .order('priority', { ascending: true })
            .order('created_at', { ascending: true });
        if (error) throw error;
        return (data || []).map(toPublicProvider);
    }

    async saveProvider(userId, payload) {
        const providerId = String(payload.provider_id || 'custom').trim().toLowerCase();
        if (!ALLOWED_PROVIDER_IDS.has(providerId)) {
            throw new AppError('Provider AI tidak dikenali.', 400);
        }

        const label = String(payload.label || '').trim().slice(0, 80);
        if (!label) throw new AppError('Nama koneksi provider wajib diisi.', 400);

        const baseUrl = validateAiBaseUrl(payload.base_url);
        const rawSelected = Array.isArray(payload.selected_models) ? payload.selected_models : [];
        const defaultModel = String(payload.default_model || rawSelected[0] || '').trim().slice(0, 160);
        if (!defaultModel) throw new AppError('Minimal 1 model wajib dipilih.', 400);
        const selectedModels = normalizeSelectedModels(rawSelected, defaultModel);

        const authType = payload.auth_type === 'oauth_pkce' ? 'oauth_pkce' : 'api_key';
        const rawKey = String(payload.api_key || '').trim();
        const isEnabled = payload.is_enabled === undefined ? true : Boolean(payload.is_enabled);
        const nowIso = new Date().toISOString();

        if (payload.id) {
            const { data: existing, error: findErr } = await supabaseAdmin
                .from('user_ai_providers')
                .select('id, api_key_enc, api_key_masked, priority')
                .eq('id', payload.id)
                .eq('user_id', userId)
                .maybeSingle();
            if (findErr) throw findErr;
            if (!existing) throw new NotFoundError('Koneksi provider AI');

            const updates = {
                provider_id: providerId,
                label,
                base_url: baseUrl,
                default_model: defaultModel,
                selected_models: selectedModels,
                is_enabled: isEnabled,
                cooldown_until: null,
                last_error: null,
                updated_at: nowIso,
            };
            if (payload.priority !== undefined) updates.priority = Number(payload.priority) || existing.priority;
            if (rawKey) {
                updates.api_key_enc = encryptSecret(rawKey);
                updates.api_key_masked = maskApiKey(rawKey);
            }

            const { data: updated, error: updErr } = await supabaseAdmin
                .from('user_ai_providers')
                .update(updates)
                .eq('id', payload.id)
                .eq('user_id', userId)
                .select('*')
                .single();
            if (updErr) throw updErr;
            return toPublicProvider(updated);
        }

        if (!rawKey) {
            throw new AppError('API Key wajib diisi untuk koneksi baru.', 400);
        }

        const { count, error: countErr } = await supabaseAdmin
            .from('user_ai_providers')
            .select('id', { count: 'exact', head: true })
            .eq('user_id', userId);
        if (countErr) throw countErr;
        if ((count || 0) >= MAX_PROVIDERS_PER_USER) {
            throw new AppError(`Maksimal ${MAX_PROVIDERS_PER_USER} koneksi provider per akun.`, 400);
        }

        const priority = payload.priority !== undefined ? Number(payload.priority) : ((count || 0) + 1) * 10;
        const { data: created, error: insErr } = await supabaseAdmin
            .from('user_ai_providers')
            .insert({
                user_id: userId,
                provider_id: providerId,
                label,
                auth_type: authType,
                base_url: baseUrl,
                api_key_enc: encryptSecret(rawKey),
                api_key_masked: maskApiKey(rawKey),
                default_model: defaultModel,
                selected_models: selectedModels,
                priority,
                is_enabled: isEnabled,
                created_at: nowIso,
                updated_at: nowIso,
            })
            .select('*')
            .single();
        if (insErr) throw insErr;
        return toPublicProvider(created);
    }

    async exchangeOpenRouterOAuth(userId, { code, codeVerifier, label }) {
        const cleanCode = String(code || '').trim();
        const cleanVerifier = String(codeVerifier || '').trim();
        if (!cleanCode || !cleanVerifier) {
            throw new AppError('Kode OAuth PKCE OpenRouter tidak lengkap.', 400);
        }

        const response = await fetch(OPENROUTER_OAUTH_EXCHANGE_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                code: cleanCode,
                code_verifier: cleanVerifier,
                code_challenge_method: 'S256',
            }),
            signal: AbortSignal.timeout(15000),
        });

        const payload = await response.json().catch(() => ({}));
        if (!response.ok || !payload?.key) {
            throw new AppError(
                `Gagal menukar kode OAuth OpenRouter: ${payload?.error?.message || payload?.message || response.statusText}`,
                400
            );
        }

        const saved = await this.saveProvider(userId, {
            provider_id: 'openrouter',
            label: String(label || '').trim() || 'OpenRouter (OAuth)',
            auth_type: 'oauth_pkce',
            base_url: DEFAULT_BASE_URL,
            api_key: String(payload.key),
            default_model: 'openrouter/free',
            is_enabled: true,
        });

        logger.info({ userId, providerConnId: saved.id }, 'OpenRouter OAuth PKCE connected');
        return saved;
    }

    async deleteProvider(userId, providerConnId) {
        const { data: existing, error: findErr } = await supabaseAdmin
            .from('user_ai_providers')
            .select('id')
            .eq('id', providerConnId)
            .eq('user_id', userId)
            .maybeSingle();
        if (findErr) throw findErr;
        if (!existing) throw new NotFoundError('Koneksi provider AI');

        const { error: delErr } = await supabaseAdmin
            .from('user_ai_providers')
            .delete()
            .eq('id', providerConnId)
            .eq('user_id', userId);
        if (delErr) throw delErr;

        // Bersihkan referensi provider yang dihapus dari combo user.
        const { data: combos } = await supabaseAdmin
            .from('user_ai_combos')
            .select('id, steps')
            .eq('user_id', userId);

        for (const combo of combos || []) {
            const steps = Array.isArray(combo.steps) ? combo.steps : [];
            const filtered = steps.filter((s) => s?.provider_connection_id !== providerConnId);
            if (filtered.length !== steps.length) {
                await supabaseAdmin
                    .from('user_ai_combos')
                    .update({ steps: filtered, updated_at: new Date().toISOString() })
                    .eq('id', combo.id)
                    .eq('user_id', userId);
            }
        }

        return true;
    }

    async toggleProvider(userId, providerConnId, isEnabled) {
        const { data, error } = await supabaseAdmin
            .from('user_ai_providers')
            .update({
                is_enabled: Boolean(isEnabled),
                cooldown_until: null,
                updated_at: new Date().toISOString(),
            })
            .eq('id', providerConnId)
            .eq('user_id', userId)
            .select('*')
            .maybeSingle();
        if (error) throw error;
        if (!data) throw new NotFoundError('Koneksi provider AI');
        return toPublicProvider(data);
    }

    async reorderProviders(userId, orderedIds) {
        if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
            throw new AppError('Daftar urutan provider wajib diisi.', 400);
        }
        const nowIso = new Date().toISOString();
        await Promise.all(
            orderedIds.slice(0, MAX_PROVIDERS_PER_USER).map((id, idx) =>
                supabaseAdmin
                    .from('user_ai_providers')
                    .update({ priority: (idx + 1) * 10, updated_at: nowIso })
                    .eq('id', id)
                    .eq('user_id', userId)
            )
        );
        return this.listProviders(userId);
    }

    async _getProviderSecretRow(userId, providerConnId) {
        const { data, error } = await supabaseAdmin
            .from('user_ai_providers')
            .select('*')
            .eq('id', providerConnId)
            .eq('user_id', userId)
            .maybeSingle();
        if (error) throw error;
        if (!data) throw new NotFoundError('Koneksi provider AI');
        return data;
    }

    async testSavedProvider(userId, providerConnId) {
        const row = await this._getProviderSecretRow(userId, providerConnId);
        const apiKey = decryptSecret(row.api_key_enc);
        try {
            const res = await chatCompletionFull(
                [{ role: 'user', content: 'Jawab singkat: OK' }],
                {
                    aiConfig: { baseUrl: row.base_url, apiKey, model: row.default_model },
                    allowServerFallback: false,
                    max_tokens: 16,
                    temperature: 0,
                }
            );
            await this._markProviderSuccess(row.id);
            return {
                connected: true,
                label: row.label,
                model: res.model,
                reply: String(res.content || '').slice(0, 120),
            };
        } catch (err) {
            await this._markProviderError(row.id, err, err?.upstreamStatus || 500);
            throw err;
        }
    }

    async listModelsForSavedProvider(userId, providerConnId) {
        const row = await this._getProviderSecretRow(userId, providerConnId);
        const apiKey = decryptSecret(row.api_key_enc);
        return listAiModels({ baseUrl: row.base_url, apiKey, model: row.default_model }, { allowServerFallback: false });
    }

    async listCombos(userId) {
        const { data, error } = await supabaseAdmin
            .from('user_ai_combos')
            .select('id, name, steps, is_default, created_at, updated_at')
            .eq('user_id', userId)
            .order('is_default', { ascending: false })
            .order('created_at', { ascending: true });
        if (error) throw error;
        return data || [];
    }

    async saveCombo(userId, payload) {
        const name = String(payload.name || '').trim().slice(0, 60);
        if (!name) throw new AppError('Nama Combo wajib diisi.', 400);

        const rawSteps = Array.isArray(payload.steps) ? payload.steps : [];
        if (rawSteps.length === 0) {
            throw new AppError('Combo minimal memiliki 1 langkah provider/model.', 400);
        }

        const ownedProviders = await this.listProviders(userId);
        const ownedMap = new Map(ownedProviders.map((p) => [p.id, p]));
        const cleanSteps = [];
        for (const s of rawSteps.slice(0, 6)) {
            const connId = String(s?.provider_connection_id || '').trim();
            const conn = ownedMap.get(connId);
            if (!conn) {
                throw new AppError('Salah satu koneksi provider pada Combo tidak ditemukan.', 400);
            }
            const model = String(s?.model || conn.default_model).trim().slice(0, 160);
            if (!model) throw new AppError('Model pada langkah Combo wajib diisi.', 400);
            cleanSteps.push({
                provider_connection_id: connId,
                model,
            });
        }

        const isDefault = Boolean(payload.is_default);
        const nowIso = new Date().toISOString();

        if (isDefault) {
            await supabaseAdmin
                .from('user_ai_combos')
                .update({ is_default: false, updated_at: nowIso })
                .eq('user_id', userId);
        }

        if (payload.id) {
            const { data, error } = await supabaseAdmin
                .from('user_ai_combos')
                .update({
                    name,
                    steps: cleanSteps,
                    is_default: isDefault,
                    updated_at: nowIso,
                })
                .eq('id', payload.id)
                .eq('user_id', userId)
                .select('*')
                .maybeSingle();
            if (error) throw error;
            if (!data) throw new NotFoundError('Combo AI');
            return data;
        }

        const { count, error: countErr } = await supabaseAdmin
            .from('user_ai_combos')
            .select('id', { count: 'exact', head: true })
            .eq('user_id', userId);
        if (countErr) throw countErr;
        if ((count || 0) >= MAX_COMBOS_PER_USER) {
            throw new AppError(`Maksimal ${MAX_COMBOS_PER_USER} Combo per akun.`, 400);
        }

        const { data, error } = await supabaseAdmin
            .from('user_ai_combos')
            .insert({
                user_id: userId,
                name,
                steps: cleanSteps,
                is_default: isDefault || (count || 0) === 0,
                created_at: nowIso,
                updated_at: nowIso,
            })
            .select('*')
            .single();
        if (error) throw error;
        return data;
    }

    async deleteCombo(userId, comboId) {
        const { error } = await supabaseAdmin
            .from('user_ai_combos')
            .delete()
            .eq('id', comboId)
            .eq('user_id', userId);
        if (error) throw error;
        return true;
    }

    async _markProviderSuccess(providerConnId) {
        if (!providerConnId) return;
        await supabaseAdmin
            .from('user_ai_providers')
            .update({
                cooldown_until: null,
                last_error: null,
                last_used_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
            })
            .eq('id', providerConnId);
    }

    async _markProviderError(providerConnId, err, upstreamStatus) {
        if (!providerConnId) return;
        const cooldownSec = upstreamStatus === 429 ? 180 : upstreamStatus === 402 ? 300 : 60;
        const cooldownUntil = new Date(Date.now() + cooldownSec * 1000).toISOString();
        await supabaseAdmin
            .from('user_ai_providers')
            .update({
                cooldown_until: cooldownUntil,
                last_error: String(err?.upstreamMessage || err?.message || `HTTP ${upstreamStatus}`).slice(0, 240),
                updated_at: new Date().toISOString(),
            })
            .eq('id', providerConnId);
    }

    /**
     * Menyusun rantai kandidat fallback ala 9Router:
     * 1) Combo terpilih (atau Combo default user),
     * 2) Atau Provider spesifik + sisa provider aktif sebagai fallback,
     * 3) Atau seluruh provider aktif terurut prioritas,
     * 4) Header BYOK legacy (kompatibilitas mundur),
     * 5) Server OpenRouter fallback terakhir jika dikonfigurasi admin.
     */
    async resolveCandidates(userId, { comboId, providerConnectionId, modelOverride, headerAiConfig } = {}) {
        const [{ data: rows, error: provErr }, { data: combos, error: comboErr }] = await Promise.all([
            supabaseAdmin
                .from('user_ai_providers')
                .select('*')
                .eq('user_id', userId)
                .eq('is_enabled', true)
                .order('priority', { ascending: true })
                .order('created_at', { ascending: true }),
            supabaseAdmin
                .from('user_ai_combos')
                .select('*')
                .eq('user_id', userId)
                .order('is_default', { ascending: false })
                .order('created_at', { ascending: true }),
        ]);

        if (provErr) throw provErr;
        if (comboErr) throw comboErr;

        const decryptedMap = new Map();
        for (const r of rows || []) {
            try {
                const apiKey = decryptSecret(r.api_key_enc);
                if (apiKey) {
                    decryptedMap.set(r.id, {
                        id: r.id,
                        providerId: r.provider_id,
                        label: r.label,
                        baseUrl: r.base_url,
                        apiKey,
                        model: r.default_model,
                        cooldownUntil: r.cooldown_until,
                        isServerFallback: false,
                    });
                }
            } catch (err) {
                logger.warn({ providerConnId: r.id, err: err?.message }, 'Skipping undecryptable AI provider row');
            }
        }

        const candidates = [];
        const seenKeys = new Set();
        const pushUnique = (cand) => {
            const sig = `${cand.id || 'hdr'}::${cand.baseUrl}::${cand.model}`;
            if (seenKeys.has(sig)) return;
            seenKeys.add(sig);
            candidates.push(cand);
        };

        // Mode 1: Provider spesifik dipilih dari chat bar
        if (providerConnectionId && decryptedMap.has(providerConnectionId)) {
            const primary = decryptedMap.get(providerConnectionId);
            pushUnique({
                ...primary,
                model: String(modelOverride || '').trim() || primary.model,
            });
            for (const cand of decryptedMap.values()) {
                pushUnique(cand);
            }
        } else {
            // Mode 2: Combo eksplisit atau Combo default user
            const activeCombo = comboId
                ? (combos || []).find((c) => c.id === comboId)
                : (combos || []).find((c) => c.is_default);

            if (activeCombo && Array.isArray(activeCombo.steps) && activeCombo.steps.length > 0) {
                for (const step of activeCombo.steps) {
                    const base = decryptedMap.get(step?.provider_connection_id);
                    if (base) {
                        pushUnique({
                            ...base,
                            model: String(step?.model || base.model).trim() || base.model,
                        });
                    }
                }
            }

            // Tambahkan provider aktif lainnya sebagai jaring pengaman urutan prioritas
            for (const cand of decryptedMap.values()) {
                pushUnique(cand);
            }
        }

        // Mode 3: Header BYOK legacy (jika user belum migrasi ke vault DB)
        if (headerAiConfig?.apiKey) {
            pushUnique({
                id: null,
                providerId: 'custom',
                label: 'Kunci Perangkat',
                baseUrl: headerAiConfig.baseUrl || DEFAULT_BASE_URL,
                apiKey: headerAiConfig.apiKey,
                model: headerAiConfig.model || env.openRouter.model,
                cooldownUntil: null,
                isServerFallback: false,
            });
        }

        // Mode 4: Fallback terakhir ke Server Key OpenRouter (jika dikonfigurasi admin)
        if (hasServerAiKey()) {
            pushUnique({
                id: null,
                providerId: 'openrouter',
                label: 'Server Default',
                baseUrl: DEFAULT_BASE_URL,
                apiKey: String(env.openRouter.apiKey).trim(),
                model: env.openRouter.model,
                cooldownUntil: null,
                isServerFallback: true,
            });
        }

        return candidates;
    }

    async complete(userId, messages, options = {}) {
        const candidates = await this.resolveCandidates(userId, {
            comboId: options.comboId,
            providerConnectionId: options.providerConnectionId,
            modelOverride: options.modelOverride,
            headerAiConfig: options.headerAiConfig,
        });

        return chatCompletionWithFallback(messages, candidates, {
            ...options,
            onCandidateSuccess: (cand) => this._markProviderSuccess(cand.id),
            onCandidateError: (cand, err, status) => this._markProviderError(cand.id, err, status),
        });
    }
}
