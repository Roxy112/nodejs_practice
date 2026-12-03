const userRepository = require("../repositories/userRepository");
const sessionRepository = require("../repositories/sessionRepository");
const bcrypt = require("bcrypt");
const crypto = require('crypto');

const SALT_ROUNDS = 12;

const {
    signAccessToken,
    signRefreshToken,
    verifyRefreshToken,
    hashToken,
    REFRESH_TTL,
    SESSION_MAX_TTL,
    compareHash
} = require('../utils/tokens');

async function register(user) {
    const account = await userRepository.getUserByAccount(user.account);
    if (account) {
        const error = new Error("This account is already registered");
        error.status = 409;
        throw error;
    }
    const passwordHash = await bcrypt.hash(user.password, SALT_ROUNDS);
    try {
        const result = await userRepository.createUser({
            "name": user.name,
            "account": user.account,
            "password_hash": passwordHash
        });
        return result;
    } catch (error) {
        if (error?.code === "ER_DUP_ENTRY") {
            const conflict = new Error("This account is already registered");
            conflict.status = 409;
            throw conflict;
        }

        throw error;
    }
}

async function login(account, password) {
    const user = await userRepository.getUserByAccount(account);
    if (!user) {
        const error = new Error("Invalid credentials");
        error.status = 401;
        throw error;
    }

    const isValid = await bcrypt.compare(password, user.password_hash);
    if (!isValid) {
        const error = new Error("Invalid credentials");
        error.status = 401;
        throw error;
    }

    const authVersion = user.auth_version;
    const jti = crypto.randomUUID();
    const sid = crypto.randomUUID();
    const accessToken = signAccessToken(user.id);
    const refreshToken = signRefreshToken(user.id, sid, jti);
    const hashedRefreshToken = hashToken(refreshToken);
 
    const now = Date.now();
    const expiresAt = now + REFRESH_TTL * 1000;
    const sessionExpiresAt = now + SESSION_MAX_TTL * 1000;

    const result = await sessionRepository.createSession({
        sid,
        userId: user.id,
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
            user: {
                id: user.id,
                name: user.name,
                account: user.account,
            },
            accessToken,
            refreshToken,
            refreshTtlSeconds: REFRESH_TTL,
        };
    }

    else {
        const error = new Error(`Failed to create session: unexpected result (${String(result)})`);
        error.status = 500;
        throw error;
    }
}

async function refresh(oldToken) {
    const payload = verifyRefreshToken(oldToken);
    if (!payload) {
        const error = new Error("Invalid or expired refresh token");
        error.status = 401;
        throw error;
    }
    
    const sid = payload.sid;        
    const userId = Number(payload.sub); 
    const session = await sessionRepository.getSession(sid);

    if (!session || !session.tokenHash) {
        const error = new Error("Session expired or revoked");
        error.status = 401;
        throw error;
    }

    if (session.userId !== userId) {
        const error = new Error("Invalid refresh token");
        error.status = 401;
        throw error;
    }
    
    const user = await userRepository.getUserById(userId); 
    if (!user ||
        !session.authVersion || 
        !user.auth_version ||
        user.auth_version !== session.authVersion
        ) {
        const error = new Error("auth version expired");
        error.status = 401;
        throw error;
    }

    const now = Date.now();
    if (session.sessionExpiresAt <= now) {
        const error = new Error("Session expired or revoked");
        error.status = 401;
        throw error;
    }
 

    const incomingHash = hashToken(oldToken);
    const storedHash = session.tokenHash;
    if (!compareHash(storedHash, incomingHash)) {
        const error = new Error("Refresh token reuse detected");
        error.status = 401;
        throw error;
    }

    const nextExpiresAt = Math.min(now + REFRESH_TTL * 1000, session.sessionExpiresAt);
    const refreshTtlSeconds = Math.floor((nextExpiresAt - now) / 1000);
    if (refreshTtlSeconds <= 0) {
        const error = new Error("Session expired or revoked");
        error.status = 401;
        throw error;
    }

    const accessToken = signAccessToken(userId);
    const newJti = crypto.randomUUID();
    const newToken = signRefreshToken(userId, sid, newJti, refreshTtlSeconds);

    const newHash = hashToken(newToken);

    const result = await sessionRepository.refresh(
        sid,
        incomingHash,
        userId,
        newHash,
        newJti,
        now,
        nextExpiresAt
    );
    
    if (result === -1) {
        const error = new Error("Session no longer exists");
        error.status = 401;
        throw error;
    }
    if (result === 0) {
        const error = new Error("Concurrent refresh conflict or token reused");
        error.status = 401;
        throw error;
    }

    if (result === 1) {
        return { newToken, accessToken, refreshTtlSeconds };
    }
    
    if (result !== 1) {
        const error = new Error(`Failed to rotate session: unexpected result (${String(result)})`);
        error.status = 500;
        throw error;
    }
}

async function logout(refreshToken) {
    if (typeof refreshToken !== "string" || refreshToken.trim().length === 0) {
        return false;
    }

    const payload = verifyRefreshToken(refreshToken);
    if (!payload) {
        return false;
    }

    const sid = payload.sid;        
    const userId = Number(payload.sub); 
    const tokenHash = hashToken(refreshToken);

    const result = await sessionRepository.deleteSessionIfMatch(sid, tokenHash, userId);

    if (result === -1 || result === 0) {
        return false;
    }

    if (result === 1) {
        return true;
    }
    
    const error = new Error(`Failed to delete session: unexpected result (${String(result)})`);
    error.status = 500;
    throw error;
}

module.exports = {
    register,
    login,
    refresh,
    logout
}