const app = require("./app");
const { pool, testConnection } = require("./config/db");
const { testRedisConnection, closeRedis }  = require("./config/redis");

async function start() {
    try {
        await testConnection();
        await testRedisConnection();

        const port = Number(process.env.PORT) || 3000;
        const server = app.listen(port, "0.0.0.0", () => {
            console.log(`Server running at http://localhost:${port}`);
        });

        let isShuttingDown = false;
        const shutdown = async (signal) => {
            if (isShuttingDown === true) return;
            isShuttingDown = true;
            console.log(`Received ${signal}, shutting down gracefully...`);
            server.close(async () => {
                try {
                    await closeRedis();
                    await pool.end();
                    process.exit(0);
                } catch (err) {
                    console.error("Error during shutdown: ", err);
                    process.exit(1);
                }
            });
        };

        process.on("SIGTERM", () => shutdown("SIGTERM"));
        process.on("SIGINT", () => shutdown("SIGINT"));
    } catch (err) {
        console.error("Service Startup Failed: ", err);
        process.exit(1);
    }
}

start();