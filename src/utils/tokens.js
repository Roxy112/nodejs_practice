if (!process.env.JWT_SECRET || !process.env.JWT_REFRESH_SECRET) {
    require("dotenv").config();
}
const jwt = require('jsonwebtoken');
const crypto = require('crypto');

const ACCESS_SECRET  = process.env.JWT_SECRET;
const REFRESH_SECRET = process.env.JWT_REFRESH_SECRET;

if (!ACCESS_SECRET || !REFRESH_SECRET) {
    throw new Error('JWT_SECRET and JWT_REFRESH_SECRET are not configured');
}
if (ACCESS_SECRET === REFRESH_SECRET) {
    throw new Error('The keys for ACCESS and REFRESH must be different');
}

const ISSUER = 'taskHub';
const AUDIENCE = 'taskHub-client';
const ACCESS_TTL = 15 * 60;
const REFRESH_TTL = 7 * 24 * 60 * 60;
const SESSION_MAX_TTL = 30 * 24 * 60 * 60;

function signAccessToken(userId) {
    if (!Number.isSafeInteger(userId) || userId <= 0) {
        throw new TypeError("userId must be a positive integer");
    }
    return jwt.sign(
        { sub: String(userId)}, 
        ACCESS_SECRET,
        { 
            algorithm: "HS256",
            expiresIn: ACCESS_TTL, 
            issuer: ISSUER, 
            audience: AUDIENCE 
        }
    );
}

function signRefreshToken(userId, sid, jti, ttlSeconds = REFRESH_TTL) {
    if (!Number.isSafeInteger(userId) || userId <= 0) {
        throw new TypeError("userId must be a positive integer");
    }
    if (typeof sid !== "string" || sid.length === 0) {
        throw new TypeError("sid must be a non-empty string");
    }
    if (typeof jti !== "string" || jti.length === 0) {
        throw new TypeError("jti must be a non-empty string");
    }
    if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds <= 0) {
        throw new TypeError("ttlSeconds must be a positive integer");
    }
    return jwt.sign({ 
            sub: String(userId), 
            sid,
            jti,
            type: 'refresh' 
        },
        REFRESH_SECRET,
        { 
            algorithm: "HS256",
            expiresIn: ttlSeconds, 
            issuer: ISSUER, 
            audience: AUDIENCE 
        }
    );
}

function verifyAccessToken(token) {
    return jwt.verify(token, ACCESS_SECRET, {
        algorithms: ["HS256"],
        issuer: ISSUER,
        audience: AUDIENCE,
    });
}

function verifyRefreshToken(token) {
    let payload;
    try {
        payload = jwt.verify(token, REFRESH_SECRET, {
            algorithms: ["HS256"],
            issuer: ISSUER,
            audience: AUDIENCE
        });
    } catch (error) {
        if (error instanceof jwt.JsonWebTokenError) {
            return null;
        }
        throw error;
    }

    if (
        payload?.type !== "refresh" ||
        !Number.isInteger(payload.exp) ||
        typeof payload.sub !== "string" ||
        !/^[1-9]\d*$/.test(payload.sub) ||
        typeof payload.sid !== "string" ||
        payload.sid.length === 0 ||
        typeof payload.jti !== "string" ||
        payload.jti.length === 0
    ) {
        return null;
    }

    return payload;
}

function hashToken(token) {
    if (typeof token !== "string" || token.length === 0) {
        throw new TypeError("token must be a non-empty string");
    }
    return crypto.createHash('sha256').update(token).digest('hex');
}

function compareHash(storedHash, incomingHash) {
    if (typeof storedHash !== "string" || typeof incomingHash !== "string") {
        return false;
    }
    if (
        storedHash.length === 0 ||
        storedHash.length !== incomingHash.length ||
        storedHash.length % 2 !== 0 ||
        !/^[0-9a-f]+$/i.test(storedHash) ||
        !/^[0-9a-f]+$/i.test(incomingHash)
    ) {
        return false;
    }

    const bufA = Buffer.from(storedHash, 'hex');
    const bufB = Buffer.from(incomingHash, 'hex');

    if (bufA.length === 0 || bufA.length !== bufB.length) {
        return false;
    }

    return crypto.timingSafeEqual(bufA, bufB);
}

module.exports = {
    signAccessToken,
    signRefreshToken,
    verifyAccessToken,
    hashToken,
    verifyRefreshToken,
    ACCESS_TTL,
    REFRESH_TTL,
    SESSION_MAX_TTL,
    compareHash
};