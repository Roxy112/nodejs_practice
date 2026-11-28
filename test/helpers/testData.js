const assert = require("node:assert/strict");
const request = require("supertest");

// Ensure .env.test and the _test DB guard are loaded before src/app initializes db pool.
require("./testDb");
const app = require("../../src/app");

const PRIORITIES = ["low", "medium", "high", "urgent"];

let userSeq = 0;
let projectSeq = 0;
let taskSeq = 0;

function resetUserSeq() {
    userSeq = 0;
}

function resetSeq() {
    userSeq = 0;
    projectSeq = 0;
    taskSeq = 0;
}

function omitUndefined(obj) {
    return Object.fromEntries(
        Object.entries(obj).filter(([, value]) => value !== undefined)
    );
}

async function createUser(num = 1) {
    assert.ok(
        Number.isInteger(num) && num >= 0,
        "createUser: n must be a non-negative integer"
    );

    const tokens = [];

    for (let i = 0; i < num; i++) {
        const idx = userSeq++;
        const name = `test${idx}123`;
        const account = `test${idx}@test.com`;
        const password = `Test${idx}123456`;

        const registerRes = await request(app)
            .post("/api/v1/auth/register")
            .send({
                name,
                account,
                password
            });
        assert.equal(
            registerRes.status,
            201,
            `Failed to register ${account}: ${JSON.stringify(registerRes.body)}`
        );

        const loginRes = await request(app)
            .post("/api/v1/auth/login")
            .send({ account, password });
        assert.equal(
            loginRes.status,
            200,
            `Failed to login ${account}: ${JSON.stringify(loginRes.body)}`
        );

        tokens.push(loginRes.body.accessToken);
    }

    return tokens;
}

async function createProject(token, num = 1, overrides = {}) {
    assert.ok(
        typeof token === "string" && token.length > 0,
        "createProject: token must be a non-empty string"
    );
    assert.ok(
        Number.isInteger(num) && num >= 0,
        "createProject: num must be a non-negative integer"
    );

    const projects = [];

    for (let i = 0; i < num; i++) {
        const idx = projectSeq++;
        const payload = omitUndefined({
            name: `Project ${idx}`,
            description: `Project ${idx} desc`,
            ...overrides
        });

        const res = await request(app)
            .post("/api/v1/projects")
            .set("Authorization", `Bearer ${token}`)
            .send(payload);
        assert.equal(
            res.status,
            201,
            `Failed to create project ${payload.name}: ${JSON.stringify(res.body)}`
        );

        projects.push(res.body.data);
    }

    return projects;
}

async function createTask(token, projectId, num = 1, overrides = {}) {
    assert.ok(
        typeof token === "string" && token.length > 0,
        "createTask: token must be a non-empty string"
    );
    assert.ok(
        Number.isInteger(projectId) && projectId > 0,
        "createTask: projectId must be a positive integer"
    );
    assert.ok(
        Number.isInteger(num) && num >= 0,
        "createTask: num must be a non-negative integer"
    );

    const { status, ...taskOverrides } = overrides;
    const tasks = [];

    for (let i = 0; i < num; i++) {
        const idx = taskSeq++;
        const day = String(10 + (idx % 18)).padStart(2, "0");
        const payload = omitUndefined({
            name: `Task ${idx}`,
            description: `Task ${idx} desc`,
            priority: PRIORITIES[idx % PRIORITIES.length],
            deadline: `2026-11-${day}T18:00:00Z`,
            ...taskOverrides
        });

        const res = await request(app)
            .post(`/api/v1/projects/${projectId}/tasks`)
            .set("Authorization", `Bearer ${token}`)
            .send(payload);
        assert.equal(
            res.status,
            201,
            `Failed to create task ${payload.name}: ${JSON.stringify(res.body)}`
        );

        let created = res.body.data;

        // POST /tasks always sets status to "pending"; patch when another status is requested.
        if (status !== undefined && status !== "pending") {
            const patchRes = await request(app)
                .patch(`/api/v1/tasks/${created.id}`)
                .set("Authorization", `Bearer ${token}`)
                .send({ status });
            assert.equal(
                patchRes.status,
                200,
                `Failed to update task ${created.id} status: ${JSON.stringify(patchRes.body)}`
            );
            created = patchRes.body.data.task;
        }

        tasks.push(created);
    }

    return tasks;
}

module.exports = {
    resetSeq,
    resetUserSeq,
    createUser,
    createProject,
    createTask
};
