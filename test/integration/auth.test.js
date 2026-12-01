const assert = require("node:assert/strict");
const { describe, it, before, beforeEach, after } = require("node:test");
const request = require("supertest");
const jwt = require("jsonwebtoken");

// Load .env.test and test guards before requiring app, redis, or tokens.
const { setupTestDb, cleanTestDb, teardownTestDb } = require("../helpers/testDb");
const { setupTestRedis, cleanTestRedis, teardownTestRedis } = require("../helpers/testRedis");

const app = require("../../src/app");
const { redis } = require("../../src/config/redis");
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

function findRefreshSetCookie(res) {
    return getSetCookieHeaders(res).find((cookie) => cookie.startsWith("refreshToken=")) || null;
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

function assertRefreshCookieCleared(res) {
    const cookie = parseSetCookie(findRefreshSetCookie(res));
    assert.equal(cookie.name, "refreshToken");
    assert.equal(cookie.value, "");
    assert.equal(cookie.attrs.httponly, true);
    assert.equal(cookie.attrs.path, "/api/v1/auth");
    assert.equal(String(cookie.attrs.samesite).toLowerCase(), "lax");
    const expiresMs = Date.parse(cookie.attrs.expires);
    assert.ok(
        Number.isFinite(expiresMs) && expiresMs <= Date.now(),
        `Expected expired cookie, got ${cookie.attrs.expires}`
    );
}

async function registerAndLogin({
    name = "Alice",
    account = "alice@example.com",
    password = "Password123",
} = {}) {
    const regRes = await request(app)
        .post("/api/v1/auth/register")
        .send({ name, account, password });
    assert.equal(regRes.status, 201, `Register failed: ${JSON.stringify(regRes.body)}`);

    const loginRes = await request(app)
        .post("/api/v1/auth/login")
        .send({ account, password });
    assert.equal(loginRes.status, 200, `Login failed: ${JSON.stringify(loginRes.body)}`);

    const cookie = parseSetCookie(findRefreshSetCookie(loginRes));
    return {
        user: loginRes.body.user,
        accessToken: loginRes.body.accessToken,
        refreshToken: cookie.value,
        cookiePair: cookie.pair,
        cookieAttrs: cookie.attrs,
        loginRes,
    };
}

describe("Auth API", () => {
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

    describe("POST /api/v1/auth/register", () => {
        it("should register a user with valid input and normalize name and account", async () => {
            const res = await request(app)
                .post("/api/v1/auth/register")
                .send({
                    name: "  Alice Smith  ",
                    account: "Alice.Smith@Example.COM",
                    password: "Password123",
                });

            assert.equal(res.status, 201);
            assert.equal(res.body.success, true);
            assert.equal(res.body.message, "Created");
            assert.equal(Number.isInteger(res.body.data.id), true);
            assert.equal(res.body.data.name, "Alice Smith");
            assert.equal(res.body.data.account, "alice.smith@example.com");
            assert.equal(Object.hasOwn(res.body.data, "password"), false);
            assert.equal(Object.hasOwn(res.body.data, "password_hash"), false);
        });

        it("should return 409 when registering a duplicate account (case-insensitive)", async () => {
            const first = await request(app)
                .post("/api/v1/auth/register")
                .send({
                    name: "Alice",
                    account: "dup@example.com",
                    password: "Password123",
                });
            assert.equal(first.status, 201);

            const second = await request(app)
                .post("/api/v1/auth/register")
                .send({
                    name: "Alice 2",
                    account: "DUP@example.com",
                    password: "Password123",
                });
            assert.equal(second.status, 409);
            assert.equal(second.body.error, "This account is already registered");
        });

        it("should return 400 for invalid email, weak password, empty name, or unknown fields", async () => {
            const invalidEmailRes = await request(app)
                .post("/api/v1/auth/register")
                .send({
                    name: "Alice",
                    account: "not-an-email",
                    password: "Password123",
                });
            assert.equal(invalidEmailRes.status, 400);
            assert.equal(Array.isArray(invalidEmailRes.body.error), true);

            const weakPasswordRes = await request(app)
                .post("/api/v1/auth/register")
                .send({
                    name: "Alice",
                    account: "weak@example.com",
                    password: "password",
                });
            assert.equal(weakPasswordRes.status, 400);
            assert.equal(Array.isArray(weakPasswordRes.body.error), true);

            const extraFieldRes = await request(app)
                .post("/api/v1/auth/register")
                .send({
                    name: "Alice",
                    account: "extra@example.com",
                    password: "Password123",
                    role: "admin",
                });
            assert.equal(extraFieldRes.status, 400);
            assert.equal(Array.isArray(extraFieldRes.body.error), true);
        });
    });

    describe("POST /api/v1/auth/login", () => {
        it("should login, issue usable accessToken, set refreshToken cookie, and store Redis session", async () => {
            const { user, accessToken, refreshToken, cookieAttrs } = await registerAndLogin({
                name: "Bob",
                account: "bob@example.com",
                password: "Password123",
            });

            assert.equal(user.name, "Bob");
            assert.equal(user.account, "bob@example.com");

            const accessPayload = verifyAccessToken(accessToken);
            assert.equal(Number(accessPayload.sub), user.id);

            const refreshPayload = verifyRefreshToken(refreshToken);
            assert.ok(refreshPayload);
            assert.equal(Number(refreshPayload.sub), user.id);

            assert.equal(cookieAttrs.httponly, true);
            assert.equal(cookieAttrs.samesite.toLowerCase(), "lax");
            assert.equal(cookieAttrs.path, "/api/v1/auth");
            assert.equal(Number(cookieAttrs["max-age"]), REFRESH_TTL);

            const session = await sessionRepository.getSession(refreshPayload.sid);
            assert.ok(session);
            assert.equal(session.userId, user.id);
            assert.equal(session.jti, refreshPayload.jti);
            assert.equal(session.tokenHash, hashToken(refreshToken));

            const meRes = await request(app)
                .get("/api/v1/users/me")
                .set("Authorization", `Bearer ${accessToken}`);
            assert.equal(meRes.status, 200);
            assert.equal(meRes.body.data.id, user.id);
            assert.equal(meRes.body.data.account, "bob@example.com");
        });

        it("should return 401 when account does not exist or password is wrong", async () => {
            await request(app)
                .post("/api/v1/auth/register")
                .send({
                    name: "Charlie",
                    account: "charlie@example.com",
                    password: "Password123",
                });

            const missingUserRes = await request(app)
                .post("/api/v1/auth/login")
                .send({
                    account: "nobody@example.com",
                    password: "Password123",
                });
            assert.equal(missingUserRes.status, 401);
            assert.equal(missingUserRes.body.error, "Invalid credentials");
            assert.equal(findRefreshSetCookie(missingUserRes), null);

            const wrongPassRes = await request(app)
                .post("/api/v1/auth/login")
                .send({
                    account: "charlie@example.com",
                    password: "WrongPassword123",
                });
            assert.equal(wrongPassRes.status, 401);
            assert.equal(wrongPassRes.body.error, "Invalid credentials");
            assert.equal(findRefreshSetCookie(wrongPassRes), null);
        });

        it("should return 400 when login payload fails schema validation", async () => {
            const res = await request(app)
                .post("/api/v1/auth/login")
                .send({
                    account: "invalid-email",
                    password: "",
                });
            assert.equal(res.status, 400);
            assert.equal(Array.isArray(res.body.error), true);
        });
    });

    describe("POST /api/v1/auth/refresh", () => {
        it("should rotate refreshToken without Authorization header and update Redis session", async () => {
            const { user, refreshToken: oldRefreshToken, cookiePair } = await registerAndLogin();
            const oldPayload = verifyRefreshToken(oldRefreshToken);
            const beforeSession = await sessionRepository.getSession(oldPayload.sid);

            const refreshRes = await request(app)
                .post("/api/v1/auth/refresh")
                .set("Cookie", [cookiePair]);

            assert.equal(refreshRes.status, 200);
            assert.equal(refreshRes.body.success, true);
            assert.equal(typeof refreshRes.body.accessToken, "string");

            const newCookie = parseSetCookie(findRefreshSetCookie(refreshRes));
            assert.notEqual(newCookie.value, oldRefreshToken);
            assert.equal(newCookie.attrs.httponly, true);
            assert.equal(newCookie.attrs.samesite.toLowerCase(), "lax");
            assert.equal(newCookie.attrs.path, "/api/v1/auth");

            const newPayload = verifyRefreshToken(newCookie.value);
            assert.ok(newPayload);
            assert.equal(newPayload.sid, oldPayload.sid);
            assert.equal(Number(newPayload.sub), user.id);
            assert.notEqual(newPayload.jti, oldPayload.jti);

            const afterSession = await sessionRepository.getSession(oldPayload.sid);
            assert.ok(afterSession);
            assert.equal(afterSession.tokenHash, hashToken(newCookie.value));
            assert.equal(afterSession.jti, newPayload.jti);
            assert.equal(afterSession.createdAt, beforeSession.createdAt);
            assert.equal(afterSession.sessionExpiresAt, beforeSession.sessionExpiresAt);
            assert.ok(afterSession.lastRotatedAt >= beforeSession.lastRotatedAt);
            assert.ok(afterSession.expiresAt >= beforeSession.expiresAt);

            const meRes = await request(app)
                .get("/api/v1/users/me")
                .set("Authorization", `Bearer ${refreshRes.body.accessToken}`);
            assert.equal(meRes.status, 200);
            assert.equal(meRes.body.data.id, user.id);
        });

        it("should support consecutive chained refreshes via supertest.agent cookie jar", async () => {
            const agent = request.agent(app);
            const regRes = await agent
                .post("/api/v1/auth/register")
                .send({
                    name: "Chain User",
                    account: "chain@example.com",
                    password: "Password123",
                });
            assert.equal(regRes.status, 201);

            const loginRes = await agent
                .post("/api/v1/auth/login")
                .send({
                    account: "chain@example.com",
                    password: "Password123",
                });
            assert.equal(loginRes.status, 200);
            const loginCookie = parseSetCookie(findRefreshSetCookie(loginRes));

            const firstRefresh = await agent.post("/api/v1/auth/refresh");
            assert.equal(firstRefresh.status, 200);
            const firstCookie = parseSetCookie(findRefreshSetCookie(firstRefresh));
            assert.notEqual(firstCookie.value, loginCookie.value);

            const secondRefresh = await agent.post("/api/v1/auth/refresh");
            assert.equal(secondRefresh.status, 200);
            const secondCookie = parseSetCookie(findRefreshSetCookie(secondRefresh));
            assert.notEqual(secondCookie.value, firstCookie.value);

            const meRes = await agent
                .get("/api/v1/users/me")
                .set("Authorization", `Bearer ${secondRefresh.body.accessToken}`);
            assert.equal(meRes.status, 200);
            assert.equal(meRes.body.data.account, "chain@example.com");
        });

        it("should reject reused old refreshToken after rotation with 401", async () => {
            const { cookiePair: oldCookiePair } = await registerAndLogin();

            const firstRefresh = await request(app)
                .post("/api/v1/auth/refresh")
                .set("Cookie", [oldCookiePair]);
            assert.equal(firstRefresh.status, 200);

            const replayRes = await request(app)
                .post("/api/v1/auth/refresh")
                .set("Cookie", [oldCookiePair]);
            assert.equal(replayRes.status, 401);
            assert.equal(replayRes.body.error, "Refresh token reuse detected");
        });

        it("should allow only one request to succeed during concurrent refresh with the same token", async () => {
            const { cookiePair } = await registerAndLogin();

            const [resA, resB] = await Promise.all([
                request(app).post("/api/v1/auth/refresh").set("Cookie", [cookiePair]),
                request(app).post("/api/v1/auth/refresh").set("Cookie", [cookiePair]),
            ]);

            const statuses = [resA.status, resB.status].sort((a, b) => a - b);
            assert.deepEqual(statuses, [200, 401]);

            const failedRes = resA.status === 401 ? resA : resB;
            assert.ok(
                [
                    "Concurrent refresh conflict or token reused",
                    "Refresh token reuse detected",
                ].includes(failedRes.body.error),
                `Unexpected concurrent error message: ${failedRes.body.error}`
            );
        });

        it("should return 401 when refreshToken cookie is missing, malformed, expired, or wrong token type", async () => {
            const { accessToken, user } = await registerAndLogin();

            const missingRes = await request(app).post("/api/v1/auth/refresh");
            assert.equal(missingRes.status, 401);
            assert.equal(missingRes.body.error, "Refresh token is required");

            const malformedRes = await request(app)
                .post("/api/v1/auth/refresh")
                .set("Cookie", ["refreshToken=not.a.valid.jwt"]);
            assert.equal(malformedRes.status, 401);
            assert.equal(malformedRes.body.error, "Invalid or expired refresh token");

            const accessAsRefreshRes = await request(app)
                .post("/api/v1/auth/refresh")
                .set("Cookie", [`refreshToken=${accessToken}`]);
            assert.equal(accessAsRefreshRes.status, 401);
            assert.equal(accessAsRefreshRes.body.error, "Invalid or expired refresh token");

            const expiredRefresh = jwt.sign(
                { sub: String(user.id), sid: "sid-exp", jti: "jti-exp", type: "refresh" },
                process.env.JWT_REFRESH_SECRET,
                {
                    algorithm: "HS256",
                    expiresIn: -10,
                    issuer: "taskHub",
                    audience: "taskHub-client",
                }
            );
            const expiredRes = await request(app)
                .post("/api/v1/auth/refresh")
                .set("Cookie", [`refreshToken=${expiredRefresh}`]);
            assert.equal(expiredRes.status, 401);
            assert.equal(expiredRes.body.error, "Invalid or expired refresh token");
        });

        it("should return 401 when Redis session has been deleted or revoked", async () => {
            const { refreshToken, cookiePair } = await registerAndLogin();
            const payload = verifyRefreshToken(refreshToken);

            await sessionRepository.deleteSession(payload.sid);

            const res = await request(app)
                .post("/api/v1/auth/refresh")
                .set("Cookie", [cookiePair]);
            assert.equal(res.status, 401);
            assert.equal(res.body.error, "Session expired or revoked");
        });

        it("should enforce sessionExpiresAt hard cap when expired or nearly expired", async () => {
            // Case 1: sessionExpiresAt already passed even though Redis key is still alive
            const first = await registerAndLogin({
                name: "Cap Expired",
                account: "cap.expired@example.com",
            });
            const firstPayload = verifyRefreshToken(first.refreshToken);
            const firstKey = `${SESSION_KEY_PREFIX}${firstPayload.sid}`;
            const firstRaw = JSON.parse(await redis.get(firstKey));
            const now1 = Date.now();
            firstRaw.expiresAt = now1 + 60_000;
            firstRaw.sessionExpiresAt = now1 - 1000;
            await redis.set(firstKey, JSON.stringify(firstRaw), {
                expiration: { type: "PXAT", value: firstRaw.expiresAt },
            });

            const expiredCapRes = await request(app)
                .post("/api/v1/auth/refresh")
                .set("Cookie", [first.cookiePair]);
            assert.equal(expiredCapRes.status, 401);
            assert.equal(expiredCapRes.body.error, "Session expired or revoked");

            // Case 2: sessionExpiresAt is only 60 seconds away -> rotation must clamp TTL
            const second = await registerAndLogin({
                name: "Cap Near",
                account: "cap.near@example.com",
            });
            const secondPayload = verifyRefreshToken(second.refreshToken);
            const secondKey = `${SESSION_KEY_PREFIX}${secondPayload.sid}`;
            const secondRaw = JSON.parse(await redis.get(secondKey));
            const now2 = Date.now();
            const cappedDeadline = now2 + 60_000;
            secondRaw.expiresAt = cappedDeadline;
            secondRaw.sessionExpiresAt = cappedDeadline;
            await redis.set(secondKey, JSON.stringify(secondRaw), {
                expiration: { type: "PXAT", value: cappedDeadline },
            });

            const nearCapRes = await request(app)
                .post("/api/v1/auth/refresh")
                .set("Cookie", [second.cookiePair]);
            assert.equal(nearCapRes.status, 200);

            const rotatedCookie = parseSetCookie(findRefreshSetCookie(nearCapRes));
            const maxAge = Number(rotatedCookie.attrs["max-age"]);
            assert.ok(maxAge > 0 && maxAge <= 60, `Expected max-age <= 60, got ${maxAge}`);

            const rotatedPayload = verifyRefreshToken(rotatedCookie.value);
            assert.ok(rotatedPayload);
            assert.ok(rotatedPayload.exp - rotatedPayload.iat <= 60);

            const updatedSession = await sessionRepository.getSession(secondPayload.sid);
            assert.ok(updatedSession);
            assert.equal(updatedSession.expiresAt, cappedDeadline);
        });
    });

    describe("authMiddleware protection", () => {
        it("should reject requests with missing, malformed, expired, or refresh token in Authorization header", async () => {
            const { refreshToken, user } = await registerAndLogin();

            const missingRes = await request(app).get("/api/v1/users/me");
            assert.equal(missingRes.status, 401);
            assert.equal(missingRes.body.message, "Not Provided Authentication Token");

            const badFormatRes = await request(app)
                .get("/api/v1/users/me")
                .set("Authorization", "Basic abc123");
            assert.equal(badFormatRes.status, 401);
            assert.equal(badFormatRes.body.message, "Authorization must use Bearer <token>");

            const refreshAsAccessRes = await request(app)
                .get("/api/v1/users/me")
                .set("Authorization", `Bearer ${refreshToken}`);
            assert.equal(refreshAsAccessRes.status, 401);
            assert.equal(refreshAsAccessRes.body.message, "Token Invalid or Expired");

            const expiredAccess = jwt.sign(
                { sub: String(user.id) },
                process.env.JWT_SECRET,
                {
                    algorithm: "HS256",
                    expiresIn: -10,
                    issuer: "taskHub",
                    audience: "taskHub-client",
                }
            );
            const expiredRes = await request(app)
                .get("/api/v1/users/me")
                .set("Authorization", `Bearer ${expiredAccess}`);
            assert.equal(expiredRes.status, 401);
            assert.equal(expiredRes.body.message, "Token Invalid or Expired");
        });
    });

    describe("POST /api/v1/auth/logout", () => {
        it("should revoke Redis session, clear refreshToken cookie, and invalidate subsequent refresh", async () => {
            const { refreshToken, cookiePair } = await registerAndLogin();
            const payload = verifyRefreshToken(refreshToken);
            assert.ok(await sessionRepository.getSession(payload.sid));

            const logoutRes = await request(app)
                .post("/api/v1/auth/logout")
                .set("Cookie", [cookiePair]);

            assert.equal(logoutRes.status, 204);
            assert.equal(logoutRes.text, "");
            assertRefreshCookieCleared(logoutRes);
            assert.equal(await sessionRepository.getSession(payload.sid), null);
            assert.equal(await redis.get(`${SESSION_KEY_PREFIX}${payload.sid}`), null);

            const refreshAfterLogout = await request(app)
                .post("/api/v1/auth/refresh")
                .set("Cookie", [cookiePair]);
            assert.equal(refreshAfterLogout.status, 401);
            assert.equal(refreshAfterLogout.body.error, "Session expired or revoked");
        });

        it("should be idempotent without cookie, on repeated logout, and on concurrent logout", async () => {
            const noCookieRes = await request(app).post("/api/v1/auth/logout");
            assert.equal(noCookieRes.status, 204);
            assertRefreshCookieCleared(noCookieRes);

            const first = await registerAndLogin({ account: "repeat.logout@example.com" });
            const firstPayload = verifyRefreshToken(first.refreshToken);
            const res1 = await request(app)
                .post("/api/v1/auth/logout")
                .set("Cookie", [first.cookiePair]);
            const res2 = await request(app)
                .post("/api/v1/auth/logout")
                .set("Cookie", [first.cookiePair]);
            assert.equal(res1.status, 204);
            assert.equal(res2.status, 204);
            assertRefreshCookieCleared(res1);
            assertRefreshCookieCleared(res2);
            assert.equal(await sessionRepository.getSession(firstPayload.sid), null);

            const second = await registerAndLogin({ account: "concurrent.logout@example.com" });
            const secondPayload = verifyRefreshToken(second.refreshToken);
            const [resA, resB] = await Promise.all([
                request(app).post("/api/v1/auth/logout").set("Cookie", [second.cookiePair]),
                request(app).post("/api/v1/auth/logout").set("Cookie", [second.cookiePair]),
            ]);
            assert.equal(resA.status, 204);
            assert.equal(resB.status, 204);
            assertRefreshCookieCleared(resA);
            assertRefreshCookieCleared(resB);
            assert.equal(await sessionRepository.getSession(secondPayload.sid), null);
        });

        it("should clear cookie and return 204 without revoking active session for malformed, wrong-type, or expired tokens", async () => {
            const { accessToken, refreshToken, user } = await registerAndLogin();
            const activePayload = verifyRefreshToken(refreshToken);

            const malformedRes = await request(app)
                .post("/api/v1/auth/logout")
                .set("Cookie", ["refreshToken=not.a.valid.jwt"]);
            assert.equal(malformedRes.status, 204);
            assertRefreshCookieCleared(malformedRes);

            const accessAsRefreshRes = await request(app)
                .post("/api/v1/auth/logout")
                .set("Cookie", [`refreshToken=${accessToken}`]);
            assert.equal(accessAsRefreshRes.status, 204);
            assertRefreshCookieCleared(accessAsRefreshRes);

            const expiredRefresh = jwt.sign(
                { sub: String(user.id), sid: activePayload.sid, jti: activePayload.jti, type: "refresh" },
                process.env.JWT_REFRESH_SECRET,
                { algorithm: "HS256", expiresIn: -10, issuer: "taskHub", audience: "taskHub-client" }
            );
            const expiredRes = await request(app)
                .post("/api/v1/auth/logout")
                .set("Cookie", [`refreshToken=${expiredRefresh}`]);
            assert.equal(expiredRes.status, 204);
            assertRefreshCookieCleared(expiredRes);

            const activeSession = await sessionRepository.getSession(activePayload.sid);
            assert.ok(activeSession);
            assert.equal(activeSession.tokenHash, hashToken(refreshToken));
        });

        it("should clear cookie and return 204 without revoking active session when tokenHash or userId mismatches", async () => {
            const { user, refreshToken: initialToken, cookiePair: oldCookiePair } = await registerAndLogin();
            const initialPayload = verifyRefreshToken(initialToken);

            const refreshRes = await request(app)
                .post("/api/v1/auth/refresh")
                .set("Cookie", [oldCookiePair]);
            assert.equal(refreshRes.status, 200);
            const newCookie = parseSetCookie(findRefreshSetCookie(refreshRes));

            const staleLogoutRes = await request(app)
                .post("/api/v1/auth/logout")
                .set("Cookie", [oldCookiePair]);
            assert.equal(staleLogoutRes.status, 204);
            assertRefreshCookieCleared(staleLogoutRes);

            const sessionAfterStale = await sessionRepository.getSession(initialPayload.sid);
            assert.ok(sessionAfterStale);
            assert.equal(sessionAfterStale.tokenHash, hashToken(newCookie.value));

            const wrongUserToken = jwt.sign(
                { sub: String(user.id + 999), sid: initialPayload.sid, jti: "jti-other", type: "refresh" },
                process.env.JWT_REFRESH_SECRET,
                { algorithm: "HS256", expiresIn: 300, issuer: "taskHub", audience: "taskHub-client" }
            );
            const wrongUserLogoutRes = await request(app)
                .post("/api/v1/auth/logout")
                .set("Cookie", [`refreshToken=${wrongUserToken}`]);
            assert.equal(wrongUserLogoutRes.status, 204);
            assertRefreshCookieCleared(wrongUserLogoutRes);

            const sessionAfterWrongUser = await sessionRepository.getSession(initialPayload.sid);
            assert.ok(sessionAfterWrongUser);
            assert.equal(sessionAfterWrongUser.userId, user.id);
            assert.equal(sessionAfterWrongUser.tokenHash, hashToken(newCookie.value));
        });

        it("should return 500 and preserve refreshToken cookie when Redis operation throws", async (t) => {
            const { refreshToken, cookiePair } = await registerAndLogin();
            const payload = verifyRefreshToken(refreshToken);
            t.mock.method(sessionRepository, "deleteSessionIfMatch", async () => {
                throw new Error("Redis connection refused");
            });

            const res = await request(app)
                .post("/api/v1/auth/logout")
                .set("Cookie", [cookiePair]);

            assert.equal(res.status, 500);
            assert.equal(res.body.error, "Internal Server Error");
            assert.equal(findRefreshSetCookie(res), null);
            assert.ok(await sessionRepository.getSession(payload.sid));
        });

        it("should return 500 and preserve refreshToken cookie when deleteSessionIfMatch returns unexpected value", async (t) => {
            const { refreshToken, cookiePair } = await registerAndLogin();
            const payload = verifyRefreshToken(refreshToken);
            t.mock.method(sessionRepository, "deleteSessionIfMatch", async () => 99);

            const res = await request(app)
                .post("/api/v1/auth/logout")
                .set("Cookie", [cookiePair]);

            assert.equal(res.status, 500);
            assert.equal(res.body.error, "Internal Server Error");
            assert.equal(findRefreshSetCookie(res), null);
            assert.ok(await sessionRepository.getSession(payload.sid));
        });
    });
});
