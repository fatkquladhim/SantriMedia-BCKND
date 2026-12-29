/**
 * Shared 1-100 Score & Grade A-E mapping used across Tasks, Leaderboard, SDM, and AI.
 */
export const GRADE_BANDS = [
    { grade: 'A', min: 85, max: 100, label: 'Sangat Baik' },
    { grade: 'B', min: 70, max: 84, label: 'Baik' },
    { grade: 'C', min: 55, max: 69, label: 'Cukup' },
    { grade: 'D', min: 40, max: 54, label: 'Kurang' },
    { grade: 'E', min: 0, max: 39, label: 'Perlu Pembinaan' },
];

export function scoreToGrade(score) {
    const num = Number(score);
    if (!Number.isFinite(num)) return null;
    const clamped = Math.min(100, Math.max(0, num));
    if (clamped >= 85) return 'A';
    if (clamped >= 70) return 'B';
    if (clamped >= 55) return 'C';
    if (clamped >= 40) return 'D';
    return 'E';
}

export function clampTaskPoints(value, fallback = 50) {
    const num = Math.round(Number(value));
    if (!Number.isFinite(num)) return fallback;
    return Math.min(100, Math.max(1, num));
}
