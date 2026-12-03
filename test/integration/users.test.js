const assert = require("node:assert/strict");
const { describe, it, before, beforeEach, after } = require("node:test");
const request = require("supertest");

// Load .env.test and test guards before requiring app, db, redis, or tokens.
const { setupTestDb, cleanTestDb, teardownTestDb } = require("../helpers/testDb");
const { setupTestRedis, cleanTestRedis, teardownTestRedis } = require("../helpers/testRedis");

const app = require("../../src/app");
const { redis } = require("../../src/config/redis");
const userRepository = require("../../src/repositories/userRepository");
const sessionRepository = require("../../src/repositories/sessionRepository");
const {
    verifyAccessToken,
    verifyRefreshToken,
    hashToken,
    REFRESH_TTL,
} = require("../../src/utils/tokens");

const SESSION_KEY_PREFIX = "taskhub:refresh:session:";

function getSetCookieHeaders(res) {
    const raw = res.headers["set-cookie"];
    if (!raw) return [];
    return Array.isArray(raw) ? raw : [raw];
}

function findLastRefreshSetCookie(res) {
    const matches = getSetCookieHeaders(res).filter((cookie) =>
        cookie.startsWith("refreshToken=")
    );
    return matches.length > 0 ? matches[matches.length - 1] : null;
}

function parseSetCookie(setCookieHeader) {
    assert.ok(setCookieHeader, "Expected refreshToken Set-Cookie header to exist");
    const parts = setCookieHeader.split(";").map((part) => part.trim());
    const [pair, ...attrParts] = parts;
    const eqIdx = pair.indexOf("=");
    const name = pair.slice(0, eqIdx);
    const value = decodeURIComponent(pair.slice(eqIdx + 1));

    const attrs = {};
    for (const attr of attrParts) {
        const idx = attr.indexOf("=");
        if (idx === -1) {
            attrs[attr.toLowerCase()] = true;
        } else {
            attrs[attr.slice(0, idx).toLowerCase()] = attr.slice(idx + 1);
        }
    }

    return { name, value, pair, attrs };
}

async function registerUser({
    name = "Alice",
    account = "alice@example.com",
    password = "Password123",
} = {}) {
    const res = await request(app)
        .post("/api/v1/auth/register")
        .send({ name, account, password });
    assert.equal(res.status, 201, `Register failed: ${JSON.stringify(res.body)}`);
    return res.body.data;
}

async function loginUser({
    account = "alice@example.com",
    password = "Password123",
} = {}) {
    const res = await request(app)
        .post("/api/v1/auth/login")
        .send({ account, password });
    assert.equal(res.status, 200, `Login failed: ${JSON.stringify(res.body)}`);

    const cookie = parseSetCookie(findLastRefreshSetCookie(res));
    const payload = verifyRefreshToken(cookie.value);
    assert.ok(payload, "Expected login refreshToken to be a valid refresh JWT");

    return {
        user: res.body.user,
        accessToken: res.body.accessToken,
        refreshToken: cookie.value,
        cookiePair: cookie.pair,
        cookieAttrs: cookie.attrs,
        payload,
    };
}

describe("PATCH /api/v1/users/me/password (Session Revocation)", () => {
    before(async () => {
        await setupTestDb();
        await setupTestRedis();
    });

    beforeEach(async () => {
        await cleanTestDb();
        await cleanTestRedis();
    });

    after(async () => {
        await teardownTestRedis();
        await teardownTestDb();
    });

    it("should increment auth_version, revoke old refreshToken, and issue usable new refreshToken and accessToken", async () => {
        const account = "single@example.com";
        const oldPassword = "Password123";
        const newPassword = "NewPassword456";

        await registerUser({ name: "Alice", account, password: oldPassword });
        const initial = await loginUser({ account, password: oldPassword });
        const beforeUser = await userRepository.getUserById(initial.user.id);
        const beforeVersion = beforeUser.auth_version;

        const changeRes = await request(app)
            .patch("/api/v1/users/me/password")
            .set("Authorization", `Bearer ${initial.accessToken}`)
            .send({ oldPassword, password: newPassword });

        assert.equal(changeRes.status, 200);
        assert.equal(changeRes.body.success, true);
        assert.equal(typeof changeRes.body.accessToken, "string");

        const newAccessPayload = verifyAccessToken(changeRes.body.accessToken);
        assert.equal(Number(newAccessPayload.sub), initial.user.id);

        const meRes = await request(app)
            .get("/api/v1/users/me")
            .set("Authorization", `Bearer ${changeRes.body.accessToken}`);
        assert.equal(meRes.status, 200);
        assert.equal(meRes.body.data.id, initial.user.id);

        const newCookie = parseSetCookie(findLastRefreshSetCookie(changeRes));
        assert.notEqual(newCookie.value, "");
        assert.notEqual(newCookie.value, initial.refreshToken);
        assert.equal(newCookie.attrs.httponly, true);
        assert.equal(String(newCookie.attrs.samesite).toLowerCase(), "lax");
        assert.equal(newCookie.attrs.path, "/api/v1/auth");
        assert.equal(Number(newCookie.attrs["max-age"]), REFRESH_TTL);

        const newRefreshPayload = verifyRefreshToken(newCookie.value);
        assert.ok(newRefreshPayload);
        assert.equal(Number(newRefreshPayload.sub), initial.user.id);
        assert.notEqual(newRefreshPayload.sid, initial.payload.sid);
        assert.notEqual(newRefreshPayload.jti, initial.payload.jti);

        const afterUser = await userRepository.getUserById(initial.user.id);
        assert.equal(afterUser.auth_version, beforeVersion + 1);

        const newSession = await sessionRepository.getSession(newRefreshPayload.sid);
        assert.ok(newSession);
        assert.equal(newSession.userId, initial.user.id);
        assert.equal(newSession.jti, newRefreshPayload.jti);
        assert.equal(newSession.tokenHash, hashToken(newCookie.value));
        assert.equal(newSession.authVersion, beforeVersion + 1);

        // Old refreshToken must be rejected due to auth_version mismatch
        const oldRefreshRes = await request(app)
            .post("/api/v1/auth/refresh")
            .set("Cookie", [initial.cookiePair]);
        assert.equal(oldRefreshRes.status, 401);
        assert.equal(oldRefreshRes.body.error, "auth version expired");

        // New refreshToken must refresh and rotate cleanly
        const newRefreshRes = await request(app)
            .post("/api/v1/auth/refresh")
            .set("Cookie", [newCookie.pair]);
        assert.equal(newRefreshRes.status, 200);
        assert.equal(newRefreshRes.body.success, true);
        assert.equal(typeof newRefreshRes.body.accessToken, "string");

        const rotatedCookie = parseSetCookie(findLastRefreshSetCookie(newRefreshRes));
        const rotatedPayload = verifyRefreshToken(rotatedCookie.value);
        assert.ok(rotatedPayload);
        assert.equal(rotatedPayload.sid, newRefreshPayload.sid);
        assert.notEqual(rotatedPayload.jti, newRefreshPayload.jti);

        const rotatedSession = await sessionRepository.getSession(newRefreshPayload.sid);
        assert.ok(rotatedSession);
        assert.equal(rotatedSession.authVersion, beforeVersion + 1);

        // Old password can no longer login; new password works
        const oldLoginRes = await request(app)
            .post("/api/v1/auth/login")
            .send({ account, password: oldPassword });
        assert.equal(oldLoginRes.status, 401);

        const relogin = await loginUser({ account, password: newPassword });
        const reloginRefresh = await request(app)
            .post("/api/v1/auth/refresh")
            .set("Cookie", [relogin.cookiePair]);
        assert.equal(reloginRefresh.status, 200);
    });

    it("should revoke all active login sessions across multiple devices (including rotated sessions)", async () => {
        const account = "multi@example.com";
        const oldPassword = "Password123";
        const newPassword = "NewPassword789";

        await registerUser({ name: "Multi Device", account, password: oldPassword });

        // Device A uses supertest.agent to simulate a browser cookie jar
        const agentA = request.agent(app);
        const loginARes = await agentA
            .post("/api/v1/auth/login")
            .send({ account, password: oldPassword });
        assert.equal(loginARes.status, 200);
        const deviceAOldCookie = parseSetCookie(findLastRefreshSetCookie(loginARes));
        const deviceAAccessToken = loginARes.body.accessToken;

        // Device B logs in and rotates its refresh token once before password change
        const deviceB = await loginUser({ account, password: oldPassword });
        const deviceBRotateRes = await request(app)
            .post("/api/v1/auth/refresh")
            .set("Cookie", [deviceB.cookiePair]);
        assert.equal(deviceBRotateRes.status, 200);
        const deviceBRotatedCookie = parseSetCookie(findLastRefreshSetCookie(deviceBRotateRes));

        // Device C logs in separately
        const deviceC = await loginUser({ account, password: oldPassword });

        // Device A changes password
        const changeRes = await agentA
            .patch("/api/v1/users/me/password")
            .set("Authorization", `Bearer ${deviceAAccessToken}`)
            .send({ oldPassword, password: newPassword });
        assert.equal(changeRes.status, 200);

        // All prior sessions (A old, B rotated, C old) must be revoked
        for (const staleCookiePair of [
            deviceAOldCookie.pair,
            deviceBRotatedCookie.pair,
            deviceC.cookiePair,
        ]) {
            const staleRes = await request(app)
                .post("/api/v1/auth/refresh")
                .set("Cookie", [staleCookiePair]);
            assert.equal(staleRes.status, 401);
            assert.equal(staleRes.body.error, "auth version expired");
        }

        // Device A's newly issued cookie in agentA must remain valid for refresh
        const agentARefresh = await agentA.post("/api/v1/auth/refresh");
        assert.equal(agentARefresh.status, 200);
        assert.equal(agentARefresh.body.success, true);

        const meRes = await agentA
            .get("/api/v1/users/me")
            .set("Authorization", `Bearer ${agentARefresh.body.accessToken}`);
        assert.equal(meRes.status, 200);
        assert.equal(meRes.body.data.account, account);
    });

    it("should not affect auth_version or active sessions of other users", async () => {
        await registerUser({
            name: "User A",
            account: "usera@example.com",
            password: "Password123",
        });
        await registerUser({
            name: "User B",
            account: "userb@example.com",
            password: "Password123",
        });

        const sessionA = await loginUser({ account: "usera@example.com", password: "Password123" });
        const sessionB = await loginUser({ account: "userb@example.com", password: "Password123" });
        const userBBefore = await userRepository.getUserById(sessionB.user.id);

        const changeARes = await request(app)
            .patch("/api/v1/users/me/password")
            .set("Authorization", `Bearer ${sessionA.accessToken}`)
            .send({ oldPassword: "Password123", password: "NewPassA456" });
        assert.equal(changeARes.status, 200);

        const refreshARes = await request(app)
            .post("/api/v1/auth/refresh")
            .set("Cookie", [sessionA.cookiePair]);
        assert.equal(refreshARes.status, 401);

        const userBAfter = await userRepository.getUserById(sessionB.user.id);
        assert.equal(userBAfter.auth_version, userBBefore.auth_version);

        const refreshBRes = await request(app)
            .post("/api/v1/auth/refresh")
            .set("Cookie", [sessionB.cookiePair]);
        assert.equal(refreshBRes.status, 200);

        const meBRes = await request(app)
            .get("/api/v1/users/me")
            .set("Authorization", `Bearer ${refreshBRes.body.accessToken}`);
        assert.equal(meBRes.status, 200);
        assert.equal(meBRes.body.data.id, sessionB.user.id);
    });

    it("should revoke prior sessions on consecutive password changes", async () => {
        const account = "chain.pwd@example.com";
        await registerUser({ name: "Chain", account, password: "Password111" });
        const session1 = await loginUser({ account, password: "Password111" });
        const beforeVersion = (await userRepository.getUserById(session1.user.id)).auth_version;

        const change1 = await request(app)
            .patch("/api/v1/users/me/password")
            .set("Authorization", `Bearer ${session1.accessToken}`)
            .send({ oldPassword: "Password111", password: "Password222" });
        assert.equal(change1.status, 200);
        const cookie2 = parseSetCookie(findLastRefreshSetCookie(change1));

        const change2 = await request(app)
            .patch("/api/v1/users/me/password")
            .set("Authorization", `Bearer ${change1.body.accessToken}`)
            .send({ oldPassword: "Password222", password: "Password333" });
        assert.equal(change2.status, 200);
        const cookie3 = parseSetCookie(findLastRefreshSetCookie(change2));

        const afterVersion = (await userRepository.getUserById(session1.user.id)).auth_version;
        assert.equal(afterVersion, beforeVersion + 2);

        for (const stalePair of [session1.cookiePair, cookie2.pair]) {
            const staleRes = await request(app)
                .post("/api/v1/auth/refresh")
                .set("Cookie", [stalePair]);
            assert.equal(staleRes.status, 401);
            assert.equal(staleRes.body.error, "auth version expired");
        }

        const validRes = await request(app)
            .post("/api/v1/auth/refresh")
            .set("Cookie", [cookie3.pair]);
        assert.equal(validRes.status, 200);
    });

    it("should preserve existing sessions and auth_version when password change fails", async () => {
        const account = "failed.pwd@example.com";
        await registerUser({ name: "Fail Case", account, password: "Password123" });
        const session = await loginUser({ account, password: "Password123" });
        const beforeVersion = (await userRepository.getUserById(session.user.id)).auth_version;

        // Wrong oldPassword
        const wrongOldRes = await request(app)
            .patch("/api/v1/users/me/password")
            .set("Authorization", `Bearer ${session.accessToken}`)
            .send({ oldPassword: "WrongOld123", password: "NewValid456" });
        assert.equal(wrongOldRes.status, 401);
        assert.equal(findLastRefreshSetCookie(wrongOldRes), null);

        // Same as oldPassword
        const samePwdRes = await request(app)
            .patch("/api/v1/users/me/password")
            .set("Authorization", `Bearer ${session.accessToken}`)
            .send({ oldPassword: "Password123", password: "Password123" });
        assert.equal(samePwdRes.status, 400);
        assert.equal(findLastRefreshSetCookie(samePwdRes), null);

        // Weak new password (schema validation failure)
        const weakPwdRes = await request(app)
            .patch("/api/v1/users/me/password")
            .set("Authorization", `Bearer ${session.accessToken}`)
            .send({ oldPassword: "Password123", password: "weak" });
        assert.equal(weakPwdRes.status, 400);
        assert.equal(findLastRefreshSetCookie(weakPwdRes), null);

        // Missing Authorization header
        const unauthRes = await request(app)
            .patch("/api/v1/users/me/password")
            .send({ oldPassword: "Password123", password: "NewValid456" });
        assert.equal(unauthRes.status, 401);
        assert.equal(findLastRefreshSetCookie(unauthRes), null);

        const afterVersion = (await userRepository.getUserById(session.user.id)).auth_version;
        assert.equal(afterVersion, beforeVersion);

        const refreshRes = await request(app)
            .post("/api/v1/auth/refresh")
            .set("Cookie", [session.cookiePair]);
        assert.equal(refreshRes.status, 200);
    });

    it("should allow only one request to succeed during concurrent password changes via optimistic locking", async (t) => {
        const account = "concurrent.pwd@example.com";
        const oldPassword = "Password123";
        const passwordA = "NewPasswordA1";
        const passwordB = "NewPasswordB2";

        await registerUser({ name: "Concurrent User", account, password: oldPassword });
        const initial = await loginUser({ account, password: oldPassword });
        const beforeVersion = (await userRepository.getUserById(initial.user.id)).auth_version;

        // Synchronize the initial user read so both requests observe the same auth_version
        // and race on the real SQL UPDATE ... WHERE id = ? AND auth_version = ?.
        const originalGetUserById = userRepository.getUserById;
        let initialReads = 0;
        let releaseBoth;
        const bothRead = new Promise((resolve) => {
            releaseBoth = resolve;
        });

        t.mock.method(userRepository, "getUserById", async (...args) => {
            const user = await originalGetUserById(...args);
            if (args[0] === initial.user.id && initialReads < 2) {
                initialReads += 1;
                if (initialReads === 2) {
                    releaseBoth();
                } else {
                    const timer = setTimeout(releaseBoth, 5000);
                    timer.unref();
                    await bothRead;
                    clearTimeout(timer);
                }
            }
            return user;
        });

        const [resA, resB] = await Promise.all([
            request(app)
                .patch("/api/v1/users/me/password")
                .set("Authorization", `Bearer ${initial.accessToken}`)
                .send({ oldPassword, password: passwordA }),
            request(app)
                .patch("/api/v1/users/me/password")
                .set("Authorization", `Bearer ${initial.accessToken}`)
                .send({ oldPassword, password: passwordB }),
        ]);

        assert.equal(initialReads, 2, "Expected both requests to read the initial user snapshot");
        const statuses = [resA.status, resB.status].sort((a, b) => a - b);
        assert.deepEqual(statuses, [200, 409]);

        const aWon = resA.status === 200;
        const winnerRes = aWon ? resA : resB;
        const loserRes = aWon ? resB : resA;
        const winnerPassword = aWon ? passwordA : passwordB;
        const loserPassword = aWon ? passwordB : passwordA;

        // Losing request must fail with 409 and must not issue a refresh cookie
        assert.equal(loserRes.status, 409);
        assert.equal(loserRes.body.error, "The user information has been modified");
        assert.equal(findLastRefreshSetCookie(loserRes), null);

        // Winning request must issue valid tokens and increment auth_version exactly once
        assert.equal(winnerRes.body.success, true);
        assert.equal(Number(verifyAccessToken(winnerRes.body.accessToken).sub), initial.user.id);

        const winnerCookie = parseSetCookie(findLastRefreshSetCookie(winnerRes));
        const winnerRefreshPayload = verifyRefreshToken(winnerCookie.value);
        assert.ok(winnerRefreshPayload);
        assert.equal(Number(winnerRefreshPayload.sub), initial.user.id);

        const afterUser = await userRepository.getUserById(initial.user.id);
        assert.equal(afterUser.auth_version, beforeVersion + 1);

        const winnerSession = await sessionRepository.getSession(winnerRefreshPayload.sid);
        assert.ok(winnerSession);
        assert.equal(winnerSession.userId, initial.user.id);
        assert.equal(winnerSession.tokenHash, hashToken(winnerCookie.value));
        assert.equal(winnerSession.authVersion, beforeVersion + 1);

        // Only the initial session and the winning session should exist in Redis
        const sessionKeys = await redis.keys(`${SESSION_KEY_PREFIX}*`);
        assert.deepEqual(
            sessionKeys.sort(),
            [
                `${SESSION_KEY_PREFIX}${initial.payload.sid}`,
                `${SESSION_KEY_PREFIX}${winnerRefreshPayload.sid}`,
            ].sort()
        );

        // Old refresh token is revoked; winner refresh token works
        const staleRefreshRes = await request(app)
            .post("/api/v1/auth/refresh")
            .set("Cookie", [initial.cookiePair]);
        assert.equal(staleRefreshRes.status, 401);
        assert.equal(staleRefreshRes.body.error, "auth version expired");

        const winnerRefreshRes = await request(app)
            .post("/api/v1/auth/refresh")
            .set("Cookie", [winnerCookie.pair]);
        assert.equal(winnerRefreshRes.status, 200);

        // Only the winning password should succeed on login
        const oldLoginRes = await request(app)
            .post("/api/v1/auth/login")
            .send({ account, password: oldPassword });
        assert.equal(oldLoginRes.status, 401);

        const loserLoginRes = await request(app)
            .post("/api/v1/auth/login")
            .send({ account, password: loserPassword });
        assert.equal(loserLoginRes.status, 401);

        const winnerLoginRes = await request(app)
            .post("/api/v1/auth/login")
            .send({ account, password: winnerPassword });
        assert.equal(winnerLoginRes.status, 200);
    });
});
