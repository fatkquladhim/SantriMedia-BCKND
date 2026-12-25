import Papa from 'papaparse';
import { AppError } from '../../shared/errors.js';

function normalizeCell(value) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'object' && 'text' in value) return value.text;
    if (typeof value === 'object' && 'result' in value) return value.result ?? '';
    return value;
}

function detectHeaderRowIndex(rawRows) {
    const limit = Math.min(rawRows.length, 10);
    for (let i = 0; i < limit; i++) {
        const normalized = (rawRows[i] || []).map((v) => String(v).replace(/^\uFEFF/, '').trim().toLowerCase());
        const hasNama = normalized.includes('nama') || normalized.includes('nama alat');
        const hasKategori = normalized.includes('kategori');
        if (hasNama && hasKategori) return i;
    }
    return 0;
}

export async function readInventorySpreadsheet(fileBuffer, fileName) {
    const extension = fileName.toLowerCase().split('.').pop();
    let rawRows;
    if (extension === 'csv') {
        const parsed = Papa.parse(fileBuffer.toString('utf8'), { skipEmptyLines: true });
        if (parsed.errors.length > 0) {
            throw new AppError(`CSV tidak valid: ${parsed.errors[0].message}`, 400);
        }
        rawRows = parsed.data;
    } else if (extension === 'xlsx') {
        const { default: ExcelJS } = await import('exceljs');
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(fileBuffer);
        const sheet = workbook.worksheets[0];
        if (!sheet) throw new AppError('File Excel tidak memiliki worksheet', 400);
        rawRows = sheet.getSheetValues().slice(1).map((row) => {
            const values = Array.isArray(row) ? row.slice(1) : [];
            return values.map(normalizeCell);
        });
    } else if (extension === 'xls') {
        throw new AppError('Format .xls tidak didukung. Simpan file sebagai .xlsx atau .csv.', 400);
    } else {
        throw new AppError('Format file tidak didukung. Gunakan .xlsx atau .csv.', 400);
    }

    const headerIndex = detectHeaderRowIndex(rawRows);
    const headers = (rawRows[headerIndex] || []).map((value) => String(value).replace(/^\uFEFF/, '').trim().toLowerCase());
    return rawRows
        .slice(headerIndex + 1)
        .filter((values) => Array.isArray(values) && values.some((v) => String(v ?? '').trim() !== ''))
        .map((values) => Object.fromEntries(headers.map((header, index) => [header, values[index]])));
}
