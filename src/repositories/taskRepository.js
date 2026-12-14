const db = require("../config/db");

async function createTask(projectId, userId, task, conn = null) {
    const executor = conn ?? db.pool;
    const { name, description = null, priority = "medium", deadline = null } = task;

    const status = "pending";
    const dbDeadline = deadline === null ? null : new Date(deadline);

    const [result] = await executor.execute(
        `INSERT INTO \`task\` (
            \`project_id\`, 
            \`name\`, 
            \`description\`, 
            \`priority\`, 
            \`deadline\`,
            \`status\`) 
        SELECT id, ?, ?, ?, ?, ?
        FROM \`project\`
        WHERE id = ? AND user_id = ?;`,
        [name, description, priority, dbDeadline, status, projectId, userId]
    );

    if (result.affectedRows === 0) {
        const err = new Error("Project not found or unauthorized to add tasks");
        err.status = 404; 
        throw err;
    }

    return {
        id: result.insertId,
        projectId,
        name,
        description,
        status,
        priority,
        deadline: dbDeadline
    }
}

// 根据projectId和userId查找task
async function listOwnedByProject(projectId, userId, conn = null) {
    const executor = conn ?? db.pool;
    const [result] = await executor.execute(
        `SELECT 
            t.id, 
            t.name, 
            t.description, 
            t.status, 
            t.priority, 
            t.deadline 
        FROM \`task\` t
        INNER JOIN \`project\` p ON t.project_id = p.id
        WHERE t.project_id = ? AND p.user_id = ?
        ORDER BY t.id ASC;`,
        [projectId, userId]
    )
    return result;
}

// 根据taskId和userId查找task
async function getTask(id, userId, conn = null) {
    const executor = conn ?? db.pool;
    const [result] = await executor.execute(
        `SELECT 
            t.id,
            t.project_id AS projectId,
            p.name AS projectName,
            t.name,
            t.description,
            t.status,
            t.priority,
            t.deadline,
            t.created_at AS createdAt,
            t.updated_at AS updatedAt
        FROM \`task\` t
        INNER JOIN \`project\` p ON t.project_id = p.id
        WHERE t.id = ? AND p.user_id = ?;`,
        [id, userId]
    );

    return result[0] ?? null;
}

const UPDATE_COLUMNS = new Set(["name", "description", "status", "priority", "deadline"]);
async function updateTask(id, userId, task, conn = null) {
    const executor = conn ?? db.pool;

    if (!task || typeof task !== "object" || Array.isArray(task)) {
        const err = new Error("Invalid task data");
        err.status = 400;
        throw err;
    }
    
    const keys = Object.keys(task || {}).filter(
        key => UPDATE_COLUMNS.has(key) && 
        task[key] !== undefined
    );
    if (keys.length === 0) {
        const err = new Error("Empty request");
        err.status = 400;
        throw err;
    }

    const setClauses = keys.map((key) => `t.\`${key}\` = ?`).join(', ');

    const values = keys.map((key) => {
        const value = task[key];
        if (key === "deadline" && value !== null) {
            return new Date(value).toISOString().slice(0, 19).replace("T", " ");
        }
        return value;
    });

    values.push(id, userId);
    const query = `
        UPDATE \`task\` t
        INNER JOIN \`project\` p ON t.project_id = p.id
        SET ${setClauses}
        WHERE t.id = ? AND p.user_id = ?;`;

    const [result] = await executor.execute(query, values);

    if (result.affectedRows === 0) {
        const err = new Error("Task not found or unauthorized");
        err.status = 404;
        throw err;
    }

    return await getTask(id, userId, conn);
}

async function deleteTask(id, projectId, userId, conn = null) {
    const executor = conn ?? db.pool;
    const [result] = await executor.execute(
        `DELETE FROM \`task\` 
         WHERE id = ? 
         AND project_id = (SELECT id FROM \`project\` WHERE id = ? AND user_id = ?)`,
        [id, projectId, userId]
    );

    if (result.affectedRows === 0) {
        const err = new Error("Task not found or unauthorized");
        err.status = 404;
        throw err;
    }

    return true;
}

async function lockTask(id, projectId, userId, conn = null) {
    const executor = conn ?? db.pool;
    const [result] = await executor.execute(
        `SELECT id FROM \`task\` 
         WHERE id = ? 
            AND project_id = (SELECT id FROM \`project\` WHERE id = ? AND user_id = ?)
         FOR UPDATE;`,
        [id, projectId, userId]
    );

    return result[0] ?? null;
}

async function deleteAllByProject(projectId, userId, conn = null) {
    const executor = conn ?? db.pool;
    await executor.execute(
        `DELETE FROM \`task\`
        WHERE project_id = (
        SELECT id FROM \`project\` WHERE id = ? AND user_id = ?
        )`,
        [projectId, userId]
    );
}

function buildTaskFilterClause(projectId, userId, filters = {}) {
    const conditions = ["t.project_id = ?", "p.user_id = ?"];
    const values = [projectId, userId];

    if (filters.status !== undefined && filters.status !== null) {
        conditions.push("t.status = ?");
        values.push(filters.status);
    }

    if (filters.priority !== undefined && filters.priority !== null) {
        conditions.push("t.priority = ?");
        values.push(filters.priority);
    }

    if (filters.deadlineFrom !== undefined && filters.deadlineFrom !== null) {
        conditions.push("t.deadline >= ?");
        values.push(new Date(filters.deadlineFrom));
    }

    if (filters.deadlineTo !== undefined && filters.deadlineTo !== null) {
        conditions.push("t.deadline <= ?");
        values.push(new Date(filters.deadlineTo));
    }

    if (filters.keyword) {
        const escaped = filters.keyword.replace(/[!%_]/g, ch => "!" + ch);
        const pattern = `%${escaped}%`;

        conditions.push(
            "(t.name LIKE ? ESCAPE '!' OR t.description LIKE ? ESCAPE '!')"
        );

        values.push(pattern, pattern);
    }

    return {
        whereSql: conditions.join(" AND "),
        values
    };
}

async function countTask(projectId, userId, filters = {}, conn = null) {
    const executor = conn ?? db.pool;
    const { whereSql, values } = buildTaskFilterClause(projectId, userId, filters);

    const [result] = await executor.execute(
        `SELECT COUNT(*) AS cnt
         FROM \`task\` t
         INNER JOIN \`project\` p ON t.project_id = p.id
         WHERE ${whereSql};`,
        values
    );

    return Number(result[0]?.cnt ?? 0);
}

const SORTBY_COLUMNS = new Map([
    ["id", "t.id"],
    ["createdAt", "t.created_at"],
    ["updatedAt", "t.updated_at"],
    ["deadline", "t.deadline"],
    ["priority", "t.priority"],
    ["name", "t.name"]
]);
const SORTORDER_COLUMNS = new Set(["asc", "desc"]);
function buildTaskOrderClause (sortBy = "id", sortOrder = "asc") {
    const column = SORTBY_COLUMNS.get(sortBy);

    if (!column || !SORTORDER_COLUMNS.has(sortOrder)) {
        const error = new Error("Invalid sort condition");
        error.status = 400;
        throw error;
    }

    const direction = sortOrder.toUpperCase();
    const tieBreaker = sortBy === "id" ? "" : ", t.id ASC";

    if (sortBy === "deadline") {
        return `ORDER BY 
            CASE WHEN ${column} IS NULL THEN 1 ELSE 0 END ASC,
            ${column} ${direction}${tieBreaker}`;
    }

    return `ORDER BY ${column} ${direction}${tieBreaker}`;
}

async function pagedQuery(projectId, userId, offset, pageSize, filters = {}, conn = null) {
    const executor = conn ?? db.pool;
    const { whereSql, values } = buildTaskFilterClause(projectId, userId, filters);

    const sortSql = buildTaskOrderClause(filters.sortBy, filters.sortOrder);

    const [result] = await executor.query(
        `SELECT 
            t.id, 
            t.name, 
            t.description, 
            t.status, 
            t.priority, 
            t.deadline 
        FROM \`task\` t
        INNER JOIN \`project\` p ON t.project_id = p.id
        WHERE ${whereSql}
        ${sortSql}
        LIMIT ?, ?;`,
        [...values, offset, pageSize]
    )
    return result;
}

module.exports = {
    createTask,
    listOwnedByProject,
    getTask,
    updateTask,
    deleteTask,
    lockTask,
    deleteAllByProject,
    countTask,
    pagedQuery
};