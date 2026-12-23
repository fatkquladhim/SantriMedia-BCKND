/**
 * Gate status akun.
 *
 * Menolak setiap permintaan dari akun yang belum disetujui admin,
 * dengan kode berbeda supaya frontend bisa menampilkan layar yang tepat:
 *   - pending  -> ACCOUNT_PENDING  (menunggu persetujuan)
 *   - rejected -> ACCOUNT_REJECTED (ditolak, dengan alasan)
 *
 * Dipasang setelah authGuard dan SEBELUM profileComplete.
 */
export const accountActive = (req, res, next) => {
    if (!req.user) {
        return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    if (req.user.status === 'banned') {
        return res.status(403).json({
            success: false,
            code: 'ACCOUNT_BANNED',
            message: req.user.status_reason
                ? `Akun Anda dibekukan: ${req.user.status_reason}`
                : 'Akun Anda dibekukan oleh admin.',
        });
    }

    if (req.user.status === 'inactive') {
        return res.status(403).json({
            success: false,
            code: 'ACCOUNT_INACTIVE',
            message: req.user.status_reason
                ? `Akun Anda berstatus non-aktif: ${req.user.status_reason}`
                : 'Akun Anda berstatus non-aktif. Hubungi admin untuk mengaktifkan kembali.',
        });
    }

    if (req.user.status === 'rejected') {
        return res.status(403).json({
            success: false,
            code: 'ACCOUNT_REJECTED',
            message: req.user.rejection_reason
                ? `Pendaftaran Anda ditolak: ${req.user.rejection_reason}`
                : 'Pendaftaran Anda ditolak oleh admin.',
        });
    }

    // Whitelist: hanya 'active' yang lolos, supaya status NULL/asing tidak
    // kebetulan mendapat akses penuh.
    if (req.user.status !== 'active') {
        return res.status(403).json({
            success: false,
            code: 'ACCOUNT_PENDING',
            message: 'Pendaftaran Anda belum disetujui admin. Silakan tunggu persetujuan.',
        });
    }

    return next();
};
