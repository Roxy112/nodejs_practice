const { createClient } = require("redis");

const redis = createClient({
    socket: {
        host: process.env.REDIS_HOST || "127.0.0.1",
        port: Number(process.env.REDIS_PORT) || 6379,
    },
    password: process.env.REDIS_PASSWORD || undefined,
    database: Number(process.env.REDIS_DB) || 0,
});

redis.on("error", (err) => {
    console.error("Redis Client Error:", err.message);
});

async function testRedisConnection() {
    if (!redis.isOpen) {
        await redis.connect();
    }
    const pong = await redis.ping();
    if (pong !== "PONG") {
        throw new Error(`Unexpected Redis PING response: ${pong}`);
    }
    console.log("Redis Connection Create Success");
}

async function closeRedis() {
    if (redis.isOpen) {
        await redis.close();
    }
}

module.exports = { 
    redis, 
    testRedisConnection, 
    closeRedis 
};