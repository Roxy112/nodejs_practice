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

    // describe("listTasks", () => {});
    //
    // describe("deleteTask", () => {});
    //
    // describe("updateTask", () => {});

});