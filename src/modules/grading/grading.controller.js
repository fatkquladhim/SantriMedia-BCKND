import { GradingService } from './grading.service.js';
import { ApiResponse } from '../../shared/apiResponse.js';
import { parsePagination } from '../../shared/pagination.js';

const gradingService = new GradingService();

export const summary = async (req, res, next) => {
    try {
        const { page, limit } = parsePagination(req.query);
        const data = await gradingService.getSummary({
            periode: req.query.periode,
            divisiId: req.query.divisi_id || null,
            status: req.query.status || null,
            grade: req.query.grade || null,
            search: req.query.search || null,
            page,
            limit,
        });
        return ApiResponse.success(res, data);
    } catch (err) { next(err); }
};

export const publishAll = async (req, res, next) => {
    try {
        const result = await gradingService.publishAll(req.body.periode, req.user.id);
        return ApiResponse.success(res, result, `${result.published_count} penilaian berhasil dipublish.`);
    } catch (err) { next(err); }
};

export const list = async (req, res, next) => {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const { data, total } = await gradingService.list({ offset, limit, periode: req.query.periode, isPublished: req.query.is_published });
        return ApiResponse.paginated(res, data, { page, limit, total });
    } catch (err) { next(err); }
};

export const getByUser = async (req, res, next) => {
    try { return ApiResponse.success(res, await gradingService.getByUser(req.params.userId, req.query.periode)); }
    catch (err) { next(err); }
};

export const getMyGrade = async (req, res, next) => {
    try { 
        const publishedGrades = await gradingService.getByUser(req.user.id, req.query.periode, { onlyPublished: true });
        return ApiResponse.success(res, publishedGrades); 
    }
    catch (err) { next(err); }
};

const ALLOWED_UPSERT_FIELDS = ['user_id', 'periode', 'skor_teknis', 'skor_final', 'grade', 'catatan'];

export const upsert = async (req, res, next) => {
    try {
        const payload = {};
        for (const key of ALLOWED_UPSERT_FIELDS) {
            if (Object.prototype.hasOwnProperty.call(req.body, key)) {
                payload[key] = req.body[key];
            }
        }
        return ApiResponse.success(res, await gradingService.upsert(payload), 'Grade berhasil disimpan');
    }
    catch (err) { next(err); }
};

export const publish = async (req, res, next) => {
    try { return ApiResponse.success(res, await gradingService.publish(req.params.id, req.user.id), 'Grade berhasil dipublish'); }
    catch (err) { next(err); }
};
