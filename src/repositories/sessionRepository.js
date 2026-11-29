const { redis } = require("../config/redis");

const REFRESH_KEY_PREFIX = "refresh:";
 
function buildRefreshKey(hashedRefreshToken) {
    return `${REFRESH_KEY_PREFIX}${hashedRefreshToken}`;
}

async function createSession(session) {
    if (!session || typeof session !== "object") {
        throw new TypeError("session must be an object");
    }
    const { sid, hashedRefreshToken, ttlSeconds } = session;

    if (typeof sid !== "string" || sid.length === 0) {
        throw new TypeError("sid must be a non-empty string");
    }
    if (typeof hashedRefreshToken !== "string" || hashedRefreshToken.length === 0) {
        throw new TypeError("hashedRefreshToken must be a non-empty string");
    }
    if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds <= 0) {
        throw new TypeError("ttlSeconds must be a positive integer");
    }

    return redis.set(buildRefreshKey(hashedRefreshToken), sid, {
        expiration: { type: "EX", value: ttlSeconds }
    });
}

module.exports = {
    createSession
};
