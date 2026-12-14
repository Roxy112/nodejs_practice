const assert = require("node:assert/strict");
const { setupTestDb, cleanTestDb, teardownTestDb } = require("../helpers/testDb");
const { setupTestRedis, cleanTestRedis, teardownTestRedis } = require("../helpers/testRedis");
const { describe, it, before, beforeEach, after } = require("node:test");

const app = require("../../src/app.js");
const request = require("supertest");

const {
    resetSeq,
    createUser,
    createProject,
    createTask
} = require("../helpers/testData");

describe("Task API", () => {
    let token;
    let projectId;
    let taskId;
    before(async () => {
        await setupTestDb();
        await setupTestRedis();
    });

    beforeEach(async () => {
        await cleanTestDb();
        await cleanTestRedis();

        resetSeq();
        [token] = await createUser(1);
        const [project] = await createProject(token, 1, {name: "Test project"});
        projectId = project.id;
        const [task] = await createTask(token, projectId, 1, {
            name: "Test task",
            description: "description",
            priority: "high",
            deadline: "2026-11-28T18:00:00Z"
        });
        taskId = task.id;
    });

    after(async () => {
        await teardownTestRedis();
        await teardownTestDb();
    });

    describe("createTask", () => {
        it("Should create a task with complete and legal parameters", async () => {
            const task = {
                name: "Task1",
                description: "description",
                priority: "high",
                deadline: "2026-11-20T18:00:00Z"
            }
            const res = await request(app)
                .post(`/api/v1/projects/${projectId}/tasks`)
                .set("Authorization", `Bearer ${token}`)
                .send(task);
            
            assert.equal(res.status, 201);
            assert.equal(res.body.data.name, "Task1");
            assert.equal(Number.isInteger(res.body.data.id), true);
            assert.equal(res.body.data.projectId, projectId);
            assert.partialDeepStrictEqual(res.body.data, {
                name: "Task1",
                description: "description",
                priority: "high",
                deadline: new Date("2026-11-20T18:00:00Z").toISOString()
            });
            assert.equal(res.body.data.status, "pending");
        });

        it("should create a task with only name", async () => {
            const res = await request(app)
                .post(`/api/v1/projects/${projectId}/tasks`)
                .set("Authorization", `Bearer ${token}`)
                .send({
                    name: "Task2"
                });
            
            assert.equal(res.status, 201);
            assert.equal(res.body.data.description, null);
            assert.equal(res.body.data.status, "pending");
            assert.equal(res.body.data.priority, "medium");
            assert.equal(res.body.data.deadline, null);
        });

        it("should create a task and trim from name and description", async () => {
            const res = await request(app)
                .post(`/api/v1/projects/${projectId}/tasks`)
                .set("Authorization", `Bearer ${token}`)
                .send({
                    name: "   Task3   ",
                    description: "   description   "
                });
            assert.equal(res.status, 201);
            assert.equal(res.body.data.name, "Task3");
            assert.equal(res.body.data.description, "description");
        });

        it("should throw 400 because of illegal projectId", async () => {
            const res = await request(app)
                .post(`/api/v1/projects/abc/tasks`)
                .set("Authorization", `Bearer ${token}`)
                .send({
                    name: "Task4"
                });

            assert.equal(res.status, 400);
            assert.equal(res.body.error, "Invalid projectId");
        });

        it("should throw 400 because of illegal name", async () => {
            const res = await request(app)
                .post(`/api/v1/projects/${projectId}/tasks`)
                .set("Authorization", `Bearer ${token}`)
                .send({
                    name: " "
                });
            assert.equal(res.status, 400 );
            assert.equal(Array.isArray(res.body.error), true);
            assert.ok(res.body.error.length > 0);
        });

        it("should throw 401 when missing Authorization header", async () => {
            const res = await request(app)
                .post(`/api/v1/projects/${projectId}/tasks`)
                .send({ name: "TaskNoAuth" });

            assert.equal(res.status, 401);
            assert.equal(res.body.message, "Not Provided Authentication Token");
        });

        it("should throw 404 when creating task in another user project", async () => {
            const [otherToken] = await createUser(1);
            const res = await request(app)
                .post(`/api/v1/projects/${projectId}/tasks`)
                .set("Authorization", `Bearer ${otherToken}`)
                .send({ name: "TaskForbidden" });

            assert.equal(res.status, 404);
            assert.equal(res.body.error, "Project not found or unauthorized");
        });
    });

    describe("getTask", () => {
        it("Should get a task with complete and legal parameters", async () => {
            const res = await request(app)
                .get(`/api/v1/tasks/${taskId}`)
                .set("Authorization", `Bearer ${token}`);
            assert.equal(res.status, 200);
            assert.strictEqual(res.body.success, true);
            assert.partialDeepStrictEqual(res.body.data.task, {
                id: taskId,
                projectId: projectId,
                projectName: "Test project",
                name: "Test task",
                description: "description",
                priority: "high",
                status: "pending",
                deadline: new Date("2026-11-28T18:00:00Z").toISOString(),
            });
            assert.ok(Object.hasOwn(res.body.data.task, "createdAt"));
            assert.ok(Object.hasOwn(res.body.data.task, "updatedAt"));
        });

        it('should throw 400 because of illegal taskId', async () => {
            const res1 = await request(app)
                .get(`/api/v1/tasks/-1`)
                .set("Authorization", `Bearer ${token}`);
            assert.equal(res1.status, 400);
            assert.equal(res1.body.error, "Invalid taskId");
            const res2 = await request(app)
                .get(`/api/v1/tasks/abc`)
                .set("Authorization", `Bearer ${token}`);
            assert.equal(res2.status, 400);
            assert.equal(res2.body.error, "Invalid taskId");
        });

        it("should throw 404 because of task not found", async () => {
            const res = await request(app)
                .get(`/api/v1/tasks/999`)
                .set("Authorization", `Bearer ${token}`);
            assert.equal(res.status, 404);
            assert.equal(res.body.error, "Task not found or unauthorized");
        });

        it("should throw 404 when getting another user task", async () => {
            const [otherToken] = await createUser(1);
            const res = await request(app)
                .get(`/api/v1/tasks/${taskId}`)
                .set("Authorization", `Bearer ${otherToken}`);

            assert.equal(res.status, 404);
            assert.equal(res.body.error, "Task not found or unauthorized");
        });
    });

    describe("listTasks", () => {
        it("should list tasks with default pagination (page=1, pageSize=10)", async () => {
            const extraTasks = await createTask(token, projectId, 11);
            const allTaskIds = [taskId, ...extraTasks.map((t) => t.id)];

            const res = await request(app)
                .get(`/api/v1/projects/${projectId}/tasks`)
                .set("Authorization", `Bearer ${token}`);

            assert.equal(res.status, 200);
            assert.strictEqual(res.body.success, true);
            assert.equal(res.body.data.tasks.length, 10);
            assert.deepEqual(
                res.body.data.tasks.map((t) => t.id),
                allTaskIds.slice(0, 10)
            );
            assert.deepEqual(res.body.data.tasks[0], {
                id: taskId,
                projectId,
                name: "Test task",
                description: "description",
                status: "pending",
                priority: "high",
                deadline: new Date("2026-11-28T18:00:00Z").toISOString()
            });
            assert.deepEqual(res.body.data.pagination, {
                page: 1,
                pageSize: 10,
                total: 12,
                totalPages: 2,
                hasNext: true,
                hasPrevious: false
            });
        });

        it("should paginate tasks across first, middle, last, and out-of-range pages", async () => {
            const extraTasks = await createTask(token, projectId, 11);
            const allTaskIds = [taskId, ...extraTasks.map((t) => t.id)];

            const page1 = await request(app)
                .get(`/api/v1/projects/${projectId}/tasks`)
                .query({ page: 1, pageSize: 5 })
                .set("Authorization", `Bearer ${token}`);
            assert.equal(page1.status, 200);
            assert.deepEqual(
                page1.body.data.tasks.map((t) => t.id),
                allTaskIds.slice(0, 5)
            );
            assert.deepEqual(page1.body.data.pagination, {
                page: 1,
                pageSize: 5,
                total: 12,
                totalPages: 3,
                hasNext: true,
                hasPrevious: false
            });

            const page2 = await request(app)
                .get(`/api/v1/projects/${projectId}/tasks`)
                .query({ page: 2, pageSize: 5 })
                .set("Authorization", `Bearer ${token}`);
            assert.equal(page2.status, 200);
            assert.deepEqual(
                page2.body.data.tasks.map((t) => t.id),
                allTaskIds.slice(5, 10)
            );
            assert.deepEqual(page2.body.data.pagination, {
                page: 2,
                pageSize: 5,
                total: 12,
                totalPages: 3,
                hasNext: true,
                hasPrevious: true
            });

            const page3 = await request(app)
                .get(`/api/v1/projects/${projectId}/tasks`)
                .query({ page: 3, pageSize: 5 })
                .set("Authorization", `Bearer ${token}`);
            assert.equal(page3.status, 200);
            assert.deepEqual(
                page3.body.data.tasks.map((t) => t.id),
                allTaskIds.slice(10, 12)
            );
            assert.deepEqual(page3.body.data.pagination, {
                page: 3,
                pageSize: 5,
                total: 12,
                totalPages: 3,
                hasNext: false,
                hasPrevious: true
            });

            const page4 = await request(app)
                .get(`/api/v1/projects/${projectId}/tasks`)
                .query({ page: 4, pageSize: 5 })
                .set("Authorization", `Bearer ${token}`);
            assert.equal(page4.status, 200);
            assert.deepEqual(page4.body.data.tasks, []);
            assert.deepEqual(page4.body.data.pagination, {
                page: 4,
                pageSize: 5,
                total: 12,
                totalPages: 3,
                hasNext: false,
                hasPrevious: true
            });
        });

        describe("keyword", () => {
            function search(keyword, filters = {}) {
                return request(app)
                    .get(`/api/v1/projects/${projectId}/tasks`)
                    .query({ keyword, ...filters })
                    .set("Authorization", `Bearer ${token}`);
            }

            it("should paginate matching names and descriptions within the project and priority", async () => {
                const [byName] = await createTask(token, projectId, 1, {
                    name: "修复登录页面", description: null, priority: "high"
                });
                const [byDescription] = await createTask(token, projectId, 1, {
                    name: "更新文案", description: "修改登录提示", priority: "high"
                });
                await createTask(token, projectId, 1, { description: "登录", priority: "low" });
                const [otherProject] = await createProject(token);
                await createTask(token, otherProject.id, 1, { description: "登录", priority: "high" });

                const filters = { priority: "high", sortBy: "id", sortOrder: "desc", pageSize: 1 };
                for (const [page, expectedId] of [[1, byDescription.id], [2, byName.id]]) {
                    const res = await search("  登录  ", { ...filters, page });
                    assert.equal(res.status, 200);
                    assert.deepEqual(res.body.data.tasks.map((task) => task.id), [expectedId]);
                    assert.deepEqual(res.body.data.pagination, {
                        page, pageSize: 1, total: 2, totalPages: 2,
                        hasNext: page === 1, hasPrevious: page === 2
                    });
                }
            });

            it("should treat LIKE wildcards, the escape character and quotes as literal text", async () => {
                const [match] = await createTask(token, projectId, 1, {
                    name: "O'Brien", description: "100%_done!"
                });

                for (const keyword of ["%", "_", "!", "O'Brien"]) {
                    const res = await search(keyword);
                    assert.equal(res.status, 200, keyword);
                    assert.deepEqual(res.body.data.tasks.map((task) => task.id), [match.id], keyword);
                    assert.equal(res.body.data.pagination.total, 1, keyword);
                }
            });

            it("should return zero totals when no task matches the keyword", async () => {
                const res = await search("missing");
                assert.equal(res.status, 200);
                assert.deepEqual(res.body.data.tasks, []);
                assert.deepEqual(res.body.data.pagination, {
                    page: 1, pageSize: 10, total: 0, totalPages: 0,
                    hasNext: false, hasPrevious: false
                });
            });

            it("should ignore empty and whitespace-only keywords", async () => {
                for (const keyword of ["", "   "]) {
                    const res = await search(keyword);
                    assert.equal(res.status, 200);
                    assert.deepEqual(res.body.data.tasks.map((task) => task.id), [taskId]);
                    assert.equal(res.body.data.pagination.total, 1);
                }
            });

            it("should accept 50 characters and reject longer or repeated keywords", async () => {
                const keyword = "a".repeat(50);
                const [match] = await createTask(token, projectId, 1, { description: keyword });
                const res = await search(keyword);
                assert.equal(res.status, 200);
                assert.deepEqual(res.body.data.tasks.map((task) => task.id), [match.id]);

                for (const invalid of [keyword + "a", ["one", "two"]]) {
                    const badRes = await search(invalid);
                    assert.equal(badRes.status, 400);
                    assert.equal(badRes.body.error[0].path, "keyword");
                }
            });
        });

        it("should return empty list and zero totals for a project without tasks", async () => {
            const [emptyProject] = await createProject(token, 1, { name: "Empty project" });

            const res = await request(app)
                .get(`/api/v1/projects/${emptyProject.id}/tasks`)
                .set("Authorization", `Bearer ${token}`);

            assert.equal(res.status, 200);
            assert.strictEqual(res.body.success, true);
            assert.deepEqual(res.body.data.tasks, []);
            assert.deepEqual(res.body.data.pagination, {
                page: 1,
                pageSize: 10,
                total: 0,
                totalPages: 0,
                hasNext: false,
                hasPrevious: false
            });
        });

        it("should only return tasks belonging to the requested project", async () => {
            const [otherProject] = await createProject(token, 1, { name: "Other project" });
            await createTask(token, otherProject.id, 3);

            const res = await request(app)
                .get(`/api/v1/projects/${projectId}/tasks`)
                .set("Authorization", `Bearer ${token}`);

            assert.equal(res.status, 200);
            assert.equal(res.body.data.tasks.length, 1);
            assert.equal(res.body.data.tasks[0].id, taskId);
            assert.equal(res.body.data.pagination.total, 1);
        });

        it("should accept pageSize=100 and reject pageSize=101 with 400", async () => {
            const okRes = await request(app)
                .get(`/api/v1/projects/${projectId}/tasks`)
                .query({ page: 1, pageSize: 100 })
                .set("Authorization", `Bearer ${token}`);
            assert.equal(okRes.status, 200);
            assert.equal(okRes.body.data.pagination.pageSize, 100);

            const badRes = await request(app)
                .get(`/api/v1/projects/${projectId}/tasks`)
                .query({ page: 1, pageSize: 101 })
                .set("Authorization", `Bearer ${token}`);
            assert.equal(badRes.status, 400);
            assert.equal(badRes.body.error, "invalid page or pageSize");
        });

        it("should throw 400 for invalid page or pageSize", async () => {
            const invalidQueries = [
                { page: 0 },
                { page: -1 },
                { page: "abc" },
                { page: 1.5 },
                { pageSize: 0 },
                { pageSize: -5 },
                { pageSize: "abc" },
                { pageSize: 2.5 }
            ];

            for (const query of invalidQueries) {
                const res = await request(app)
                    .get(`/api/v1/projects/${projectId}/tasks`)
                    .query(query)
                    .set("Authorization", `Bearer ${token}`);
                assert.equal(res.status, 400);
                assert.equal(res.body.error, "invalid page or pageSize");
            }
        });

        it("should throw 400 because of illegal projectId", async () => {
            const res1 = await request(app)
                .get("/api/v1/projects/abc/tasks")
                .set("Authorization", `Bearer ${token}`);
            assert.equal(res1.status, 400);
            assert.equal(res1.body.error, "Invalid projectId");

            const res2 = await request(app)
                .get("/api/v1/projects/-1/tasks")
                .set("Authorization", `Bearer ${token}`);
            assert.equal(res2.status, 400);
            assert.equal(res2.body.error, "Invalid projectId");
        });

        it("should throw 401 when missing Authorization header", async () => {
            const res = await request(app)
                .get(`/api/v1/projects/${projectId}/tasks`);

            assert.equal(res.status, 401);
            assert.equal(res.body.message, "Not Provided Authentication Token");
        });

        it("should throw 404 when project is not found or belongs to another user", async () => {
            const notFoundRes = await request(app)
                .get("/api/v1/projects/999999/tasks")
                .set("Authorization", `Bearer ${token}`);
            assert.equal(notFoundRes.status, 404);
            assert.equal(notFoundRes.body.error, "Project not found or unauthorized");

            const [otherToken] = await createUser(1);
            const otherUserRes = await request(app)
                .get(`/api/v1/projects/${projectId}/tasks`)
                .set("Authorization", `Bearer ${otherToken}`);
            assert.equal(otherUserRes.status, 404);
            assert.equal(otherUserRes.body.error, "Project not found or unauthorized");
        });
    });
    //
    // describe("deleteTask", () => {});
    //
    // describe("updateTask", () => {});

});