const userRepository = require("../repositories/userRepository");
const sessionRepository = require("../repositories/sessionRepository");

const bcrypt = require("bcrypt");
const crypto = require('crypto');

const SALT_ROUNDS = 12;

const {
    signAccessToken,
    signRefreshToken,
    hashToken,
    REFRESH_TTL,
    SESSION_MAX_TTL,
} = require('../utils/tokens');

async function getUser(id) {
    const user = await userRepository.getUserById(id);
    if (!user) {
        const error = new Error("User does not exist");
        error.status = 404;
        throw error;
    }

    return user;
}

async function updateUser(id, user) {
    try {
        return await userRepository.updateUser(id, user);
    } catch (error) {
        if (error?.code === "ER_DUP_ENTRY") {
            const conflict = new Error("This account is already registered");
            conflict.status = 409;
            throw conflict;
        }

        throw error;
    }
}

async function changePassword(id, password, oldPassword) {
    const user = await userRepository.getUserById(id);
    if (!user) {
        const error = new Error("Invalid credentials");
        error.status = 401;
        throw error;
    }

    const checkPassword = await bcrypt.compare(oldPassword, user.password_hash);
    if (!checkPassword) {
        const error = new Error("Invalid credentials");
        error.status = 401;
        throw error;
    }
    const oldVersion = user.auth_version;

    if (password === oldPassword) {
        const error = new Error("The old password cannot be the same as the new password");
        error.status = 400;
        throw error;
    }  
    
    const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);

    await userRepository.changePassword(id, passwordHash, oldVersion);

    const newUser = await userRepository.getUserById(id);

    const authVersion = newUser.auth_version;
    const jti = crypto.randomUUID();
    const sid = crypto.randomUUID();
    const accessToken = signAccessToken(newUser.id);
    const refreshToken = signRefreshToken(newUser.id, sid, jti);
    const hashedRefreshToken = hashToken(refreshToken);
 
    const now = Date.now();
    const expiresAt = now + REFRESH_TTL * 1000;
    const sessionExpiresAt = now + SESSION_MAX_TTL * 1000;

    const result = await sessionRepository.createSession({
        sid,
        userId: newUser.id,
        tokenHash: hashedRefreshToken,
        jti,
        createdAt: now,
        lastRotatedAt: now,
        expiresAt,
        sessionExpiresAt,
        authVersion,
    });

    if (result === null) {
        const error = new Error("Failed to create session: session ID already exists");
        error.status = 500;
        throw error;
    }

    if (result === "OK") {
        return {
            accessToken,
            refreshToken,
            refreshTtlSeconds: REFRESH_TTL,
        };
    }

    else {
        const error = new Error(`Failed to create session: unexpected result (${String(result)}), 
            change password success, should login again`);
        error.status = 500;
        throw error;
    }   
}

module.exports = {
    getUser,
    updateUser,
    changePassword
}