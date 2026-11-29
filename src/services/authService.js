const repository = require("../repositories/userRepository");
const bcrypt = require("bcrypt");
const crypto = require('crypto');

const SALT_ROUNDS = 12;

const {
    signAccessToken,
    signRefreshToken,
    hashToken,
    REFRESH_TTL,
} = require('../utils/tokens');
const { createSession } = require("../repositories/sessionRepository");

async function register(user) {
    const account = await repository.getUserByAccount(user.account);
    if (account) {
        const error = new Error("This account is already registered");
        error.status = 409;
        throw error;
    }
    const passwordHash = await bcrypt.hash(user.password, SALT_ROUNDS);
    try {
        const result = await repository.createUser({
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
    const user = await repository.getUserByAccount(account);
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

    const jti = crypto.randomUUID();
    const sid = crypto.randomUUID();
    const accessToken = signAccessToken(user);
    const refreshToken = signRefreshToken(user, sid, jti);
    const hashedRefreshToken = hashToken(refreshToken);
 
    await createSession({
        sid,
        hashedRefreshToken,
        ttlSeconds: REFRESH_TTL,
    });
 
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

module.exports = {
    register,
    login,
}