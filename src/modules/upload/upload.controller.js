import crypto from 'node:crypto';
import { supabaseAdmin } from '../../config/supabase.js';
import { ApiResponse } from '../../shared/apiResponse.js';
import { canViewTask } from '../tasks/taskAccess.js';

const verifiedBuckets = new Set();

const IMAGE_MIME_BY_EXTENSION = {
    png: ['image/png'],
    jpg: ['image/jpeg', 'image/jpg'],
    jpeg: ['image/jpeg', 'image/jpg'],
    webp: ['image/webp'],
    gif: ['image/gif'],
};

const EVIDENCE_MIME_BY_EXTENSION = {
    ...IMAGE_MIME_BY_EXTENSION,
    pdf: ['application/pdf'],
    doc: ['application/msword'],
    docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    xls: ['application/vnd.ms-excel'],
    xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ppt: ['application/vnd.ms-powerpoint'],
    pptx: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    zip: ['application/zip', 'application/x-zip-compressed'],
    rar: ['application/vnd.rar', 'application/x-rar-compressed'],
    '7z': ['application/x-7z-compressed'],
    txt: ['text/plain'],
    rtf: ['application/rtf', 'text/rtf'],
    odt: ['application/vnd.oasis.opendocument.text'],
    ods: ['application/vnd.oasis.opendocument.spreadsheet'],
};

function startsWith(buf, bytes, offset = 0) {
    if (!Buffer.isBuffer(buf) || buf.length < offset + bytes.length) return false;
    return bytes.every((b, i) => buf[offset + i] === b);
}

export function hasValidMagicBytes(extension, buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) return false;
    switch (extension) {
        case 'png': return startsWith(buffer, [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
        case 'jpg':
        case 'jpeg': return startsWith(buffer, [0xFF, 0xD8, 0xFF]);
        case 'gif': return startsWith(buffer, [0x47, 0x49, 0x46, 0x38]);
        case 'webp': return startsWith(buffer, [0x52, 0x49, 0x46, 0x46]) && startsWith(buffer, [0x57, 0x45, 0x42, 0x50], 8);
        case 'pdf': return startsWith(buffer, [0x25, 0x50, 0x44, 0x46]);
        case 'zip':
        case 'docx':
        case 'xlsx':
        case 'pptx':
        case 'odt':
        case 'ods': return startsWith(buffer, [0x50, 0x4B, 0x03, 0x04]) || startsWith(buffer, [0x50, 0x4B, 0x05, 0x06]);
        case 'doc':
        case 'xls':
        case 'ppt': return startsWith(buffer, [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]);
        case 'rar': return startsWith(buffer, [0x52, 0x61, 0x72, 0x21, 0x1A, 0x07]);
        case '7z': return startsWith(buffer, [0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C]);
        case 'rtf': return startsWith(buffer, [0x7B, 0x5C, 0x72, 0x74, 0x66]);
        case 'txt': return !buffer.subarray(0, 512).includes(0x00);
        default: return false;
    }
}

export function hasAllowedFileType(file, mimeTypesByExtension) {
    const extension = file?.originalname?.split('.').pop()?.toLowerCase();
    if (!extension || !mimeTypesByExtension[extension]?.includes(file.mimetype)) return false;
    return hasValidMagicBytes(extension, file.buffer);
}

async function ensureBucket(bucketName, isPublic = true) {
    const cacheKey = `${bucketName}:${isPublic}`;
    if (verifiedBuckets.has(cacheKey)) return null;

    const { data: buckets, error } = await supabaseAdmin.storage.listBuckets();
    if (error) throw error;
    const exists = buckets?.find(b => b.name === bucketName);
    if (!exists) {
        const { error: createError } = await supabaseAdmin.storage.createBucket(bucketName, { public: isPublic });
        if (createError) throw createError;
    } else if (exists.public !== isPublic) {
        const { error: updateError } = await supabaseAdmin.storage.updateBucket(bucketName, { public: isPublic });
        if (updateError) throw updateError;
    }
    verifiedBuckets.add(cacheKey);
    return null;
}

export const uploadAvatar = async (req, res, next) => {
    try {
        if (!req.file) {
            return res.status(400).json({ success: false, message: 'Tidak ada file yang diunggah' });
        }

        const file = req.file;
        if (!hasAllowedFileType(file, IMAGE_MIME_BY_EXTENSION)) {
            return res.status(400).json({ success: false, message: 'Tipe avatar tidak didukung atau isi file tidak valid. Gunakan PNG, JPG, WEBP, atau GIF asli.' });
        }
        const fileExt = file.originalname.split('.').pop().toLowerCase();
        const fileName = `${req.user.id}-${Date.now()}.${fileExt}`;

        await ensureBucket('avatars', true);

        const { error } = await supabaseAdmin.storage
            .from('avatars')
            .upload(fileName, file.buffer, {
                contentType: file.mimetype,
                upsert: true,
            });

        if (error) throw error;

        const { data: publicData } = supabaseAdmin.storage
            .from('avatars')
            .getPublicUrl(fileName);

        return ApiResponse.success(res, { url: publicData.publicUrl }, 'Foto berhasil diunggah');
    } catch (err) {
        next(err);
    }
};

export const uploadAlatImage = async (req, res, next) => {
    try {
        if (!req.file) {
            return res.status(400).json({ success: false, message: 'Tidak ada file yang diunggah' });
        }

        const file = req.file;
        const ext = (file.originalname.split('.').pop() || '').toLowerCase();

        if (!hasAllowedFileType(file, IMAGE_MIME_BY_EXTENSION)) {
            return res.status(400).json({ success: false, message: `Tipe file tidak didukung atau isi file tidak valid. Gunakan PNG, JPG, WEBP, GIF asli. (mime=${file.mimetype}, ext=.${ext})` });
        }

        const fileName = `alat-${req.user.id}-${Date.now()}.${ext}`;
        await ensureBucket('alat-images', true);

        const { error } = await supabaseAdmin.storage
            .from('alat-images')
            .upload(fileName, file.buffer, {
                contentType: file.mimetype,
                upsert: true,
            });

        if (error) throw error;

        const { data: publicData } = supabaseAdmin.storage
            .from('alat-images')
            .getPublicUrl(fileName);

        return ApiResponse.success(res, { url: publicData.publicUrl }, 'Gambar alat berhasil diunggah');
    } catch (err) {
        next(err);
    }
};

export const uploadEvidence = async (req, res, next) => {
    try {
        if (!req.file) {
            return res.status(400).json({ success: false, message: 'Tidak ada file yang diunggah' });
        }

        const file = req.file;
        const ext = (file.originalname.split('.').pop() || '').toLowerCase();

        if (!hasAllowedFileType(file, EVIDENCE_MIME_BY_EXTENSION)) {
            return res.status(400).json({ success: false, message: `Tipe file tidak didukung atau isi file tidak valid. Gunakan PDF, IMG, DOC, ZIP, atau Excel asli. (mime=${file.mimetype}, ext=.${ext})` });
        }

        const token = crypto.randomBytes(8).toString('hex');
        const fileName = `evidence-${req.user.id}-${Date.now()}-${token}.${ext}`;

        await ensureBucket('evidence', true);

        const { error } = await supabaseAdmin.storage
            .from('evidence')
            .upload(fileName, file.buffer, {
                contentType: file.mimetype,
                upsert: true,
            });

        if (error) throw error;

        const { data: publicData } = supabaseAdmin.storage
            .from('evidence')
            .getPublicUrl(fileName);

        return ApiResponse.success(res, { url: publicData.publicUrl }, 'Bukti berhasil diunggah');
    } catch (err) {
        next(err);
    }
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const uploadRevisionImage = async (req, res, next) => {
    try {
        if (!req.file) {
            return res.status(400).json({ success: false, message: 'Tidak ada gambar revisi yang diunggah' });
        }

        const taskId = String(req.body?.task_id || '').trim();
        if (!UUID_REGEX.test(taskId)) {
            return res.status(400).json({ success: false, message: 'task_id wajib berupa UUID yang valid' });
        }

        // Cegah IDOR: pastikan tugas ada dan pengguna berhak mengakses tugas tersebut.
        const { data: task, error: taskError } = await supabaseAdmin
            .from('tasks')
            .select('id, assigned_to, created_by, divisi_id')
            .eq('id', taskId)
            .maybeSingle();
        if (taskError) throw taskError;
        if (!task || !canViewTask(req.user, task)) {
            return res.status(403).json({ success: false, message: 'Anda tidak memiliki akses untuk mengunggah lampiran ke tugas ini.' });
        }

        const file = req.file;
        const ext = (file.originalname.split('.').pop() || '').toLowerCase();
        if (!hasAllowedFileType(file, IMAGE_MIME_BY_EXTENSION)) {
            return res.status(400).json({ success: false, message: 'Format screenshot tidak didukung. Gunakan PNG, JPG, atau WEBP.' });
        }

        const token = crypto.randomBytes(6).toString('hex');
        const storagePath = `revisions/${taskId}/${Date.now()}-${token}.${ext}`;

        await ensureBucket('task-revisions', true);

        const { error } = await supabaseAdmin.storage
            .from('task-revisions')
            .upload(storagePath, file.buffer, {
                contentType: file.mimetype,
                upsert: false,
            });
        if (error) throw error;

        const { data: publicData } = supabaseAdmin.storage
            .from('task-revisions')
            .getPublicUrl(storagePath);

        return ApiResponse.success(
            res,
            { url: publicData.publicUrl, storage_path: storagePath },
            'Screenshot revisi berhasil diunggah'
        );
    } catch (err) {
        next(err);
    }
};
