import { supabaseAdmin } from '../../config/supabase.js';
import { ApiResponse } from '../../shared/apiResponse.js';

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

function hasAllowedFileType(file, mimeTypesByExtension) {
    const extension = file.originalname.split('.').pop()?.toLowerCase();
    return Boolean(extension && mimeTypesByExtension[extension]?.includes(file.mimetype));
}

function ensureBucket(bucketName) {
    return supabaseAdmin.storage.listBuckets().then(({ data: buckets, error }) => {
        if (error) throw error;
        const exists = buckets?.find(b => b.name === bucketName);
        if (!exists) {
            return supabaseAdmin.storage.createBucket(bucketName, { public: true }).then(({ error: createError }) => {
                if (createError) throw createError;
            });
        }
        return Promise.resolve(null);
    });
}

export const uploadAvatar = async (req, res, next) => {
    try {
        console.log('--- Memulai Proses Upload Avatar ---');
        if (!req.file) {
            console.error('Upload Error: File tidak ditemukan di request');
            return res.status(400).json({ success: false, message: 'Tidak ada file yang diunggah' });
        }

        const file = req.file;
        if (!hasAllowedFileType(file, IMAGE_MIME_BY_EXTENSION)) {
            return res.status(400).json({ success: false, message: 'Tipe avatar tidak didukung. Gunakan PNG, JPG, WEBP, atau GIF.' });
        }
        const fileExt = file.originalname.split('.').pop().toLowerCase();
        const fileName = `${req.user.id}-${Date.now()}.${fileExt}`;

        await ensureBucket('avatars');

        console.log(`Mengupload file: ${fileName} ke bucket: avatars...`);
        const { error } = await supabaseAdmin.storage
            .from('avatars')
            .upload(fileName, file.buffer, {
                contentType: file.mimetype,
                upsert: true
            });

        if (error) {
            console.error('DETIL ERROR SUPABASE STORAGE:', JSON.stringify(error, null, 2));
            throw error;
        }

        const { data: publicData } = supabaseAdmin.storage
            .from('avatars')
            .getPublicUrl(fileName);

        console.log('Upload Berhasil! URL:', publicData.publicUrl);
        return ApiResponse.success(res, { url: publicData.publicUrl }, 'Foto berhasil diunggah');
    } catch (err) {
        console.error('CATALOG ERROR:', err);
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
            return res.status(400).json({ success: false, message: `Tipe file tidak didukung. Gunakan PNG, JPG, WEBP, GIF dengan MIME yang sesuai. (mime=${file.mimetype}, ext=.${ext})` });
        }

        const fileName = `alat-${req.user.id}-${Date.now()}.${ext}`;
        await ensureBucket('alat-images');

        const { error } = await supabaseAdmin.storage
            .from('alat-images')
            .upload(fileName, file.buffer, {
                contentType: file.mimetype,
                upsert: true
            });

        if (error) {
            console.error('Alat image upload error:', JSON.stringify(error, null, 2));
            throw error;
        }

        const { data: publicData } = supabaseAdmin.storage
            .from('alat-images')
            .getPublicUrl(fileName);

        return ApiResponse.success(res, { url: publicData.publicUrl }, 'Gambar alat berhasil diunggah');
    } catch (err) {
        console.error('Alat image upload error:', err);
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
            return res.status(400).json({ success: false, message: `Tipe file tidak didukung atau MIME tidak cocok. Gunakan PDF, IMG, DOC, ZIP, atau Excel. (mime=${file.mimetype}, ext=.${ext})` });
        }

        const fileName = `evidence-${req.user.id}-${Date.now()}.${ext}`;

        await ensureBucket('evidence');

        const { error } = await supabaseAdmin.storage
            .from('evidence')
            .upload(fileName, file.buffer, {
                contentType: file.mimetype,
                upsert: true
            });

        if (error) {
            console.error('Evidence upload error:', JSON.stringify(error, null, 2));
            throw error;
        }

        const { data: publicData } = supabaseAdmin.storage
            .from('evidence')
            .getPublicUrl(fileName);

        return ApiResponse.success(res, { url: publicData.publicUrl }, 'Bukti berhasil diunggah');
    } catch (err) {
        console.error('Evidence upload error:', err);
        next(err);
    }
};
