import { AgendasService } from './agendas.service.js';
import { ForbiddenError } from '../../shared/errors.js';

const agendasService = new AgendasService();

function getKetuaDivisionId(user) {
    const permTarget = (user?.permissions || []).find(
        (p) => p.permission === 'ketua_divisi' && p.target_id
    )?.target_id;
    return permTarget || user?.divisi_id || null;
}

export const list = async (req, res, next) => {
    try {
        const isAdmin = req.user.base_role === 'admin';
        const result = await agendasService.list({
            from: req.query.from,
            to: req.query.to,
            divisiId: getKetuaDivisionId(req.user),
            isAdmin,
        });
        res.json({ success: true, data: result.data, pagination: { total: result.total } });
    } catch (err) {
        next(err);
    }
};

export const create = async (req, res, next) => {
    try {
        const isAdmin = req.user.base_role === 'admin';
        let targetDivisiId = req.body.divisi_id || null;

        if (!isAdmin) {
            const scopedDiv = getKetuaDivisionId(req.user);
            if (!scopedDiv) {
                throw new ForbiddenError('Anda belum tergabung di divisi mana pun untuk membuat agenda.');
            }
            if (targetDivisiId && targetDivisiId !== scopedDiv) {
                throw new ForbiddenError('Ketua divisi hanya dapat membuat agenda untuk divisinya sendiri.');
            }
            // Ketua divisi selalu membuat agenda khusus divisinya (bukan global pesantren).
            targetDivisiId = scopedDiv;
        }

        const agenda = await agendasService.create(
            {
                judul: req.body.judul,
                kategori: req.body.kategori,
                deskripsi: req.body.deskripsi,
                lokasi: req.body.lokasi,
                mulai_at: req.body.mulai_at,
                selesai_at: req.body.selesai_at ?? null,
                divisi_id: targetDivisiId,
            },
            req.user,
            { notifyMembers: Boolean(req.body.notify_members) }
        );

        res.status(201).json({ success: true, data: agenda });
    } catch (err) {
        next(err);
    }
};

export const update = async (req, res, next) => {
    try {
        const isAdmin = req.user.base_role === 'admin';
        const existing = await agendasService.getById(req.params.id);

        if (!isAdmin) {
            const scopedDiv = getKetuaDivisionId(req.user);
            if (!existing.divisi_id || existing.divisi_id !== scopedDiv) {
                throw new ForbiddenError('Anda hanya dapat mengubah agenda milik divisi Anda sendiri.');
            }
        }

        const nextDivisiId = isAdmin
            ? (req.body.divisi_id !== undefined ? req.body.divisi_id : undefined)
            : getKetuaDivisionId(req.user);

        const updated = await agendasService.update(req.params.id, {
            judul: req.body.judul,
            kategori: req.body.kategori,
            deskripsi: req.body.deskripsi,
            lokasi: req.body.lokasi,
            mulai_at: req.body.mulai_at,
            selesai_at: req.body.selesai_at,
            divisi_id: nextDivisiId,
        });

        res.json({ success: true, data: updated });
    } catch (err) {
        next(err);
    }
};

export const remove = async (req, res, next) => {
    try {
        const isAdmin = req.user.base_role === 'admin';
        const existing = await agendasService.getById(req.params.id);

        if (!isAdmin) {
            const scopedDiv = getKetuaDivisionId(req.user);
            if (!existing.divisi_id || existing.divisi_id !== scopedDiv) {
                throw new ForbiddenError('Anda hanya dapat menghapus agenda milik divisi Anda sendiri.');
            }
        }

        await agendasService.remove(req.params.id);
        res.json({ success: true, message: 'Agenda berhasil dihapus.' });
    } catch (err) {
        next(err);
    }
};
