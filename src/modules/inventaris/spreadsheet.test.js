import assert from 'node:assert/strict';
import test from 'node:test';
import ExcelJS from 'exceljs';
import { readInventorySpreadsheet } from './spreadsheet.js';

test('reads inventory rows from CSV with normalized headers', async () => {
    const csv = Buffer.from('\uFEFFNama,Kategori,Kondisi\nKamera,Kamera,baik\n');

    const rows = await readInventorySpreadsheet(csv, 'inventory.csv');

    assert.deepEqual(rows, [{ nama: 'Kamera', kategori: 'Kamera', kondisi: 'baik' }]);
});

test('reads inventory rows from XLSX', async () => {
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Inventaris');
    worksheet.addRow(['Nama', 'Kategori', 'Kondisi']);
    worksheet.addRow(['Tripod', 'Aksesoris', 'baik']);
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());

    const rows = await readInventorySpreadsheet(buffer, 'inventory.xlsx');

    assert.deepEqual(rows, [{ nama: 'Tripod', kategori: 'Aksesoris', kondisi: 'baik' }]);
});

test('rejects legacy XLS files with an actionable error', async () => {
    await assert.rejects(
        readInventorySpreadsheet(Buffer.from('legacy'), 'inventory.xls'),
        { message: 'Format .xls tidak didukung. Simpan file sebagai .xlsx atau .csv.', statusCode: 400 },
    );
});
