require('dotenv').config();

const express = require('express');

const authRouter = require("./routes/auth");
const userRouter = require("./routes/users");
const projectRouter = require("./routes/projects");
const tasksRouter = require("./routes/tasks");

const cookieParser = require("cookie-parser");

const app = express();

app.use(cookieParser());

// 日志中间件
app.use((req, res, next) => {
    console.log(`${req.method} ${req.originalUrl}`);
    next();
});

app.use(express.json());

app.get("/health", (req, res) => {
    res.status(200).json({ status: "ok" });
})
app.use("/api/v1/auth", authRouter); 
app.use("/api/v1/users", userRouter);
app.use("/api/v1/projects", projectRouter);
app.use("/api/v1/tasks", tasksRouter); 

app.use((req, res) => {
    res.status(404).json({ error: "Not Found" });
});

// 错误处理中间件
app.use((err, req, res, next) => {
    console.error(err);
    const status = err.status || 500;
    res.status(status).json({
        error: status >= 500 ? "Internal Server Error" : (err.message || "Request Error"),
    });
});

module.exports = app;