process.env.JWT_SECRET = process.env.JWT_SECRET || "unit_test_access_secret_key";
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || "unit_test_refresh_secret_key";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcrypt");

const userRepository = require("../../src/repositories/userRepository");
const sessionRepository = require("../../src/repositories/sessionRepository");
const userService = require("../../src/services/userService");
const {
    verifyAccessToken,
    verifyRefreshToken,
    hashToken,
    REFRESH_TTL,
    SESSION_MAX_TTL,
} = require("../../src/utils/tokens");

describe("UserService", () => {
    describe("changePassword", () => {
        it("should update password, persist new session with incremented auth_version, and issue new tokens", async (t) => {
            const oldPassword = "OldPass123";
            const newPassword = "NewPass456";
            const oldHash = await bcrypt.hash(oldPassword, 4);

            let getUserCall = 0;
            const getUserMock = t.mock.method(userRepository, "getUserById", async () => {
                getUserCall += 1;
                return {
                    id: 7,
                    name: "Bob",
                    account: "bob@example.com",
                    password_hash: oldHash,
                    auth_version: getUserCall === 1 ? 1 : 2,
                };
            });
            const changePwdMock = t.mock.method(userRepository, "changePassword", async () => true);
            const createSessionMock = t.mock.method(sessionRepository, "createSession", async () => "OK");

            const before = Date.now();
            const result = await userService.changePassword(7, newPassword, oldPassword);
            const after = Date.now();

            assert.equal(getUserMock.mock.callCount(), 2);
            assert.deepEqual(getUserMock.mock.calls[0].arguments, [7]);
            assert.deepEqual(getUserMock.mock.calls[1].arguments, [7]);

            assert.equal(changePwdMock.mock.callCount(), 1);
            const [updatedUserId, newPasswordHash] = changePwdMock.mock.calls[0].arguments;
            assert.equal(updatedUserId, 7);
            assert.notEqual(newPasswordHash, newPassword);
            assert.equal(await bcrypt.compare(newPassword, newPasswordHash), true);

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
            assert.equal(sessionArg.authVersion, 2);
            assert.ok(sessionArg.createdAt >= before && sessionArg.createdAt <= after);
            assert.equal(sessionArg.lastRotatedAt, sessionArg.createdAt);
            assert.equal(sessionArg.expiresAt, sessionArg.createdAt + REFRESH_TTL * 1000);
            assert.equal(sessionArg.sessionExpiresAt, sessionArg.createdAt + SESSION_MAX_TTL * 1000);
        });

        it("should throw 401 when user does not exist", async (t) => {
            t.mock.method(userRepository, "getUserById", async () => null);
            const changePwdMock = t.mock.method(userRepository, "changePassword", async () => true);
            const createSessionMock = t.mock.method(sessionRepository, "createSession", async () => "OK");

            await assert.rejects(
                () => userService.changePassword(999, "NewPass456", "OldPass123"),
                {
                    message: "Invalid credentials",
                    status: 401,
                }
            );
            assert.equal(changePwdMock.mock.callCount(), 0);
            assert.equal(createSessionMock.mock.callCount(), 0);
        });

        it("should throw 401 when oldPassword is incorrect", async (t) => {
            const oldHash = await bcrypt.hash("CorrectPass1", 4);
            t.mock.method(userRepository, "getUserById", async () => ({
                id: 7,
                password_hash: oldHash,
                auth_version: 1,
            }));
            const changePwdMock = t.mock.method(userRepository, "changePassword", async () => true);
            const createSessionMock = t.mock.method(sessionRepository, "createSession", async () => "OK");

            await assert.rejects(
                () => userService.changePassword(7, "NewPass456", "WrongPass1"),
                {
                    message: "Invalid credentials",
                    status: 401,
                }
            );
            assert.equal(changePwdMock.mock.callCount(), 0);
            assert.equal(createSessionMock.mock.callCount(), 0);
        });

        it("should throw 400 when new password matches oldPassword", async (t) => {
            const oldHash = await bcrypt.hash("SamePass123", 4);
            t.mock.method(userRepository, "getUserById", async () => ({
                id: 7,
                password_hash: oldHash,
                auth_version: 1,
            }));
            const changePwdMock = t.mock.method(userRepository, "changePassword", async () => true);
            const createSessionMock = t.mock.method(sessionRepository, "createSession", async () => "OK");

            await assert.rejects(
                () => userService.changePassword(7, "SamePass123", "SamePass123"),
                {
                    message: "The old password cannot be the same as the new password",
                    status: 400,
                }
            );
            assert.equal(changePwdMock.mock.callCount(), 0);
            assert.equal(createSessionMock.mock.callCount(), 0);
        });

        it("should throw 500 when createSession returns null or unexpected value", async (t) => {
            const oldHash = await bcrypt.hash("OldPass123", 4);
            t.mock.method(userRepository, "getUserById", async () => ({
                id: 7,
                password_hash: oldHash,
                auth_version: 2,
            }));
            t.mock.method(userRepository, "changePassword", async () => true);

            let createResult = null;
            t.mock.method(sessionRepository, "createSession", async () => createResult);

            await assert.rejects(
                () => userService.changePassword(7, "NewPass456", "OldPass123"),
                {
                    message: "Failed to create session: session ID already exists",
                    status: 500,
                }
            );

            createResult = "UNEXPECTED";
            await assert.rejects(
                () => userService.changePassword(7, "NewPass456", "OldPass123"),
                {
                    message: "Failed to create session: unexpected result (UNEXPECTED)",
                    status: 500,
                }
            );
        });
    });
});
