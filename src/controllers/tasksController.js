const service = require("../services/tasksServices");

const { 
    createTaskSchema, 
    updateTaskSchema,
    pageSchema,
    pageSizeSchema,
    paramsSchema
} = require("../schemas/task");

async function createTask(req, res, next) {
    const userId = Number(req.user.userId);
    if (!Number.isInteger(userId) || userId <= 0) {
        return res.status(400).json({ error: "Invalid userId" });
    }
    const projectId = Number(req.params.projectId);
    if (!Number.isInteger(projectId) || projectId <= 0) {
        return res.status(400).json({ error: "Invalid projectId" });
    }

    const validation = createTaskSchema.safeParse(req.body);
    if (!validation.success) {
        return res.status(400).json({
            error: validation.error.issues.map((issue) => ({
                path: issue.path.join(".") || "(root)",
                message: issue.message,
            })),
        });
    }

    try {
        const result = await service.createTask(userId, projectId, validation.data);
        return res.status(201).json({
            "success": true,
            "message": "Created",
            "data": {
                projectId,
                "id": result.id,
                "name": result.name,
                "description": result.description ?? null,
                "status": result.status ?? "pending",
                "priority": result.priority,
                "deadline": result.deadline
            }
        });
    } catch (error) {
        next(error);
    }    
}

async function listTasks(req, res, next) {
    const userId = Number(req.user.userId);
    if (!Number.isSafeInteger(userId) || userId <= 0) {
        return res.status(400).json({ error: "Invalid userId" });
    }
    const projectId = Number(req.params.projectId);
    if (!Number.isSafeInteger(projectId) || projectId <= 0) {
        return res.status(400).json({ error: "Invalid projectId" });
    }
    
    const {
        page: rawPage = "1",
        pageSize: rawPageSize = "10",
        ...filters
    } = req.query;

    const pageValidation = pageSchema.safeParse(rawPage);
    const pageSizeValidation = pageSizeSchema.safeParse(rawPageSize);

    if (!pageValidation.success || !pageSizeValidation.success) {
        return res.status(400).json({
            error: "invalid page or pageSize"
        });
    }

    const page = pageValidation.data;
    const pageSize = pageSizeValidation.data;

    const paramsValidation = paramsSchema.safeParse(filters);
    if (!paramsValidation.success) {
        return res.status(400).json({
            error: paramsValidation.error.issues.map((issue) => ({
                path: issue.path.join(".") || "(root)",
                message: issue.message,
            })),
        });
    }

    try {
        const result = await service.listTasks(projectId, userId, page, pageSize, paramsValidation.data);
        return res.status(200).json({
            "success": true,
            "data": {
                "tasks": result.tasks,
                "pagination": {
                    page,
                    pageSize,
                    "total": result.total,
                    "totalPages": result.totalPages,
                    "hasNext": result.hasNext,
                    "hasPrevious": result.hasPrevious
                }
            }            
        });
    } catch (error) {
        next(error);
    }
}

async function getTask(req, res, next) {
    const userId = Number(req.user.userId);
    if (!Number.isSafeInteger(userId) || userId <= 0) {
        return res.status(400).json({ error: "Invalid userId" });
    }

    const taskId = Number(req.params.taskId);
    if (!Number.isSafeInteger(taskId) || taskId <= 0) {
        return res.status(400).json({ error: "Invalid taskId" });
    }

    try {
        const result = await service.getTask(taskId, userId);
        return res.status(200).json({
            "success": true,
            "data": {
                "task": result
            }            
        });
    } catch (error) {
        next(error);
    }
}

async function updateTask(req, res, next) {
    const userId = Number(req.user.userId);
    if (!Number.isSafeInteger(userId) || userId <= 0) {
        return res.status(400).json({ error: "Invalid userId" });
    }

    const taskId = Number(req.params.taskId);
    if (!Number.isSafeInteger(taskId) || taskId <= 0) {
        return res.status(400).json({ error: "Invalid taskId" });
    }

    const validation = updateTaskSchema.safeParse(req.body);
    if (!validation.success) {
        return res.status(400).json({
            error: validation.error.issues.map((issue) => ({
                path: issue.path.join(".") || "(root)",
                message: issue.message,
            })),
        });
    }
    
    try {
        const result = await service.updateTask(taskId, userId, validation.data);
        return res.status(200).json({
            "success": true,
            "data": {
                "task": result
            }
        });
    } catch (error) {
        next(error);
    }
}

async function deleteTask(req, res, next) {
    const userId = Number(req.user.userId);
    if (!Number.isSafeInteger(userId) || userId <= 0) {
        return res.status(400).json({ error: "Invalid userId" });
    }

    const taskId = Number(req.params.taskId);
    if (!Number.isSafeInteger(taskId) || taskId <= 0) {
        return res.status(400).json({ error: "Invalid taskId" });
    }

    try {
        await service.deleteTask(taskId, userId);
        return res.status(204).end();
    } catch (error) {
        next(error);
    }
}

module.exports = {
    createTask,
    listTasks,
    getTask,
    updateTask,
    deleteTask
}