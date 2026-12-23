import { supabaseAdmin } from '../../config/supabase.js';
import { logger } from '../../shared/logger.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../shared/errors.js';
import { NotificationService } from '../notifications/notifications.service.js';

const notificationService = new NotificationService();

export class IzinService {
    async list({ offset, limit, userId, status, reqUser, isManagement }) {
        let query = supabaseAdmin
            .from('izin_malam')
            .select('*, user:user_id(id, full_name, nomor_induk, avatar_url), approver:approved_by(id, full_name, avatar_url)', { count: 'exact' });
            
        if (userId) query = query.eq('user_id', userId);
        
        if (status) {
            const statusMap = {
                'Disetujui': 'approved',
                'Ditolak': 'rejected',
                'Menunggu': 'pending',
            };
            const mappedStatus = statusMap[status] || status;
            query = query.eq('status', mappedStatus);
        } else if (!userId && reqUser && !isManagement) {
            // Smart status filtering for LIMITED dashboard views only
            // For staf_kantor: show pending for them to approve
            if (reqUser.dynamic_permissions?.includes('staf_kantor')) {
                query = query.eq('status', 'pending');
            }
        }
        
        const { data, count, error } = await query
            .order('created_at', { ascending: false })
            .range(offset, offset + limit - 1);
        if (error) throw error;
        return { data, total: count };
    }

    async create(izinData) {
        const payload = {
            alasan: izinData.alasan,
            tujuan: izinData.tujuan,
            jam_keluar: izinData.jam_keluar,
            estimasi_kembali: izinData.estimasi_kembali,
            user_id: izinData.user_id,
            status: 'pending',
        };
        const { data, error } = await supabaseAdmin.from('izin_malam').insert(payload).select().single();
        if (error) throw error;
        logger.info({ izinId: data.id }, 'Izin malam created');
        return data;
    }

    async approve(id, user, catatan) {
        const userId = user.id;
        const role = user.base_role;
        const perms = user.dynamic_permissions || [];

        if (role !== 'admin' && !perms.includes('staf_kantor')) {
            throw new ForbiddenError('Hanya Staf Kantor atau Admin yang dapat memberikan persetujuan izin.');
        }

        const { data: current } = await supabaseAdmin
            .from('izin_malam')
            .select('status, user_id, estimasi_kembali')
            .eq('id', id)
            .maybeSingle();
        if (!current) throw new NotFoundError('Izin malam');

        if (current.user_id === userId) {
            throw new ForbiddenError('Tidak dapat menyetujui pengajuan izin malam milik sendiri.');
        }

        if (current.status !== 'pending') {
            throw new ConflictError('Hanya izin berstatus "Menunggu" yang dapat disetujui.');
        }

        if (current.estimasi_kembali && new Date(current.estimasi_kembali) < new Date()) {
            await supabaseAdmin
                .from('izin_malam')
                .update({
                    status: 'rejected',
                    catatan_approval: 'Kedaluwarsa otomatis karena melewati estimasi kembali.',
                    updated_at: new Date().toISOString(),
                })
                .eq('id', id)
                .eq('status', 'pending');
            throw new ConflictError('Izin malam sudah melewati estimasi kembali dan otomatis kedaluwarsa.');
        }

        const { data, error } = await supabaseAdmin.from('izin_malam')
            .update({
                status: 'approved',
                approved_by: userId,
                catatan_approval: catatan,
                updated_at: new Date().toISOString(),
            })
            .eq('id', id)
            .eq('status', 'pending')
            .select('*, user:user_id(id, full_name)')
            .maybeSingle();

        if (error) throw error;
        if (!data) {
            throw new ConflictError('Izin malam sudah diproses oleh staf lain.');
        }

        // Notif Final ke Santri
        try {
            await notificationService.create({
                userId: data.user_id,
                title: 'Izin Malam DISETUJUI! 🚀',
                message: `Pihak kantor telah memberikan izin. Selamat berkarya!`,
                type: 'success',
                link: `/dashboard/izin`
            });
        } catch (notifErr) {
            logger.error({ notifErr }, 'Notification failed');
        }

        logger.info({ izinId: id, userId }, 'Izin approved directly (single stage)');
        return data;
    }

    async reject(id, user, catatan) {
        const userId = user.id;
        const role = user.base_role;
        const perms = user.dynamic_permissions || [];

        if (role !== 'admin' && !perms.includes('staf_kantor')) {
            throw new ForbiddenError('Hanya Staf Kantor atau Admin yang dapat menolak izin.');
        }

        const { data: current } = await supabaseAdmin.from('izin_malam').select('status, user_id').eq('id', id).maybeSingle();
        if (!current) throw new NotFoundError('Izin malam');

        if (current.user_id === userId) {
            throw new ForbiddenError('Tidak dapat menolak pengajuan izin malam milik sendiri.');
        }

        if (current.status !== 'pending') {
            throw new ConflictError('Hanya izin berstatus "Menunggu" yang dapat ditolak.');
        }

        const { data, error } = await supabaseAdmin.from('izin_malam')
            .update({
                status: 'rejected',
                approved_by: userId,
                catatan_approval: catatan,
                updated_at: new Date().toISOString(),
            })
            .eq('id', id)
            .eq('status', 'pending')
            .select('*, user:user_id(id, full_name)')
            .maybeSingle();

        if (error) throw error;
        if (!data) {
            throw new ConflictError('Izin malam sudah diproses oleh staf lain.');
        }

        // Notifikasi ke Santri (Alasan penolakan)
        try {
            await notificationService.create({
                userId: data.user_id,
                title: 'Izin Malam Ditolak ❌',
                message: `Mohon maaf, izin Anda ditolak. alasan: ${catatan || 'Tidak disebutkan'}.`,
                type: 'error',
                link: `/dashboard/izin`
            });
        } catch (notifErr) {
            logger.error({ notifErr }, 'Failed to send rejection notification to Student');
        }

        logger.info({ izinId: id, userId }, 'Izin rejected and student notified');
        return data;
    }

    /**
     * Tandai izin malam berstatus 'pending' yang sudah melewati estimasi_kembali
     * agar tidak menumpuk di antrean persetujuan.
     */
    async expireStalePending() {
        const nowIso = new Date().toISOString();
        const { data, error } = await supabaseAdmin
            .from('izin_malam')
            .update({
                status: 'rejected',
                catatan_approval: 'Kedaluwarsa otomatis karena melewati estimasi kembali.',
                updated_at: nowIso,
            })
            .eq('status', 'pending')
            .lt('estimasi_kembali', nowIso)
            .select('id');

        if (error) throw error;
        const count = data?.length || 0;
        if (count > 0) {
            logger.info({ count }, 'Expired stale pending izin malam records');
        }
        return count;
    }
}

