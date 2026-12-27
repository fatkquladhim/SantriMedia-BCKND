/**
 * AI Chat Attachment Service
 * - Mengunggah lampiran file untuk Kang Ahmad AI ke Supabase Storage (`ai-attachments`).
 * - Masa aktif tetap 14 hari (2 minggu) sejak file diunggah (`expires_at = created_at + 14 hari`).
 * - Pembersihan otomatis 2 lapis: filter `expires_at > now()` + cron harian `pruneExpired()`.
 */
import crypto from 'node:crypto';
import ExcelJS from 'exceljs';
import { supabaseAdmin } from '../../config/supabase.js';
import { AppError, NotFoundError } from '../../shared/errors.js';
import { sanitizeForPrompt } from '../../shared/sanitize.js';
import { logger } from '../../shared/logger.js';
import { hasValidMagicBytes } from '../upload/upload.controller.js';

export const AI_ATTACHMENT_BUCKET = 'ai-attachments';
export const AI_ATTACHMENT_RETENTION_DAYS = 14;
export const AI_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;
const RETENTION_MS = AI_ATTACHMENT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
const MAX_EXTRACTED_CHARS = 6000;

let bucketVerified = false;

export const AI_ATTACHMENT_MIME_BY_EXT = {
    png: ['image/png'],
    jpg: ['image/jpeg', 'image/jpg'],
    jpeg: ['image/jpeg', 'image/jpg'],
    webp: ['image/webp'],
    gif: ['image/gif'],
    txt: ['text/plain'],
    md: ['text/markdown', 'text/plain'],
    csv: ['text/csv', 'application/csv', 'text/plain', 'application/vnd.ms-excel'],
    json: ['application/json', 'text/json', 'text/plain'],
    pdf: ['application/pdf'],
    docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
};

const TEXT_EXTENSIONS = new Set(['txt', 'md', 'csv', 'json']);
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif']);

export function isValidAiAttachmentFile(file) {
    if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) return false;
    if (file.buffer.length > AI_ATTACHMENT_MAX_BYTES) return false;
    const ext = String(file.originalname || '').split('.').pop()?.toLowerCase();
    if (!ext || !AI_ATTACHMENT_MIME_BY_EXT[ext]) return false;
    const mime = String(file.mimetype || '').toLowerCase();
    if (!AI_ATTACHMENT_MIME_BY_EXT[ext].includes(mime)) return false;

    if (TEXT_EXTENSIONS.has(ext)) {
        // Tolak file biner yang menyamar sebagai teks
        return !file.buffer.subarray(0, 512).includes(0x00);
    }
    return hasValidMagicBytes(ext, file.buffer);
}

export function isImageMime(mimeType) {
    return String(mimeType || '').toLowerCase().startsWith('image/');
}

function sanitizeFileName(raw) {
    const clean = String(raw || 'lampiran')
        .replace(/[\r\n\t<>:"/\\|?*]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return clean.slice(0, 120) || 'lampiran';
}

async function extractTextContext(ext, buffer) {
    try {
        if (TEXT_EXTENSIONS.has(ext)) {
            return sanitizeForPrompt(buffer.toString('utf8'), MAX_EXTRACTED_CHARS).trim() || null;
        }
        if (ext === 'xlsx') {
            const workbook = new ExcelJS.Workbook();
            await workbook.xlsx.load(buffer);
            const lines = [];
            for (const sheet of workbook.worksheets.slice(0, 3)) {
                lines.push(`[Sheet: ${sheet.name}]`);
                let rowCount = 0;
                sheet.eachRow((row) => {
                    if (rowCount >= 40) return;
                    const vals = row.values
                        .slice(1)
                        .map((v) => (v && typeof v === 'object' && 'text' in v ? v.text : v))
                        .map((v) => (v === null || v === undefined ? '' : String(v).trim()));
                    if (vals.some(Boolean)) {
                        lines.push(vals.join(' | '));
                        rowCount += 1;
                    }
                });
            }
            return sanitizeForPrompt(lines.join('\n'), MAX_EXTRACTED_CHARS).trim() || null;
        }
    } catch (err) {
        logger.warn({ ext, msg: err?.message }, 'Failed to extract text preview from AI attachment');
    }
    // shortcut: PDF/DOCX text extraction skipped to avoid adding heavy native parsers; upgrade with pdf-parse/mammoth if users ask for deep PDF/Word reading
    return null;
}

async function ensureAiAttachmentBucket() {
    if (bucketVerified) return;
    const { data: buckets, error } = await supabaseAdmin.storage.listBuckets();
    if (error) throw error;
    const exists = buckets?.find((b) => b.name === AI_ATTACHMENT_BUCKET);
    if (!exists) {
        const { error: createErr } = await supabaseAdmin.storage.createBucket(AI_ATTACHMENT_BUCKET, { public: true });
        if (createErr) throw createErr;
    } else if (!exists.public) {
        const { error: updErr } = await supabaseAdmin.storage.updateBucket(AI_ATTACHMENT_BUCKET, { public: true });
        if (updErr) throw updErr;
    }
    bucketVerified = true;
}

export class AiAttachmentService {
    async uploadAttachment(userId, file) {
        if (!file) {
            throw new AppError('Tidak ada file yang diunggah.', 400);
        }
        if (!isValidAiAttachmentFile(file)) {
            throw new AppError(
                'Format file tidak didukung atau isi file tidak valid. Gunakan gambar (PNG, JPG, WEBP, GIF), PDF, DOCX, XLSX, TXT, MD, CSV, atau JSON (maks. 5 MB).',
                400
            );
        }

        const ext = String(file.originalname || '').split('.').pop().toLowerCase();
        const safeName = sanitizeFileName(file.originalname);
        const token = crypto.randomBytes(6).toString('hex');
        const storagePath = `ai/${userId}/${Date.now()}-${token}.${ext}`;

        await ensureAiAttachmentBucket();

        const { error: uploadErr } = await supabaseAdmin.storage
            .from(AI_ATTACHMENT_BUCKET)
            .upload(storagePath, file.buffer, {
                contentType: file.mimetype,
                upsert: false,
            });
        if (uploadErr) throw uploadErr;

        const { data: publicData } = supabaseAdmin.storage
            .from(AI_ATTACHMENT_BUCKET)
            .getPublicUrl(storagePath);

        const extractedText = IMAGE_EXTENSIONS.has(ext) ? null : await extractTextContext(ext, file.buffer);
        const now = Date.now();
        const createdIso = new Date(now).toISOString();
        const expiresIso = new Date(now + RETENTION_MS).toISOString();

        const { data, error: insertErr } = await supabaseAdmin
            .from('ai_attachments')
            .insert({
                user_id: userId,
                file_name: safeName,
                mime_type: file.mimetype,
                size_bytes: file.size || file.buffer.length,
                storage_path: storagePath,
                public_url: publicData.publicUrl,
                extracted_text: extractedText,
                created_at: createdIso,
                expires_at: expiresIso,
            })
            .select('id, file_name, mime_type, size_bytes, public_url, extracted_text, created_at, expires_at')
            .single();

        if (insertErr) {
            await supabaseAdmin.storage.from(AI_ATTACHMENT_BUCKET).remove([storagePath]).catch(() => {});
            throw insertErr;
        }

        return {
            id: data.id,
            file_name: data.file_name,
            mime_type: data.mime_type,
            size_bytes: data.size_bytes,
            url: data.public_url,
            is_image: isImageMime(data.mime_type),
            has_text_context: Boolean(data.extracted_text),
            created_at: data.created_at,
            expires_at: data.expires_at,
            retention_days: AI_ATTACHMENT_RETENTION_DAYS,
        };
    }

    async deleteAttachment(userId, attachmentId) {
        const { data, error } = await supabaseAdmin
            .from('ai_attachments')
            .delete()
            .eq('id', attachmentId)
            .eq('user_id', userId)
            .select('id, storage_path')
            .maybeSingle();
        if (error) throw error;
        if (!data) throw new NotFoundError('Lampiran AI');

        if (data.storage_path) {
            await supabaseAdmin.storage.from(AI_ATTACHMENT_BUCKET).remove([data.storage_path]).catch(() => {});
        }
        return true;
    }

    async getOwnedActiveAttachments(userId, attachmentIds = []) {
        const cleanIds = Array.from(new Set((attachmentIds || []).filter(Boolean))).slice(0, 3);
        if (cleanIds.length === 0) return [];

        const nowIso = new Date().toISOString();
        const { data, error } = await supabaseAdmin
            .from('ai_attachments')
            .select('id, file_name, mime_type, size_bytes, storage_path, public_url, extracted_text, created_at, expires_at')
            .eq('user_id', userId)
            .in('id', cleanIds)
            .gt('expires_at', nowIso);
        if (error) throw error;
        return data || [];
    }

    async bindToConversation(userId, attachmentIds, conversationId) {
        if (!conversationId || !Array.isArray(attachmentIds) || attachmentIds.length === 0) return;
        await supabaseAdmin
            .from('ai_attachments')
            .update({ conversation_id: conversationId })
            .eq('user_id', userId)
            .in('id', attachmentIds)
            .is('conversation_id', null);
    }

    async downloadAsDataUri(attachment) {
        if (!isImageMime(attachment?.mime_type) || !attachment?.storage_path) return null;
        if (Number(attachment.size_bytes || 0) > 4 * 1024 * 1024) return null;
        try {
            const { data, error } = await supabaseAdmin.storage
                .from(AI_ATTACHMENT_BUCKET)
                .download(attachment.storage_path);
            if (error || !data) return null;
            const buf = Buffer.from(await data.arrayBuffer());
            return `data:${attachment.mime_type};base64,${buf.toString('base64')}`;
        } catch (err) {
            logger.warn({ id: attachment.id, msg: err?.message }, 'Failed to read AI image attachment for vision');
            return null;
        }
    }

    async pruneExpired() {
        const nowIso = new Date().toISOString();
        const { data: rows, error } = await supabaseAdmin
            .from('ai_attachments')
            .select('id, storage_path')
            .lte('expires_at', nowIso)
            .limit(500);
        if (error) throw error;
        if (!rows || rows.length === 0) return { deleted: 0 };

        const paths = rows.map((r) => r.storage_path).filter(Boolean);
        const ids = rows.map((r) => r.id);

        if (paths.length > 0) {
            const { error: rmErr } = await supabaseAdmin.storage.from(AI_ATTACHMENT_BUCKET).remove(paths);
            if (rmErr) logger.warn({ err: rmErr, count: paths.length }, 'Failed to remove expired AI attachment files');
        }

        const { error: delErr } = await supabaseAdmin
            .from('ai_attachments')
            .delete()
            .in('id', ids);
        if (delErr) throw delErr;

        logger.info({ deleted: ids.length, retentionDays: AI_ATTACHMENT_RETENTION_DAYS }, 'Pruned expired AI attachments');
        return { deleted: ids.length };
    }
}
