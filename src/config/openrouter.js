import dns from 'node:dns/promises';
import net from 'node:net';
import { env } from './environment.js';
import { AppError } from '../shared/errors.js';
import { logger } from '../shared/logger.js';

const DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';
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

export async function chatCompletion(messages, options = {}) {
    const aiConfig = options.aiConfig || {};
    const userKey = String(aiConfig.apiKey || '').trim();
    const usingServerKey = !userKey && Boolean(options.allowServerFallback) && hasServerAiKey();
    const apiKey = userKey || (usingServerKey ? String(env.openRouter.apiKey).trim() : '');
    if (!apiKey) {
        throw new AppError('API Key AI belum dikonfigurasi. Buka Pengaturan AI untuk memasukkan API Key Anda, atau minta Admin mengisi OPENROUTER_API_KEY di server.', 400);
    }

    // Kunci server HANYA boleh dikirim ke endpoint resmi OpenRouter (anti kebocoran kunci ke host pihak ketiga).
    const rawBaseUrl = usingServerKey ? DEFAULT_BASE_URL : (aiConfig.baseUrl || DEFAULT_BASE_URL);
    const baseUrl = await assertPublicAiHost(rawBaseUrl);
    const model = String(aiConfig.model || options.model || env.openRouter.model).trim();

    try {
        const response = await fetch(`${baseUrl}/chat/completions`, {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(20000),
            headers: {
                'Authorization': `Bearer ${apiKey}`,
                'HTTP-Referer': env.openRouter.appUrl,
                'X-Title': env.openRouter.appName,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                model,
                messages,
                temperature: options.temperature ?? 0.7,
                max_tokens: options.max_tokens ?? 1024,
                stream: false,
            }),
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({}));
            const upstreamMsg = errorData?.error?.message || response.statusText;
            if (response.status === 400 && /(decisions model|cannot be used with the chat\/completions|not a chat model)/i.test(String(upstreamMsg))) {
                throw new AppError(
                    `Model "${model}" bukan model chat (/chat/completions). Gunakan model chat seperti "openrouter/free" atau "google/gemini-2.0-flash-001", atau tekan "Muat Model" untuk memilih model yang kompatibel.`,
                    400
                );
            }
            throw new AppError(
                `Endpoint AI error ${response.status}: ${upstreamMsg}`,
                response.status >= 400 && response.status < 500 ? 400 : 502
            );
        }

        const data = await readJsonWithCap(response);
        return data.choices?.[0]?.message?.content || '';
    } catch (error) {
        logger.error({ message: error?.message, baseUrl, model }, 'AI BYOK chat completion failed');
        throw error;
    }
}

export async function chatCompletionJSON(messages, options = {}) {
    const raw = await chatCompletion(messages, options);

    try {
        const jsonMatch = raw.match(/```json\s*([\s\S]*?)```/) || raw.match(/\{[\s\S]*\}/);
        const jsonStr = jsonMatch ? (jsonMatch[1] || jsonMatch[0]) : raw;
        return JSON.parse(jsonStr.trim());
    } catch {
        logger.warn({ rawLength: raw.length }, 'Failed to parse AI response as JSON, returning raw');
        return { raw };
    }
}
