const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const taskRepository = require("../../src/repositories/taskRepository");
const projectsRepository = require("../../src/repositories/projectsRepository");
const service = require("../../src/services/tasksServices");

describe("TasksService", () => {
    describe("createTask", () => {
        it("should create task when project belongs to user", async (t) => {
            const taskInput = { name: "Write tests", priority: "high" };
            const expected = { id: 10, projectId: 2, ...taskInput, status: "pending" };

            const findProjectMock = t.mock.method(
                projectsRepository,
                "findOwnedById",
                async () => ({ id: 2, name: "Demo Project" })
            );
            const createTaskMock = t.mock.method(
                taskRepository,
                "createTask",
                async () => expected
            );

            // Note: createTask takes (userId, projectId, task)
            const result = await service.createTask(1, 2, taskInput);

            assert.deepEqual(result, expected);
            assert.equal(findProjectMock.mock.callCount(), 1);
            assert.deepEqual(findProjectMock.mock.calls[0].arguments, [2, 1]);
            assert.equal(createTaskMock.mock.callCount(), 1);
            assert.deepEqual(createTaskMock.mock.calls[0].arguments, [2, 1, taskInput]);
        });

        it("should throw 404 and skip repository.createTask when project is not found", async (t) => {
            t.mock.method(projectsRepository, "findOwnedById", async () => null);
            const createTaskMock = t.mock.method(
                taskRepository,
                "createTask",
                async () => { throw new Error("should not be called"); }
            );

            await assert.rejects(
                () => service.createTask(1, 999, { name: "Task" }),
                {
                    message: "Project not found or unauthorized",
                    status: 404
                }
            );
            assert.equal(createTaskMock.mock.callCount(), 0);
        });
    });

    describe("listTasks", () => {
        it("should return paged tasks with projectId attached and metadata for a middle page", async (t) => {
            const findProjectMock = t.mock.method(
                projectsRepository,
                "findOwnedById",
                async () => ({ id: 2 })
            );
            const countMock = t.mock.method(taskRepository, "countTask", async () => 12);
            const pagedQueryMock = t.mock.method(taskRepository, "pagedQuery", async () => [
                {
                    id: 6,
                    name: "T6",
                    description: "D6",
                    status: "pending",
                    priority: "medium",
                    deadline: null,
                    extraField: "should-be-stripped"
                }
            ]);

            const result = await service.listTasks(2, 1, 2, 5);

            assert.deepEqual(result, {
                tasks: [
                    {
                        id: 6,
                        projectId: 2,
                        name: "T6",
                        description: "D6",
                        status: "pending",
                        priority: "medium",
                        deadline: null
                    }
                ],
                total: 12,
                totalPages: 3,
                hasNext: true,
                hasPrevious: true
            });
            assert.equal(findProjectMock.mock.callCount(), 1);
            assert.deepEqual(findProjectMock.mock.calls[0].arguments, [2, 1]);
            assert.equal(countMock.mock.callCount(), 1);
            assert.deepEqual(countMock.mock.calls[0].arguments, [2, 1, undefined]);
            assert.equal(pagedQueryMock.mock.callCount(), 1);
            assert.deepEqual(pagedQueryMock.mock.calls[0].arguments, [2, 1, 5, 5, undefined]);
        });

        it("should pass the same keyword and filters to countTask and pagedQuery", async (t) => {
            const filters = { keyword: "login", status: "pending", sortOrder: "desc" };
            t.mock.method(projectsRepository, "findOwnedById", async () => ({ id: 2 }));
            const countMock = t.mock.method(taskRepository, "countTask", async () => 6);
            const pagedQueryMock = t.mock.method(taskRepository, "pagedQuery", async () => []);

            await service.listTasks(2, 1, 2, 5, filters);

            assert.deepEqual(countMock.mock.calls[0].arguments, [2, 1, filters]);
            assert.deepEqual(pagedQueryMock.mock.calls[0].arguments, [2, 1, 5, 5, filters]);
        });

        it("should calculate offset 0 and hasPrevious=false on the first page", async (t) => {
            t.mock.method(projectsRepository, "findOwnedById", async () => ({ id: 2 }));
            t.mock.method(taskRepository, "countTask", async () => 25);
            const pagedQueryMock = t.mock.method(taskRepository, "pagedQuery", async () => []);

            const result = await service.listTasks(2, 1, 1, 10);

            assert.deepEqual(pagedQueryMock.mock.calls[0].arguments, [2, 1, 0, 10, undefined]);
            assert.deepEqual(result, {
                tasks: [],
                total: 25,
                totalPages: 3,
                hasNext: true,
                hasPrevious: false
            });
        });

        it("should set hasNext=false and hasPrevious=true on the last page", async (t) => {
            t.mock.method(projectsRepository, "findOwnedById", async () => ({ id: 2 }));
            t.mock.method(taskRepository, "countTask", async () => 12);
            const pagedQueryMock = t.mock.method(taskRepository, "pagedQuery", async () => []);

            const result = await service.listTasks(2, 1, 3, 5);

            assert.deepEqual(pagedQueryMock.mock.calls[0].arguments, [2, 1, 10, 5, undefined]);
            assert.deepEqual(result, {
                tasks: [],
                total: 12,
                totalPages: 3,
                hasNext: false,
                hasPrevious: true
            });
        });

        it("should handle empty task list with zero totals", async (t) => {
            t.mock.method(projectsRepository, "findOwnedById", async () => ({ id: 2 }));
            t.mock.method(taskRepository, "countTask", async () => 0);
            const pagedQueryMock = t.mock.method(taskRepository, "pagedQuery", async () => []);

            const result = await service.listTasks(2, 1, 1, 10);

            assert.equal(pagedQueryMock.mock.callCount(), 0);
            assert.deepEqual(result, {
                tasks: [],
                total: 0,
                totalPages: 0,
                hasNext: false,
                hasPrevious: false
            });
        });

        it("should throw 404 and skip repository queries when project is not found", async (t) => {
            t.mock.method(projectsRepository, "findOwnedById", async () => null);
            const countMock = t.mock.method(
                taskRepository,
                "countTask",
                async () => { throw new Error("should not be called"); }
            );
            const pagedQueryMock = t.mock.method(
                taskRepository,
                "pagedQuery",
                async () => { throw new Error("should not be called"); }
            );

            await assert.rejects(
                () => service.listTasks(999, 1, 1, 10),
                {
                    message: "Project not found or unauthorized",
                    status: 404
                }
            );
            assert.equal(countMock.mock.callCount(), 0);
            assert.equal(pagedQueryMock.mock.callCount(), 0);
        });
    });

    describe("deleteTask", () => {
        it("should pass task.projectId to repository.deleteTask", async (t) => {
            const getTaskMock = t.mock.method(taskRepository, "getTask", async () => ({
                id: 5,
                projectId: 22
            }));
            const deleteMock = t.mock.method(
                taskRepository,
                "deleteTask",
                async () => true
            );

            const result = await service.deleteTask(5, 1);

            assert.equal(result, true);
            assert.deepEqual(deleteMock.mock.calls[0].arguments, [5, 22, 1]);
            assert.deepEqual(getTaskMock.mock.calls[0].arguments, [5, 1]);
            assert.equal(getTaskMock.mock.callCount(), 1);
            assert.equal(deleteMock.mock.callCount(), 1);
        });

        it("should throw 404 and skip repository.deleteTask when task is not found or unauthorized", async (t) => {
            const getTaskMock = t.mock.method(taskRepository, "getTask", async () => null);
            const deleteMock = t.mock.method(
                taskRepository,
                "deleteTask",
                async () => { throw new Error("should not be called"); }
            );

            await assert.rejects(
                () => service.deleteTask(999, 1),
                {
                    message: "Task not found or unauthorized",
                    status: 404
                }
            );
            assert.equal(getTaskMock.mock.callCount(), 1);
            assert.deepEqual(getTaskMock.mock.calls[0].arguments, [999, 1]);
            assert.equal(deleteMock.mock.callCount(), 0);
        });
    });
});