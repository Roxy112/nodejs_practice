const fs = require("fs/promises");
const path = require("path");
const { getDbConnection, loadSqlFile } = require("./db");

const MIGRATIONS_DIR = path.join(__dirname, "migrations");

async function getMigrationFiles(targetFile) {
    const entries = await fs.readdir(MIGRATIONS_DIR, { withFileTypes: true });
    const sqlFiles = entries
        .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
        .map((entry) => entry.name)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    if (!targetFile) {
        return sqlFiles;
    }

    const normalizedTarget = path.basename(targetFile);
    if (normalizedTarget !== targetFile || !sqlFiles.includes(normalizedTarget)) {
        throw new Error(`Migration file not found in scripts/migrations: ${targetFile}`);
    }

    return [normalizedTarget];
}

function extractStatusMessages(results) {
    const resultList = Array.isArray(results) ? results : [results];
    return resultList
        .flatMap((item) => (Array.isArray(item) ? item : []))
        .map((row) => row && row.status)
        .filter(Boolean);
}

async function migrate() {
    let connection;
    try {
        const targetFile = process.argv[2];
        const migrationFiles = await getMigrationFiles(targetFile);

        if (migrationFiles.length === 0) {
            console.log("No migration files found in scripts/migrations");
            return;
        }

        connection = await getDbConnection();
        console.log("Running database migrations...");

        for (const fileName of migrationFiles) {
            console.log(`Applying migration: ${fileName}`);
            const migrationSql = await loadSqlFile(path.join("migrations", fileName));
            const [results] = await connection.query(migrationSql);

            const statusMessages = extractStatusMessages(results);
            for (const message of statusMessages) {
                console.log(`  ${message}`);
            }

            console.log(`Completed migration: ${fileName}`);
        }

        console.log("Database migrations completed");
    } catch (err) {
        console.error("Migration failed:", err.message);
        process.exitCode = 1;
    } finally {
        if (connection) await connection.end();
    }
}

migrate();
