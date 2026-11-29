// Ensure .env.test is loaded before initializing Redis client.
require("./testDb");
const { redis, testRedisConnection, closeRedis } = require("../../src/config/redis");

const TEST_REDIS_DB = Number(process.env.REDIS_DB);
if (!Number.isInteger(TEST_REDIS_DB) || TEST_REDIS_DB <= 0) {
    throw new Error(`Refusing to run tests on non-test Redis DB: ${process.env.REDIS_DB}`);
}

async function setupTestRedis() {
    await testRedisConnection();
}

async function cleanTestRedis() {
    await redis.flushDb();
}

async function teardownTestRedis() {
    await closeRedis();
}

module.exports = {
    setupTestRedis,
    cleanTestRedis,
    teardownTestRedis,
};
