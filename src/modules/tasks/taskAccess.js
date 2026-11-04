export function hasTaskDivisionPermission(user, divisionId) {
    if (user?.base_role === 'admin') return true;
    if (!divisionId) return false;

    return (user?.permissions || []).some(
        permission => permission.permission === 'ketua_divisi' &&
            permission.target_id === divisionId
    );
}

export function isTaskAssigneeInDivision(assignee, divisionId) {
    return Boolean(
        divisionId &&
        assignee?.divisi_id &&
        String(assignee.divisi_id).toLowerCase() === String(divisionId).toLowerCase()
    );
}

export function isUserTaskAssignee(user, task) {
    return Boolean(user?.id && task.assigned_to === user.id &&
        isTaskAssigneeInDivision(user, task.divisi_id));
}

export function canViewTask(user, task) {
    if (user?.base_role === 'admin') return true;
    if (isUserTaskAssignee(user, task) || task.created_by === user?.id) return true;
    // Tugas teman satu divisi bukan konsumsi user biasa;
    // hanya ketua divisi (atau admin) yang boleh melihatnya.
    return hasTaskDivisionPermission(user, task.divisi_id);
}
