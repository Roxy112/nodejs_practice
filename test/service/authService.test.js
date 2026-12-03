process.env.JWT_SECRET = process.env.JWT_SECRET || "unit_test_access_secret_key";
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || "unit_test_refresh_secret_key";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");

const userRepository = require("../../src/repositories/userRepository");
const sessionRepository = require("../../src/repositories/sessionRepository");
const authService = require("../../src/services/authService");
const {
    signRefreshToken,
    verifyAccessToken,
    verifyRefreshToken,
    hashToken,
    compareHash,
    REFRESH_TTL,
    SESSION_MAX_TTL,
} = require("../../src/utils/tokens");

describe("AuthService", () => {
    describe("register", () => {
        it("should hash password and create user when account does not exist", async (t) => {
            const getAccountMock = t.mock.method(
                userRepository,
                "getUserByAccount",
                async () => null
            );
            const createUserMock = t.mock.method(
                userRepository,
                "createUser",
                async (payload) => ({
                    id: 101,
                    name: payload.name,
                    account: payload.account,
                    password_hash: payload.password_hash,
                })
            );

            const result = await authService.register({
                name: "Alice",
                account: "alice@example.com",
                password: "Password123",
            });

            assert.equal(getAccountMock.mock.callCount(), 1);
            assert.deepEqual(getAccountMock.mock.calls[0].arguments, ["alice@example.com"]);
            assert.equal(createUserMock.mock.callCount(), 1);

            const createdInput = createUserMock.mock.calls[0].arguments[0];
            assert.equal(createdInput.name, "Alice");
            assert.equal(createdInput.account, "alice@example.com");
            assert.notEqual(createdInput.password_hash, "Password123");
            assert.equal(await bcrypt.compare("Password123", createdInput.password_hash), true);

            assert.equal(result.id, 101);
            assert.equal(result.name, "Alice");
            assert.equal(result.account, "alice@example.com");
        });

        it("should throw 409 and skip createUser when account already exists", async (t) => {
            t.mock.method(userRepository, "getUserByAccount", async () => ({
                id: 1,
                account: "alice@example.com",
            }));
            const createUserMock = t.mock.method(
                userRepository,
                "createUser",
                async () => {
                    throw new Error("createUser should not be called");
                }
            );

            await assert.rejects(
                () =>
                    authService.register({
                        name: "Alice",
                        account: "alice@example.com",
                        password: "Password123",
                    }),
                {
                    message: "This account is already registered",
                    status: 409,
                }
            );
            assert.equal(createUserMock.mock.callCount(), 0);
        });

        it("should convert ER_DUP_ENTRY into 409 conflict error", async (t) => {
            t.mock.method(userRepository, "getUserByAccount", async () => null);
            t.mock.method(userRepository, "createUser", async () => {
                const err = new Error("Duplicate entry");
                err.code = "ER_DUP_ENTRY";
                throw err;
            });

            await assert.rejects(
                () =>
                    authService.register({
                        name: "Alice",
                        account: "alice@example.com",
                        password: "Password123",
                    }),
                {
                    message: "This account is already registered",
                    status: 409,
                }
            );
        });
    });

    describe("login", () => {
        it("should issue tokens and persist session on valid credentials", async (t) => {
            const passwordHash = await bcrypt.hash("Password123", 4);
            t.mock.method(userRepository, "getUserByAccount", async () => ({
                id: 7,
                name: "Bob",
                account: "bob@example.com",
                password_hash: passwordHash,
                auth_version: 1,
            }));
            const createSessionMock = t.mock.method(
                sessionRepository,
                "createSession",
                async () => "OK"
            );

            const before = Date.now();
            const result = await authService.login("bob@example.com", "Password123");
            const after = Date.now();

            assert.deepEqual(result.user, {
                id: 7,
                name: "Bob",
                account: "bob@example.com",
            });
            assert.equal(result.refreshTtlSeconds, REFRESH_TTL);

            const accessPayload = verifyAccessToken(result.accessToken);
            assert.equal(accessPayload.sub, "7");

            const refreshPayload = verifyRefreshToken(result.refreshToken);
            assert.ok(refreshPayload);
            assert.equal(refreshPayload.sub, "7");
            assert.equal(refreshPayload.type, "refresh");

            assert.equal(createSessionMock.mock.callCount(), 1);
            const sessionArg = createSessionMock.mock.calls[0].arguments[0];
            assert.equal(sessionArg.sid, refreshPayload.sid);
            assert.equal(sessionArg.userId, 7);
            assert.equal(sessionArg.jti, refreshPayload.jti);
            assert.equal(sessionArg.tokenHash, hashToken(result.refreshToken));
            assert.ok(sessionArg.createdAt >= before && sessionArg.createdAt <= after);
            assert.equal(sessionArg.lastRotatedAt, sessionArg.createdAt);
            assert.equal(sessionArg.expiresAt, sessionArg.createdAt + REFRESH_TTL * 1000);
            assert.equal(sessionArg.sessionExpiresAt, sessionArg.createdAt + SESSION_MAX_TTL * 1000);
            assert.equal(sessionArg.authVersion, 1);
        });

        it("should throw 401 when account does not exist", async (t) => {
            t.mock.method(userRepository, "getUserByAccount", async () => null);
            const createSessionMock = t.mock.method(
                sessionRepository,
                "createSession",
                async () => {
                    throw new Error("createSession should not be called");
                }
            );

            await assert.rejects(
                () => authService.login("missing@example.com", "Password123"),
                {
                    message: "Invalid credentials",
                    status: 401,
                }
            );
            assert.equal(createSessionMock.mock.callCount(), 0);
        });

        it("should throw 401 when password is incorrect", async (t) => {
            const passwordHash = await bcrypt.hash("CorrectPass1", 4);
            t.mock.method(userRepository, "getUserByAccount", async () => ({
                id: 7,
                name: "Bob",
                account: "bob@example.com",
                password_hash: passwordHash,
                auth_version: 1,
            }));
            const createSessionMock = t.mock.method(
                sessionRepository,
                "createSession",
                async () => {
                    throw new Error("createSession should not be called");
                }
            );

            await assert.rejects(
                () => authService.login("bob@example.com", "WrongPass1"),
                {
                    message: "Invalid credentials",
                    status: 401,
                }
            );
            assert.equal(createSessionMock.mock.callCount(), 0);
        });
    });

    describe("refresh", () => {
        it("should rotate refresh token and pass expected arguments to sessionRepository.refresh", async (t) => {
            const userId = 12;
            const sid = "sid-rotate-1";
            const oldJti = "jti-old-1";
            const oldToken = signRefreshToken(userId, sid, oldJti);
            const oldHash = hashToken(oldToken);
            const baseNow = Date.now();
            const sessionExpiresAt = baseNow + SESSION_MAX_TTL * 1000;

            t.mock.method(userRepository, "getUserById", async () => ({
                id: userId,
                auth_version: 1,
            }));
            t.mock.method(sessionRepository, "getSession", async () => ({
                sid,
                userId,
                tokenHash: oldHash,
                jti: oldJti,
                createdAt: baseNow - 10_000,
                lastRotatedAt: baseNow - 10_000,
                expiresAt: baseNow + REFRESH_TTL * 1000,
                sessionExpiresAt,
                authVersion: 1,
            }));
            const refreshRepoMock = t.mock.method(
                sessionRepository,
                "refresh",
                async () => 1
            );

            const before = Date.now();
            const result = await authService.refresh(oldToken);
            const after = Date.now();

            assert.equal(result.refreshTtlSeconds, REFRESH_TTL);
            assert.notEqual(result.newToken, oldToken);

            const accessPayload = verifyAccessToken(result.accessToken);
            assert.equal(accessPayload.sub, String(userId));

            const newRefreshPayload = verifyRefreshToken(result.newToken);
            assert.ok(newRefreshPayload);
            assert.equal(newRefreshPayload.sub, String(userId));
            assert.equal(newRefreshPayload.sid, sid);
            assert.notEqual(newRefreshPayload.jti, oldJti);

            assert.equal(refreshRepoMock.mock.callCount(), 1);
            const [argSid, argOldHash, argUserId, argNewHash, argNewJti, argNow, argNextExpiresAt] =
                refreshRepoMock.mock.calls[0].arguments;

            assert.equal(argSid, sid);
            assert.equal(argOldHash, oldHash);
            assert.equal(argUserId, userId);
            assert.equal(argNewHash, hashToken(result.newToken));
            assert.equal(argNewJti, newRefreshPayload.jti);
            assert.ok(argNow >= before && argNow <= after);
            assert.equal(argNextExpiresAt, Math.min(argNow + REFRESH_TTL * 1000, sessionExpiresAt));
        });

        it("should cap refreshTtlSeconds and nextExpiresAt to sessionExpiresAt when near max session TTL", async (t) => {
            const userId = 15;
            const sid = "sid-cap-1";
            const oldJti = "jti-cap-1";
            const oldToken = signRefreshToken(userId, sid, oldJti);
            const oldHash = hashToken(oldToken);
            const baseNow = Date.now();
            const sessionExpiresAt = baseNow + 90 * 1000;

            t.mock.method(userRepository, "getUserById", async () => ({
                id: userId,
                auth_version: 1,
            }));
            t.mock.method(sessionRepository, "getSession", async () => ({
                sid,
                userId,
                tokenHash: oldHash,
                jti: oldJti,
                createdAt: baseNow - 29 * 24 * 60 * 60 * 1000,
                lastRotatedAt: baseNow - 60 * 1000,
                expiresAt: sessionExpiresAt,
                sessionExpiresAt,
                authVersion: 1,
            }));
            const refreshRepoMock = t.mock.method(
                sessionRepository,
                "refresh",
                async () => 1
            );

            const result = await authService.refresh(oldToken);

            assert.ok(result.refreshTtlSeconds > 0 && result.refreshTtlSeconds <= 90);
            const newPayload = verifyRefreshToken(result.newToken);
            assert.ok(newPayload);
            assert.equal(newPayload.exp - newPayload.iat, result.refreshTtlSeconds);

            const argNextExpiresAt = refreshRepoMock.mock.calls[0].arguments[6];
            assert.equal(argNextExpiresAt, sessionExpiresAt);
        });

        it("should throw 401 when session is missing", async (t) => {
            const oldToken = signRefreshToken(1, "sid-missing", "jti-missing");
            t.mock.method(userRepository, "getUserById", async () => ({
                id: 1,
                auth_version: 1,
            }));
            const getSessionMock = t.mock.method(sessionRepository, "getSession", async () => null);
            const refreshRepoMock = t.mock.method(sessionRepository, "refresh", async () => 1);

            await assert.rejects(
                () => authService.refresh(oldToken),
                {
                    message: "Session expired or revoked",
                    status: 401,
                }
            );
            assert.equal(getSessionMock.mock.callCount(), 1);
            assert.deepEqual(getSessionMock.mock.calls[0].arguments, ["sid-missing"]);
            assert.equal(refreshRepoMock.mock.callCount(), 0);
        });

        it("should throw 401 when session.userId does not match userId", async (t) => {
            const oldToken = signRefreshToken(1, "sid-mismatch", "jti-1");
            const now = Date.now();
            t.mock.method(userRepository, "getUserById", async () => ({
                id: 1,
                auth_version: 1,
            }));
            t.mock.method(sessionRepository, "getSession", async () => ({
                sid: "sid-mismatch",
                userId: 999,
                tokenHash: hashToken(oldToken),
                jti: "jti-1",
                createdAt: now - 1000,
                lastRotatedAt: now - 1000,
                expiresAt: now + 60_000,
                sessionExpiresAt: now + 120_000,
                authVersion: 1,
            }));
            const refreshRepoMock = t.mock.method(sessionRepository, "refresh", async () => 1);

            await assert.rejects(
                () => authService.refresh(oldToken),
                {
                    message: "Invalid refresh token",
                    status: 401,
                }
            );
            assert.equal(refreshRepoMock.mock.callCount(), 0);
        });

        it("should throw 401 when sessionExpiresAt is already in the past", async (t) => {
            const oldToken = signRefreshToken(1, "sid-expired", "jti-1");
            const now = Date.now();
            t.mock.method(userRepository, "getUserById", async () => ({
                id: 1,
                auth_version: 1,
            }));
            t.mock.method(sessionRepository, "getSession", async () => ({
                sid: "sid-expired",
                userId: 1,
                tokenHash: hashToken(oldToken),
                jti: "jti-1",
                createdAt: now - 100_000,
                lastRotatedAt: now - 10_000,
                expiresAt: now + 60_000,
                sessionExpiresAt: now - 1000,
                authVersion: 1,
            }));
            const refreshRepoMock = t.mock.method(sessionRepository, "refresh", async () => 1);

            await assert.rejects(
                () => authService.refresh(oldToken),
                {
                    message: "Session expired or revoked",
                    status: 401,
                }
            );
            assert.equal(refreshRepoMock.mock.callCount(), 0);
        });

        it("should throw 401 when incoming token hash does not match stored hash", async (t) => {
            const oldToken = signRefreshToken(1, "sid-reuse", "jti-old");
            const newerToken = signRefreshToken(1, "sid-reuse", "jti-new");
            const now = Date.now();

            t.mock.method(userRepository, "getUserById", async () => ({
                id: 1,
                auth_version: 1,
            }));
            t.mock.method(sessionRepository, "getSession", async () => ({
                sid: "sid-reuse",
                userId: 1,
                tokenHash: hashToken(newerToken),
                jti: "jti-new",
                createdAt: now - 10_000,
                lastRotatedAt: now - 5_000,
                expiresAt: now + 60_000,
                sessionExpiresAt: now + 120_000,
                authVersion: 1,
            }));
            const refreshRepoMock = t.mock.method(sessionRepository, "refresh", async () => 1);

            await assert.rejects(
                () => authService.refresh(oldToken),
                {
                    message: "Refresh token reuse detected",
                    status: 401,
                }
            );
            assert.equal(refreshRepoMock.mock.callCount(), 0);
        });

        it("should throw 401 when sessionRepository.refresh returns -1", async (t) => {
            const oldToken = signRefreshToken(2, "sid-gone", "jti-1");
            const now = Date.now();

            t.mock.method(userRepository, "getUserById", async () => ({
                id: 2,
                auth_version: 1,
            }));
            t.mock.method(sessionRepository, "getSession", async () => ({
                sid: "sid-gone",
                userId: 2,
                tokenHash: hashToken(oldToken),
                jti: "jti-1",
                createdAt: now - 1000,
                lastRotatedAt: now - 1000,
                expiresAt: now + 60_000,
                sessionExpiresAt: now + 120_000,
                authVersion: 1,
            }));
            t.mock.method(sessionRepository, "refresh", async () => -1);

            await assert.rejects(
                () => authService.refresh(oldToken),
                {
                    message: "Session no longer exists",
                    status: 401,
                }
            );
        });

        it("should throw 401 when sessionRepository.refresh returns 0", async (t) => {
            const oldToken = signRefreshToken(2, "sid-conflict", "jti-1");
            const now = Date.now();

            t.mock.method(userRepository, "getUserById", async () => ({
                id: 2,
                auth_version: 1,
            }));
            t.mock.method(sessionRepository, "getSession", async () => ({
                sid: "sid-conflict",
                userId: 2,
                tokenHash: hashToken(oldToken),
                jti: "jti-1",
                createdAt: now - 1000,
                lastRotatedAt: now - 1000,
                expiresAt: now + 60_000,
                sessionExpiresAt: now + 120_000,
                authVersion: 1,
            }));
            t.mock.method(sessionRepository, "refresh", async () => 0);

            await assert.rejects(
                () => authService.refresh(oldToken),
                {
                    message: "Concurrent refresh conflict or token reused",
                    status: 401,
                }
            );
        });

        it("should throw 401 and skip sessionRepository when refresh token is invalid or expired", async (t) => {
            const getUserMock = t.mock.method(userRepository, "getUserById", async () => ({
                id: 1,
                auth_version: 1,
            }));
            const getSessionMock = t.mock.method(sessionRepository, "getSession", async () => null);
            const refreshRepoMock = t.mock.method(sessionRepository, "refresh", async () => 1);
            const expiredToken = jwt.sign(
                { sub: "1", sid: "sid-exp", jti: "jti-exp", type: "refresh" },
                process.env.JWT_REFRESH_SECRET,
                { algorithm: "HS256", expiresIn: -10, issuer: "taskHub", audience: "taskHub-client" }
            );

            for (const badToken of ["not.a.jwt", expiredToken]) {
                await assert.rejects(
                    () => authService.refresh(badToken),
                    { message: "Invalid or expired refresh token", status: 401 }
                );
            }
            assert.equal(getUserMock.mock.callCount(), 0);
            assert.equal(getSessionMock.mock.callCount(), 0);
            assert.equal(refreshRepoMock.mock.callCount(), 0);
        });

        it("should throw 401 and skip rotation when auth_version mismatches", async (t) => {
            const userId = 12;
            const sid = "sid-stale-version";
            const oldToken = signRefreshToken(userId, sid, "jti-stale");
            const now = Date.now();

            t.mock.method(userRepository, "getUserById", async () => ({
                id: userId,
                auth_version: 2,
            }));
            t.mock.method(sessionRepository, "getSession", async () => ({
                sid,
                userId,
                tokenHash: hashToken(oldToken),
                jti: "jti-stale",
                createdAt: now - 10_000,
                lastRotatedAt: now - 10_000,
                expiresAt: now + 60_000,
                sessionExpiresAt: now + 120_000,
                authVersion: 1,
            }));
            const refreshRepoMock = t.mock.method(sessionRepository, "refresh", async () => 1);

            await assert.rejects(
                () => authService.refresh(oldToken),
                {
                    message: "auth version expired",
                    status: 401,
                }
            );
            assert.equal(refreshRepoMock.mock.callCount(), 0);
        });

        it("should throw 401 and skip rotation when user does not exist", async (t) => {
            const oldToken = signRefreshToken(999, "sid-no-user", "jti-no-user");
            const now = Date.now();

            t.mock.method(userRepository, "getUserById", async () => null);
            t.mock.method(sessionRepository, "getSession", async () => ({
                sid: "sid-no-user",
                userId: 999,
                tokenHash: hashToken(oldToken),
                jti: "jti-no-user",
                createdAt: now - 10_000,
                lastRotatedAt: now - 10_000,
                expiresAt: now + 60_000,
                sessionExpiresAt: now + 120_000,
                authVersion: 1,
            }));
            const refreshRepoMock = t.mock.method(sessionRepository, "refresh", async () => 1);

            await assert.rejects(
                () => authService.refresh(oldToken),
                { status: 401 }
            );
            assert.equal(refreshRepoMock.mock.callCount(), 0);
        });
    });

    describe("logout", () => {
        it("should return false and skip Redis when refreshToken is missing, blank, non-string, malformed, or expired", async (t) => {
            const deleteMock = t.mock.method(
                sessionRepository,
                "deleteSessionIfMatch",
                async () => 1
            );
            const expiredToken = jwt.sign(
                { sub: "7", sid: "sid-exp-logout", jti: "jti-exp-logout", type: "refresh" },
                process.env.JWT_REFRESH_SECRET,
                { algorithm: "HS256", expiresIn: -10, issuer: "taskHub", audience: "taskHub-client" }
            );

            for (const input of [undefined, null, "", "   ", 123, "not.a.valid.jwt", expiredToken]) {
                const revoked = await authService.logout(input);
                assert.equal(revoked, false);
            }
            assert.equal(deleteMock.mock.callCount(), 0);
        });

        it("should delete matching session and return true when deleteSessionIfMatch returns 1", async (t) => {
            const userId = 21;
            const sid = "sid-logout-ok";
            const refreshToken = signRefreshToken(userId, sid, "jti-logout-ok");
            const deleteMock = t.mock.method(
                sessionRepository,
                "deleteSessionIfMatch",
                async () => 1
            );

            const revoked = await authService.logout(refreshToken);

            assert.equal(revoked, true);
            assert.equal(deleteMock.mock.callCount(), 1);
            assert.deepEqual(deleteMock.mock.calls[0].arguments, [
                sid,
                hashToken(refreshToken),
                userId,
            ]);
        });

        it("should return false idempotently when deleteSessionIfMatch returns -1 or 0", async (t) => {
            const refreshToken = signRefreshToken(22, "sid-logout-idempotent", "jti-1");
            let nextResult = -1;
            t.mock.method(sessionRepository, "deleteSessionIfMatch", async () => nextResult);

            assert.equal(await authService.logout(refreshToken), false);
            nextResult = 0;
            assert.equal(await authService.logout(refreshToken), false);
        });

        it("should throw 500 when deleteSessionIfMatch returns an unexpected result", async (t) => {
            const refreshToken = signRefreshToken(23, "sid-logout-unexpected", "jti-1");
            t.mock.method(sessionRepository, "deleteSessionIfMatch", async () => 99);

            await assert.rejects(
                () => authService.logout(refreshToken),
                {
                    message: "Failed to delete session: unexpected result (99)",
                    status: 500,
                }
            );
        });

        it("should propagate error when Redis deleteSessionIfMatch fails", async (t) => {
            const refreshToken = signRefreshToken(24, "sid-logout-redis-err", "jti-1");
            t.mock.method(sessionRepository, "deleteSessionIfMatch", async () => {
                throw new Error("Redis unavailable");
            });

            await assert.rejects(
                () => authService.logout(refreshToken),
                { message: "Redis unavailable" }
            );
        });
    });
});

describe("tokens.compareHash", () => {
    it("should return true for identical sha256 hex hashes", () => {
        const h1 = hashToken("sample-refresh-token");
        const h2 = hashToken("sample-refresh-token");
        assert.equal(compareHash(h1, h2), true);
    });

    it("should return false for different sha256 hex hashes", () => {
        const h1 = hashToken("token-a");
        const h2 = hashToken("token-b");
        assert.equal(compareHash(h1, h2), false);
    });

    it("should return false for empty, non-string, non-hex, or odd-length inputs", () => {
        assert.equal(compareHash("", ""), false);
        assert.equal(compareHash(null, "abcd"), false);
        assert.equal(compareHash("abcd", undefined), false);
        assert.equal(compareHash(1234, 1234), false);
        assert.equal(compareHash("zzzz", "yyyy"), false);
        assert.equal(compareHash("abc", "abc"), false);
        assert.equal(compareHash("abcd", "abcdef"), false);
    });
});
