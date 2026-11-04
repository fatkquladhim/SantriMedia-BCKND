import { ConflictError, NotFoundError } from './errors.js';

/**
 * Error Postgres dari RPC stok/kas dikemas jadi error HTTP yang bisa dibaca user.
 * Kode: P0001 aturan bisnis (stok kurang, saldo kurang), P0002 tidak ditemukan,
 * 22023 input tidak valid, 23503 foreign key (data masih dipakai).
 * Mengembalikan null untuk error lain supaya pemanggil tetap melempar apa adanya.
 */
export function toRpcError(error) {
    if (!error) return null;
    if (error.code === 'P0002') return new NotFoundError(error.message || 'Data');
    const detail = error.hint ? `${error.message} — ${error.hint}` : error.message;
    if (['P0001', '22023', '23503'].includes(error.code)) return new ConflictError(detail);
    return null;
}

export function unwrapRpc(result, fallbackMessage = 'RPC gagal') {
    if (result.error) {
        const mapped = toRpcError(result.error);
        if (mapped) throw mapped;
        throw result.error;
    }
    if (result.data === null || result.data === undefined) throw new Error(fallbackMessage);
    return result.data;
}
