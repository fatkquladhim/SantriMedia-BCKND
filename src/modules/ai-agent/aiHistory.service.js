/**
 * AI Conversation History Service
 * - Menyimpan riwayat percakapan per user di Supabase (`ai_conversations` & `ai_messages`).
 * - Masa aktif tetap 30 hari sejak percakapan PERTAMA KALI dibuat (`expires_at = created_at + 30 hari`).
 * - Pembersihan otomatis 2 lapis: filter `expires_at > now()` saat query + cron harian `pruneExpired()`.
 */
import { supabaseAdmin } from '../../config/supabase.js';
import { NotFoundError } from '../../shared/errors.js';
import { logger } from '../../shared/logger.js';

export const AI_HISTORY_RETENTION_DAYS = 30;
const RETENTION_MS = AI_HISTORY_RETENTION_DAYS * 24 * 60 * 60 * 1000;

export function buildConversationTitle(firstMessage) {
    const clean = String(firstMessage || '')
        .replace(/\s+/g, ' ')
        .trim();
    if (!clean) return 'Percakapan Baru';
    return clean.length > 70 ? `${clean.slice(0, 67)}...` : clean;
}

export class AiHistoryService {
    async listConversations(userId, { limit = 30 } = {}) {
        const nowIso = new Date().toISOString();
        const safeLimit = Math.min(Math.max(Number(limit) || 30, 1), 60);
        const { data, error } = await supabaseAdmin
            .from('ai_conversations')
            .select('id, title, last_message_at, created_at, expires_at')
            .eq('user_id', userId)
            .gt('expires_at', nowIso)
            .order('last_message_at', { ascending: false })
            .limit(safeLimit);
        if (error) throw error;
        return data || [];
    }

    async getConversation(userId, conversationId) {
        const nowIso = new Date().toISOString();
        const { data: conv, error: convErr } = await supabaseAdmin
            .from('ai_conversations')
            .select('id, title, last_message_at, created_at, expires_at')
            .eq('id', conversationId)
            .eq('user_id', userId)
            .gt('expires_at', nowIso)
            .maybeSingle();
        if (convErr) throw convErr;
        if (!conv) throw new NotFoundError('Percakapan AI');

        const [{ data: messages, error: msgErr }, { data: actions, error: actErr }] = await Promise.all([
            supabaseAdmin
                .from('ai_messages')
                .select('id, role, content, metadata, created_at')
                .eq('conversation_id', conversationId)
                .eq('user_id', userId)
                .order('created_at', { ascending: true })
                .limit(200),
            supabaseAdmin
                .from('ai_pending_actions')
                .select('id, tool_name, summary, arguments, status, result, expires_at, created_at, resolved_at')
                .eq('conversation_id', conversationId)
                .eq('user_id', userId)
                .order('created_at', { ascending: true })
                .limit(50),
        ]);

        if (msgErr) throw msgErr;
        if (actErr) throw actErr;

        return {
            ...conv,
            messages: messages || [],
            actions: actions || [],
        };
    }

    async createConversation(userId, firstMessage = '') {
        const now = Date.now();
        const nowIso = new Date(now).toISOString();
        // Masa retensi 30 hari dihitung tetap sejak percakapan pertama kali dibuat.
        const expiresIso = new Date(now + RETENTION_MS).toISOString();
        const title = buildConversationTitle(firstMessage);

        const { data, error } = await supabaseAdmin
            .from('ai_conversations')
            .insert({
                user_id: userId,
                title,
                last_message_at: nowIso,
                created_at: nowIso,
                updated_at: nowIso,
                expires_at: expiresIso,
            })
            .select('id, title, last_message_at, created_at, expires_at')
            .single();
        if (error) throw error;
        return data;
    }

    async ensureActiveConversation(userId, conversationId, firstMessage = '') {
        if (!conversationId) {
            return this.createConversation(userId, firstMessage);
        }
        const nowIso = new Date().toISOString();
        const { data, error } = await supabaseAdmin
            .from('ai_conversations')
            .select('id, title, last_message_at, created_at, expires_at')
            .eq('id', conversationId)
            .eq('user_id', userId)
            .gt('expires_at', nowIso)
            .maybeSingle();
        if (error) throw error;
        if (!data) {
            return this.createConversation(userId, firstMessage);
        }
        return data;
    }

    async getRecentMessagesForContext(userId, conversationId, limit = 10) {
        if (!conversationId) return [];
        const { data, error } = await supabaseAdmin
            .from('ai_messages')
            .select('role, content')
            .eq('conversation_id', conversationId)
            .eq('user_id', userId)
            .in('role', ['user', 'assistant'])
            .order('created_at', { ascending: false })
            .limit(limit);
        if (error) throw error;
        return (data || []).reverse();
    }

    async appendMessages(userId, conversationId, entries) {
        if (!Array.isArray(entries) || entries.length === 0) return [];
        const nowMs = Date.now();
        const rows = entries.map((entry, idx) => ({
            conversation_id: conversationId,
            user_id: userId,
            role: entry.role,
            content: String(entry.content || ''),
            metadata: entry.metadata && typeof entry.metadata === 'object' ? entry.metadata : {},
            // Tambah 1ms per item supaya urutan user -> assistant deterministik.
            created_at: new Date(nowMs + idx).toISOString(),
        }));

        const { data, error } = await supabaseAdmin
            .from('ai_messages')
            .insert(rows)
            .select('id, role, content, metadata, created_at');
        if (error) throw error;

        // Perbarui last_message_at & updated_at TANPA mengubah expires_at (fixed 30 hari dari pembuatan awal).
        const lastIso = new Date(nowMs + rows.length).toISOString();
        await supabaseAdmin
            .from('ai_conversations')
            .update({ last_message_at: lastIso, updated_at: lastIso })
            .eq('id', conversationId)
            .eq('user_id', userId);

        return data || [];
    }

    async deleteConversation(userId, conversationId) {
        const { data, error } = await supabaseAdmin
            .from('ai_conversations')
            .delete()
            .eq('id', conversationId)
            .eq('user_id', userId)
            .select('id')
            .maybeSingle();
        if (error) throw error;
        if (!data) throw new NotFoundError('Percakapan AI');
        return true;
    }

    async clearAllConversations(userId) {
        const { error } = await supabaseAdmin
            .from('ai_conversations')
            .delete()
            .eq('user_id', userId);
        if (error) throw error;
        return true;
    }

    /**
     * Hapus permanen seluruh percakapan AI yang sudah melewati `expires_at` (30 hari dari pembuatan)
     * dan bersihkan pending actions yang sudah kedaluwarsa. Dipanggil oleh cron harian.
     */
    async pruneExpired() {
        const nowIso = new Date().toISOString();
        const [{ data: deletedConvs, error: convErr }, { data: expiredActs, error: actErr }] = await Promise.all([
            supabaseAdmin
                .from('ai_conversations')
                .delete()
                .lte('expires_at', nowIso)
                .select('id'),
            supabaseAdmin
                .from('ai_pending_actions')
                .update({ status: 'expired', resolved_at: nowIso })
                .eq('status', 'pending')
                .lte('expires_at', nowIso)
                .select('id'),
        ]);

        if (convErr) throw convErr;
        if (actErr) throw actErr;

        const conversationsDeleted = deletedConvs?.length || 0;
        const actionsExpired = expiredActs?.length || 0;
        if (conversationsDeleted > 0 || actionsExpired > 0) {
            logger.info({ conversationsDeleted, actionsExpired }, 'Pruned expired AI conversations and pending actions');
        }
        return { conversationsDeleted, actionsExpired };
    }
}
