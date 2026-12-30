export function hasTaskDivisionPermission(user, divisionId) {
    if (user?.base_role === 'admin') return true;
    if (!divisionId) return false;
    const targetDiv = String(divisionId).toLowerCase();

    return (user?.permissions || []).some(
        permission => permission.permission === 'ketua_divisi' && (
            (permission.target_id && String(permission.target_id).toLowerCase() === targetDiv) ||
            (!permission.target_id && user?.divisi_id && String(user.divisi_id).toLowerCase() === targetDiv)
        )
    );
}

export function isAssignableTaskMember(assignee) {
    return Boolean(assignee?.id && assignee.base_role !== 'admin');
}

export function isTaskAssigneeInDivision(assignee, divisionId) {
    if (!divisionId || !isAssignableTaskMember(assignee)) return false;
    const targetDiv = String(divisionId).toLowerCase();
    if (assignee?.divisi_id && String(assignee.divisi_id).toLowerCase() === targetDiv) {
        return true;
    }
    return (assignee?.permissions || []).some(
        permission => permission.permission === 'ketua_divisi' &&
            permission.target_id &&
            String(permission.target_id).toLowerCase() === targetDiv
    );
}

export function isUserTaskAssignee(user, task) {
    return Boolean(
        user?.id &&
        user.base_role !== 'admin' &&
        task.assigned_to === user.id &&
        (isTaskAssigneeInDivision(user, task.divisi_id) ||
            hasTaskDivisionPermission(user, task.divisi_id))
    );
}

export function canViewTask(user, task) {
    if (user?.base_role === 'admin') return true;
    if (isUserTaskAssignee(user, task) || task.created_by === user?.id) return true;
    // Tugas teman satu divisi bukan konsumsi user biasa;
    // hanya ketua divisi (atau admin) yang boleh melihatnya.
    return hasTaskDivisionPermission(user, task.divisi_id);
}
