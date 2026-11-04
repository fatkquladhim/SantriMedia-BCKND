import ExcelJS from 'exceljs';
import Papa from 'papaparse';
import { AppError } from '../../shared/errors.js';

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
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(fileBuffer);
        const sheet = workbook.worksheets[0];
        if (!sheet) throw new AppError('File Excel tidak memiliki worksheet', 400);
        rawRows = sheet.getSheetValues().slice(1).map((row) => {
            const values = Array.isArray(row) ? row.slice(1) : [];
            return values.map((value) => {
                if (value === null || value === undefined) return '';
                if (typeof value === 'object' && 'text' in value) return value.text;
                if (typeof value === 'object' && 'result' in value) return value.result ?? '';
                return value;
            });
        });
    } else if (extension === 'xls') {
        throw new AppError('Format .xls tidak didukung. Simpan file sebagai .xlsx atau .csv.', 400);
    } else {
        throw new AppError('Format file tidak didukung. Gunakan .xlsx atau .csv.', 400);
    }

    const headers = (rawRows[0] || []).map((value) => String(value).replace(/^\uFEFF/, '').trim().toLowerCase());
    return rawRows.slice(1).map((values) => Object.fromEntries(headers.map((header, index) => [header, values[index]])));
}
