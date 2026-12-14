const z = require("zod");

const nameSchema = z.string().trim().min(1, "Task name cannot be empty").max(20);
const descriptionSchema = z.string().trim().max(50).nullable();
const prioritySchema = z.enum(["low", "medium", "high", "urgent"]);
const deadlineSchema = z.iso.datetime().nullable();
const statusSchema = z.enum(["pending", "in_progress", "completed", "canceled"]);

const sortBySchema = z.enum(["id", "createdAt", "updatedAt", "deadline", "priority", "name"]);
const sortOrderSchema = z.enum(["asc", "desc"]);
const keywordSchema = z.string().trim().max(50).nullable();

const decimalSchema = z.string()
    .regex(/^[1-9][0-9]*$/, "Must contain only decimal digits")
    .transform(Number);

const pageSchema = decimalSchema.pipe(
    z.number().int().min(1)
);

const pageSizeSchema = decimalSchema.pipe(
    z.number().int().min(1).max(100)
);

const createTaskSchema = z.object({
        name: nameSchema,
        description: descriptionSchema.optional(),
        priority: prioritySchema.optional(),
        deadline: deadlineSchema.optional()
    })
    .strict();

const updateTaskSchema = z.object({
    name: nameSchema,
    description: descriptionSchema,
    status: statusSchema,
    priority: prioritySchema,
    deadline: deadlineSchema
    })
    .partial()
    .strict()
    .refine((data) => Object.keys(data).length > 0, {
            message: "No fields provided to update",
    });

const paramsSchema = z.object({
    status: statusSchema,
    priority: prioritySchema,
    deadlineFrom: deadlineSchema,
    deadlineTo: deadlineSchema,
    sortBy: sortBySchema,
    sortOrder: sortOrderSchema,
    keyword: keywordSchema
    })
    .partial()
    .strict()
    .refine(
        ({ deadlineFrom, deadlineTo }) => {
            if (deadlineFrom == null || deadlineTo == null) {
                return true;
            }

            return Date.parse(deadlineFrom) <= Date.parse(deadlineTo);
        },
        {
            message: "deadlineFrom must not be later than deadlineTo",
            path: ["deadlineFrom"]
        }
    );

module.exports = {
    createTaskSchema,
    updateTaskSchema,
    pageSchema,
    pageSizeSchema,
    paramsSchema
}