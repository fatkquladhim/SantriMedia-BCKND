import dns from 'node:dns/promises';
import net from 'node:net';
import { env } from './environment.js';
import { AppError } from '../shared/errors.js';
import { logger } from '../shared/logger.js';

export const DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';
const NON_CHAT_MODEL_PATTERN = /(decision|embed|whisper|tts|dall-e|moderation|rerank)/i;
const MAX_AI_RESPONSE_BYTES = 2 * 1024 * 1024;

export function hasServerAiKey() {
    return Boolean(String(env.openRouter?.apiKey || '').trim());
}

function decodeIpv4MappedHex(tail) {
    // WHATWG URL mengonversi ::ffff:127.0.0.1 menjadi ::ffff:7f00:1 (dua blok hex 16-bit).
    const parts = tail.split(':');
    if (parts.length !== 2) return null;
    const hi = parseInt(parts[0], 16);
    const lo = parseInt(parts[1], 16);
    if (Number.isNaN(hi) || Number.isNaN(lo) || hi < 0 || hi > 0xffff || lo < 0 || lo > 0xffff) return null;
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function isPrivateOrLocalIp(host) {
    const clean = host.replace(/^\[|\]$/g, '').toLowerCase();
    const ipVersion = net.isIP(clean);
    if (ipVersion === 4) {
        const [a, b] = clean.split('.').map(Number);
        if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
        if (a === 169 && b === 254) return true;
        if (a === 172 && b >= 16 && b <= 31) return true;
        if (a === 192 && b === 168) return true;
        if (a === 100 && b >= 64 && b <= 127) return true;
        return false;
    }
    if (ipVersion === 6) {
        if (
            clean === '::1'
            || clean === '::'
            || clean.startsWith('fc')
            || clean.startsWith('fd')
            || /^fe[89ab]/.test(clean)
            || clean.startsWith('64:ff9b:')
            || clean.startsWith('ff')
        ) {
            return true;
        }
        if (clean.startsWith('::ffff:')) {
            const tail = clean.slice(7);
            if (isPrivateOrLocalIp(tail)) return true;
            const decodedIpv4 = decodeIpv4MappedHex(tail);
            return decodedIpv4 ? isPrivateOrLocalIp(decodedIpv4) : true;
        }
        return false;
    }
    return false;
}

async function readJsonWithCap(response, maxBytes = MAX_AI_RESPONSE_BYTES) {
    const contentLength = Number(response.headers?.get?.('content-length') || 0);
    if (contentLength > maxBytes) {
        throw new AppError('Respons endpoint AI terlalu besar.', 502);
    }
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
        throw new AppError('Respons endpoint AI terlalu besar.', 502);
    }
    return text ? JSON.parse(text) : {};
}

/**
 * Validasi Base URL AI milik pengguna (BYOK) untuk mencegah SSRF ke jaringan internal/metadata.
 * Mengizinkan HTTPS publik selalu, dan http://localhost hanya saat non-production.
 */
export function validateAiBaseUrl(rawUrl, nodeEnv = env.nodeEnv) {
    const candidate = (rawUrl || DEFAULT_BASE_URL).trim();
    let parsed;
    try {
        parsed = new URL(candidate);
    } catch {
        throw new AppError('URL endpoint AI tidak valid.', 400);
    }

    if (parsed.username || parsed.password) {
        throw new AppError('URL endpoint AI tidak boleh menyertakan kredensial.', 400);
    }

    const hostname = parsed.hostname.toLowerCase();
    const isLocalHost = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
    const isDevLocal = nodeEnv !== 'production' && isLocalHost && (parsed.protocol === 'http:' || parsed.protocol === 'https:');

    if (!isDevLocal) {
        if (parsed.protocol !== 'https:') {
            throw new AppError('URL endpoint AI harus menggunakan HTTPS.', 400);
        }
        if (isLocalHost || hostname.endsWith('.local') || hostname.endsWith('.internal') || isPrivateOrLocalIp(hostname)) {
            throw new AppError('URL endpoint AI tidak boleh mengarah ke alamat lokal atau jaringan internal.', 400);
        }
    }

    const pathname = parsed.pathname
        .replace(/\/chat\/completions\/?$/i, '')
        .replace(/\/+$/, '');
    return `${parsed.origin}${pathname}`;
}

/**
 * Verifikasi hasil resolusi DNS tidak mengarah ke IP lokal/privat (mencegah DNS rebinding SSRF).
 */
export async function assertPublicAiHost(rawUrl, nodeEnv = env.nodeEnv, lookupFn = dns.lookup) {
    const normalized = validateAiBaseUrl(rawUrl, nodeEnv);
    const parsed = new URL(normalized);
    const hostname = parsed.hostname.toLowerCase();
    const isLocalHost = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
    if (nodeEnv !== 'production' && isLocalHost) return normalized;
    if (net.isIP(hostname.replace(/^\[|\]$/g, ''))) return normalized;

    let records;
    try {
        records = await lookupFn(hostname, { all: true });
    } catch {
        throw new AppError('Hostname endpoint AI tidak dapat diresolusi.', 400);
    }

    if (!Array.isArray(records) || records.length === 0) {
        throw new AppError('Hostname endpoint AI tidak memiliki alamat IP valid.', 400);
    }
    for (const rec of records) {
        if (isPrivateOrLocalIp(rec.address)) {
            throw new AppError('URL endpoint AI tidak boleh mengarah ke alamat lokal atau jaringan internal.', 400);
        }
    }
    return normalized;
}

export function isSupportedChatModel(entry) {
    const id = typeof entry === 'string' ? entry : String(entry?.id || '');
    if (!id || NON_CHAT_MODEL_PATTERN.test(id)) return false;

    const outputModalities = entry?.architecture?.output_modalities;
    if (Array.isArray(outputModalities) && outputModalities.length > 0 && !outputModalities.includes('text')) {
        return false;
    }
    return true;
}

export function extractAiConfig(req) {
    const headerUrl = typeof req.get === 'function' ? req.get('x-ai-base-url') : req.headers?.['x-ai-base-url'];
    const headerKey = typeof req.get === 'function' ? req.get('x-ai-api-key') : req.headers?.['x-ai-api-key'];
    const headerModel = typeof req.get === 'function' ? req.get('x-ai-model') : req.headers?.['x-ai-model'];

    const baseUrl = String(req.body?.base_url ?? headerUrl ?? '').trim() || DEFAULT_BASE_URL;
    const apiKey = String(req.body?.api_key ?? headerKey ?? '').trim();
    const model = String(req.body?.model ?? headerModel ?? '').trim() || env.openRouter.model;

    return {
        baseUrl: validateAiBaseUrl(baseUrl),
        apiKey,
        model,
    };
}

export async function listAiModels(aiConfig = {}, { allowServerFallback = false } = {}) {
    const userKey = String(aiConfig.apiKey || '').trim();
    const usingServerKey = !userKey && allowServerFallback && hasServerAiKey();
    const apiKey = userKey || (usingServerKey ? String(env.openRouter.apiKey).trim() : '');
    // Kunci server HANYA dikirim ke endpoint resmi OpenRouter agar tidak pernah bocor ke Base URL kustom.
    const rawBaseUrl = usingServerKey ? DEFAULT_BASE_URL : (aiConfig.baseUrl || DEFAULT_BASE_URL);
    const baseUrl = await assertPublicAiHost(rawBaseUrl);
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const response = await fetch(`${baseUrl}/models`, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
        headers,
    });

    if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new AppError(
            `Gagal memuat daftar model (${response.status}): ${errorData?.error?.message || response.statusText}`,
            response.status >= 400 && response.status < 500 ? 400 : 502
        );
    }

    const payload = await readJsonWithCap(response);
    const rawList = Array.isArray(payload?.data) ? payload.data : [];

    return rawList
        .filter(isSupportedChatModel)
        .map((m) => ({
            id: String(m.id),
            name: String(m.name || m.id),
            is_free: String(m.id) === 'openrouter/free' || String(m.id).endsWith(':free'),
        }))
        .sort((a, b) => Number(b.is_free) - Number(a.is_free) || a.id.localeCompare(b.id))
        .slice(0, 150);
}

/**
 * Eksekusi satu panggilan /chat/completions dengan dukungan penuh OpenAI tool_calls.
 */
export async function chatCompletionFull(messages, options = {}) {
    const aiConfig = options.aiConfig || {};
    const userKey = String(aiConfig.apiKey || '').trim();
    const usingServerKey = !userKey && Boolean(options.allowServerFallback) && hasServerAiKey();
    const apiKey = userKey || (usingServerKey ? String(env.openRouter.apiKey).trim() : '');
    if (!apiKey) {
        throw new AppError('API Key AI belum dikonfigurasi. Hubungkan provider LLM di Pengaturan AI atau minta Admin mengisi OPENROUTER_API_KEY di server.', 400);
    }

    // Kunci server HANYA boleh dikirim ke endpoint resmi OpenRouter (anti kebocoran kunci ke host pihak ketiga).
    const rawBaseUrl = usingServerKey ? DEFAULT_BASE_URL : (aiConfig.baseUrl || DEFAULT_BASE_URL);
    const baseUrl = await assertPublicAiHost(rawBaseUrl);
    const model = String(aiConfig.model || options.model || env.openRouter.model).trim();

    const body = {
        model,
        messages,
        temperature: options.temperature ?? 0.7,
        max_tokens: options.max_tokens ?? 1024,
        stream: false,
    };

    if (Array.isArray(options.tools) && options.tools.length > 0) {
        body.tools = options.tools;
        body.tool_choice = options.tool_choice || 'auto';
    }

    const fetchFn = options.fetchFn || fetch;
    try {
        const response = await fetchFn(`${baseUrl}/chat/completions`, {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(options.timeoutMs ?? 25000),
            headers: {
                'Authorization': `Bearer ${apiKey}`,
                'HTTP-Referer': env.openRouter.appUrl,
                'X-Title': env.openRouter.appName,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({}));
            const upstreamMsg = errorData?.error?.message || response.statusText || 'Unknown error';
            const err = response.status === 400 && /(decisions model|cannot be used with the chat\/completions|not a chat model)/i.test(String(upstreamMsg))
                ? new AppError(
                    `Model "${model}" bukan model chat (/chat/completions). Gunakan model chat seperti "openrouter/free" atau "google/gemini-2.0-flash-001".`,
                    400
                )
                : new AppError(
                    `Endpoint AI error ${response.status}: ${upstreamMsg}`,
                    response.status >= 400 && response.status < 500 ? 400 : 502
                );
            err.upstreamStatus = response.status;
            err.upstreamMessage = String(upstreamMsg);
            throw err;
        }

        const data = await readJsonWithCap(response);
        const choice = data.choices?.[0];
        const msg = choice?.message || {};
        const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];

        return {
            content: typeof msg.content === 'string' ? msg.content : '',
            tool_calls: toolCalls,
            finish_reason: choice?.finish_reason || 'stop',
            model: data.model || model,
            base_url: baseUrl,
            usage: data.usage || null,
        };
    } catch (error) {
        logger.error({ message: error?.message, baseUrl, model, upstreamStatus: error?.upstreamStatus }, 'AI chat completion failed');
        throw error;
    }
}

function stripMultimodalContent(messages) {
    let changed = false;
    const degraded = messages.map((m) => {
        if (!Array.isArray(m?.content)) return m;
        changed = true;
        const parts = m.content.map((p) => {
            if (p?.type === 'text') return String(p.text || '');
            if (p?.type === 'image_url') return '[Lampiran gambar tidak dapat dibaca langsung oleh model teks ini.]';
            return '';
        }).filter(Boolean);
        return { ...m, content: parts.join('\n') };
    });
    return { degraded, changed };
}

/**
 * Eksekusi chat completion dengan rantai fallback multi-provider ala 9Router.
 * Jika kandidat pertama kena rate limit (429), kuota habis (402), timeout, atau error lain,
 * otomatis mencoba kandidat berikutnya hingga berhasil.
 */
export async function chatCompletionWithFallback(messages, candidates, options = {}) {
    if (!Array.isArray(candidates) || candidates.length === 0) {
        throw new AppError('Belum ada provider LLM yang terhubung. Buka Pengaturan > Asisten AI untuk menautkan provider.', 400);
    }

    const nowMs = Date.now();
    const healthy = candidates.filter((c) => !c.cooldownUntil || Date.parse(c.cooldownUntil) <= nowMs);
    const ordered = healthy.length > 0
        ? [...healthy, ...candidates.filter((c) => !healthy.includes(c))]
        : candidates;

    const attempts = [];
    let lastError = null;

    for (const candidate of ordered) {
        try {
            const res = await chatCompletionFull(messages, {
                ...options,
                aiConfig: {
                    baseUrl: candidate.baseUrl,
                    apiKey: candidate.apiKey,
                    model: candidate.model,
                },
                allowServerFallback: Boolean(candidate.isServerFallback),
            });

            if (typeof options.onCandidateSuccess === 'function') {
                await Promise.resolve(options.onCandidateSuccess(candidate)).catch(() => {});
            }

            return {
                ...res,
                used_provider: {
                    id: candidate.id || null,
                    provider_id: candidate.providerId || 'custom',
                    label: candidate.label || candidate.providerId || 'AI Provider',
                    model: candidate.model || res.model,
                    is_server_fallback: Boolean(candidate.isServerFallback),
                },
                fallback_attempts: attempts,
            };
        } catch (err) {
            lastError = err;
            const upstreamStatus = err?.upstreamStatus || (err?.name === 'TimeoutError' ? 408 : 500);
            attempts.push({
                label: candidate.label || candidate.providerId || 'AI Provider',
                model: candidate.model,
                status: upstreamStatus,
                error: String(err?.upstreamMessage || err?.message || 'Unknown error').slice(0, 180),
            });

            if (typeof options.onCandidateError === 'function') {
                await Promise.resolve(options.onCandidateError(candidate, err, upstreamStatus)).catch(() => {});
            }

            // Jika provider menolak parameter `tools` (beberapa model gratis belum support tool calling),
            // coba ulang sekali tanpa `tools` sebelum berpindah ke provider lain.
            const errText = String(err?.upstreamMessage || err?.message || '');
            const isToolUnsupported = upstreamStatus === 400
                && Array.isArray(options.tools)
                && options.tools.length > 0
                && /(tool|function.?call)/i.test(errText);

            if (isToolUnsupported) {
                try {
                    const retryWithoutTools = await chatCompletionFull(messages, {
                        ...options,
                        tools: undefined,
                        tool_choice: undefined,
                        aiConfig: {
                            baseUrl: candidate.baseUrl,
                            apiKey: candidate.apiKey,
                            model: candidate.model,
                        },
                        allowServerFallback: Boolean(candidate.isServerFallback),
                    });
                    if (typeof options.onCandidateSuccess === 'function') {
                        await Promise.resolve(options.onCandidateSuccess(candidate)).catch(() => {});
                    }
                    return {
                        ...retryWithoutTools,
                        used_provider: {
                            id: candidate.id || null,
                            provider_id: candidate.providerId || 'custom',
                            label: candidate.label || candidate.providerId || 'AI Provider',
                            model: candidate.model || retryWithoutTools.model,
                            is_server_fallback: Boolean(candidate.isServerFallback),
                        },
                        fallback_attempts: attempts,
                        tools_degraded: true,
                    };
                } catch {
                    // lanjutkan ke kandidat fallback berikutnya
                }
            }

            // Jika model teks menolak input gambar multimodal, turunkan ke konten teks lalu coba ulang sekali.
            const hasMultimodal = messages.some((m) => Array.isArray(m?.content));
            const isVisionUnsupported = upstreamStatus === 400
                && hasMultimodal
                && /(image|vision|multimodal|content|array|string)/i.test(errText);

            if (isVisionUnsupported) {
                const { degraded, changed } = stripMultimodalContent(messages);
                if (changed) {
                    try {
                        const retryTextOnly = await chatCompletionFull(degraded, {
                            ...options,
                            aiConfig: {
                                baseUrl: candidate.baseUrl,
                                apiKey: candidate.apiKey,
                                model: candidate.model,
                            },
                            allowServerFallback: Boolean(candidate.isServerFallback),
                        });
                        if (typeof options.onCandidateSuccess === 'function') {
                            await Promise.resolve(options.onCandidateSuccess(candidate)).catch(() => {});
                        }
                        return {
                            ...retryTextOnly,
                            used_provider: {
                                id: candidate.id || null,
                                provider_id: candidate.providerId || 'custom',
                                label: candidate.label || candidate.providerId || 'AI Provider',
                                model: candidate.model || retryTextOnly.model,
                                is_server_fallback: Boolean(candidate.isServerFallback),
                            },
                            fallback_attempts: attempts,
                            vision_degraded: true,
                        };
                    } catch {
                        // lanjutkan ke kandidat fallback berikutnya
                    }
                }
            }
        }
    }

    if (attempts.length === 1 && lastError instanceof AppError) {
        throw lastError;
    }

    const summary = attempts.map((a) => `${a.label} (${a.status})`).join(' -> ');
    throw new AppError(
        `Semua provider AI gagal merespons (${summary}). Periksa kuota atau API Key di Pengaturan AI.`,
        lastError?.statusCode === 400 ? 400 : 502
    );
}

export async function chatCompletion(messages, options = {}) {
    const res = await chatCompletionFull(messages, options);
    return res.content;
}

export async function chatCompletionJSON(messages, options = {}) {
    let raw;
    if (Array.isArray(options.aiConfig?.candidates) && options.aiConfig.candidates.length > 0) {
        const res = await chatCompletionWithFallback(messages, options.aiConfig.candidates, options);
        raw = res.content;
    } else {
        raw = await chatCompletion(messages, options);
    }

    try {
        const jsonMatch = raw.match(/```json\s*([\s\S]*?)```/) || raw.match(/\{[\s\S]*\}/);
        const jsonStr = jsonMatch ? (jsonMatch[1] || jsonMatch[0]) : raw;
        return JSON.parse(jsonStr.trim());
    } catch {
        logger.warn({ rawLength: raw.length }, 'Failed to parse AI response as JSON, returning raw');
        return { raw };
    }
}
