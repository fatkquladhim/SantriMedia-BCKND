import { Router } from 'express';
import * as C from './inventaris.controller.js';
import { authGuard } from '../../middleware/authGuard.js';
import { permissionGuard } from '../../middleware/permissionGuard.js';
import { validate } from '../../middleware/validator.js';
import {
    borrowIdParamValidation,
    createAlatValidation,
    createKategoriValidation,
    kategoriIdParamValidation,
    listPeminjamanValidation,
    requestBorrowValidation,
    updateAlatValidation,
    updateKategoriValidation,
} from './inventaris.validation.js';
import multer from 'multer';

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

// Route statis harus sebelum '/:id' supaya tidak tertangkap sebagai UUID.
router.get('/stok-opname', authGuard, permissionGuard('staf_alat'), C.stokOpname);
router.get('/tarif', authGuard, C.listTarif);
router.get('/pinjam', authGuard, validate(listPeminjamanValidation), C.listPeminjaman);
router.post('/pinjam', authGuard, validate(requestBorrowValidation), C.requestBorrow);

// Kamus kategori: semua member boleh membaca (filter chips), staff yang mengelola.
router.get('/kategori', authGuard, C.listKategori);
router.post('/kategori', authGuard, permissionGuard('staf_alat'), validate(createKategoriValidation), C.createKategori);
router.put('/kategori/:id', authGuard, permissionGuard('staf_alat'), validate(updateKategoriValidation), C.updateKategori);
router.delete('/kategori/:id', authGuard, permissionGuard('staf_alat'), validate(kategoriIdParamValidation), C.deleteKategori);

// Alat CRUD
router.get('/', authGuard, C.listAlat);
router.post('/', authGuard, permissionGuard('staf_alat'), validate(createAlatValidation), C.createAlat);
router.put('/:id', authGuard, permissionGuard('staf_alat'), validate(updateAlatValidation), C.updateAlat);
router.delete('/:id', authGuard, permissionGuard('staf_alat'), validate(borrowIdParamValidation), C.deleteAlat);

// Peminjaman
router.patch('/pinjam/:id/cancel', authGuard, validate(borrowIdParamValidation), C.cancelBorrow);
router.patch('/pinjam/:id/approve', authGuard, permissionGuard('staf_alat'), validate(borrowIdParamValidation), C.approveBorrow);
router.patch('/pinjam/:id/reject', authGuard, permissionGuard('staf_alat'), validate(borrowIdParamValidation), C.rejectBorrow);
router.patch('/pinjam/:id/return', authGuard, permissionGuard('staf_alat'), validate(borrowIdParamValidation), C.returnItem);

// Import Excel/CSV
router.post('/import', authGuard, permissionGuard('staf_alat'), upload.single('file'), C.importAlat);

export default router;
