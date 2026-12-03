const { redis } = require("../config/redis");

const SESSION_KEY_PREFIX = "taskhub:refresh:session:";

function buildSessionKey(sid) {
    return `${SESSION_KEY_PREFIX}${sid}`;
}

function assertNonEmptyString(value, fieldName) {
    if (typeof value !== "string" || value.trim().length === 0) {
        throw new TypeError(`${fieldName} must be a non-empty string`);
    }
}

function assertPositiveSafeInteger(value, fieldName) {
    if (!Number.isSafeInteger(value) || value <= 0) {
        throw new TypeError(`${fieldName} must be a positive integer`);
    }
}

async function createSession(session) {
    if (!session || typeof session !== "object" || Array.isArray(session)) {
        throw new TypeError("session must be an object");
    }

    const {
        sid,
        userId,
        tokenHash,
        jti,
        createdAt,
        lastRotatedAt,
        expiresAt,
        sessionExpiresAt,
        authVersion,
    } = session;

    assertNonEmptyString(sid, "sid");
    assertPositiveSafeInteger(userId, "userId");
    assertNonEmptyString(tokenHash, "tokenHash");
    assertNonEmptyString(jti, "jti");
    assertPositiveSafeInteger(createdAt, "createdAt");
    assertPositiveSafeInteger(lastRotatedAt, "lastRotatedAt");
    assertPositiveSafeInteger(expiresAt, "expiresAt");
    assertPositiveSafeInteger(sessionExpiresAt, "sessionExpiresAt");
    assertPositiveSafeInteger(authVersion, "authVersion");

    if (lastRotatedAt < createdAt) {
        throw new RangeError("lastRotatedAt must be greater than or equal to createdAt");
    }
    if (expiresAt <= lastRotatedAt) {
        throw new RangeError("expiresAt must be greater than lastRotatedAt");
    }
    if (expiresAt <= Date.now()) {
        throw new RangeError("expiresAt must be in the future");
    }
    if (sessionExpiresAt < expiresAt) {
        throw new RangeError("sessionExpiresAt must be greater than or equal to expiresAt");
    }

    const payload = {
        userId,
        tokenHash,
        jti,
        createdAt,
        lastRotatedAt,
        expiresAt,
        sessionExpiresAt,
        authVersion
    };

    return redis.set(buildSessionKey(sid), JSON.stringify(payload), {
        expiration: { type: "PXAT", value: expiresAt },
        condition: "NX",
    });
}

async function getSession(sid) {
    assertNonEmptyString(sid, "sid");
    const key = buildSessionKey(sid);

    const raw = await redis.get(key);
    if (raw === null) return null;

    let session;
    try {
        session = JSON.parse(raw);
    } catch {
        return null;
    }

    if (typeof session !== 'object' || session === null || Array.isArray(session)) {
        return null;
    }

    const {
        userId,
        tokenHash,
        jti,
        createdAt,
        lastRotatedAt,
        expiresAt,
        sessionExpiresAt,
        authVersion
    } = session;

    try { 
        assertNonEmptyString(sid, "sid");
        assertPositiveSafeInteger(userId, "userId");
        assertNonEmptyString(tokenHash, "tokenHash");
        assertNonEmptyString(jti, "jti");
        assertPositiveSafeInteger(createdAt, "createdAt");
        assertPositiveSafeInteger(lastRotatedAt, "lastRotatedAt");
        assertPositiveSafeInteger(expiresAt, "expiresAt");
        assertPositiveSafeInteger(sessionExpiresAt, "sessionExpiresAt");
        assertPositiveSafeInteger(authVersion, "authVersion");
    } catch (err) {
        return null;
    }

    const now = Date.now();
    if (
        !Number.isFinite(expiresAt) || 
        !Number.isFinite(sessionExpiresAt) || 
        expiresAt <= now ||
        sessionExpiresAt <= now
    ) {
        return null;
    }

    return {sid, ...session};
}

const ROTATE_SESSION_LUA = `
    local key = KEYS[1]
    local expectedOldHash = ARGV[1]
    local expectedUserId = tonumber(ARGV[2])
    local newHash = ARGV[3]
    local newJti = ARGV[4]
    local now = tonumber(ARGV[5])
    local nextExpiresAt = tonumber(ARGV[6])
 
    local raw = redis.call('GET', key)
    if not raw then
        return -1
    end
 
    local ok, session = pcall(cjson.decode, raw)
    if not ok or type(session) ~= 'table' then
        return -1
    end
 
    if not session.tokenHash or not session.expiresAt or not session.sessionExpiresAt or not session.userId then
        return -1
    end
 
    if session.expiresAt <= now or session.sessionExpiresAt <= now then
        redis.call('DEL', key)
        return -1
    end
 
    if session.userId ~= expectedUserId or session.tokenHash ~= expectedOldHash then
        return 0
    end
 
    local cappedExpiresAt = nextExpiresAt
    if cappedExpiresAt > session.sessionExpiresAt then
        cappedExpiresAt = session.sessionExpiresAt
    end
    if cappedExpiresAt <= now then
        redis.call('DEL', key)
        return -1
    end
 
    session.tokenHash = newHash
    session.jti = newJti
    session.lastRotatedAt = now
    session.expiresAt = cappedExpiresAt
 
    redis.call('SET', key, cjson.encode(session), 'PXAT', cappedExpiresAt)
    return 1
`;

async function refresh(sid, oldHash, userId, newHash, newJti, now, nextExpiresAt) {
    assertNonEmptyString(sid, "sid");
    assertNonEmptyString(oldHash, "oldHash");
    assertPositiveSafeInteger(userId, "userId");
    assertNonEmptyString(newHash, "newHash");
    assertNonEmptyString(newJti, "newJti");
    assertPositiveSafeInteger(now, "now");
    assertPositiveSafeInteger(nextExpiresAt, "nextExpiresAt");

    const result = await redis.eval(ROTATE_SESSION_LUA, {
        keys: [buildSessionKey(sid)],
        arguments: [
            String(oldHash),
            String(userId),
            String(newHash),
            String(newJti),
            String(now),
            String(nextExpiresAt),
        ],
    });

    return result;
}

async function deleteSession(sid) {
    assertNonEmptyString(sid, "sid");
    return redis.del(buildSessionKey(sid));
}

const DELETE_SESSION_LUA = `
    local key = KEYS[1]
    local expectedTokenHash = ARGV[1]
    local expectedUserId = tonumber(ARGV[2])

    if not expectedTokenHash or expectedTokenHash == '' or not expectedUserId then
        return 0
    end

    local raw = redis.call('GET', key)
    if not raw then
        return -1
    end

    local ok, session = pcall(cjson.decode, raw)
    if not ok or type(session) ~= 'table' then
        return -1
    end

    if type(session.userId) ~= 'number' or type(session.tokenHash) ~= 'string' or session.tokenHash == '' then
        return -1
    end

    if session.userId ~= expectedUserId or session.tokenHash ~= expectedTokenHash then
        return 0
    end

    redis.call('DEL', key)
    return 1
`;

async function deleteSessionIfMatch(sid, tokenHash, userId) {
    assertNonEmptyString(sid, "sid");
    assertNonEmptyString(tokenHash, "tokenHash");
    assertPositiveSafeInteger(userId, "userId");

    return redis.eval(DELETE_SESSION_LUA, {
        keys: [buildSessionKey(sid)],
        arguments: [String(tokenHash), String(userId)],
    });
}

module.exports = {
    createSession,
    getSession,
    refresh,
    deleteSession,
    deleteSessionIfMatch
};
