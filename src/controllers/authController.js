const service = require("../services/authService");

const { registerSchema, loginSchema } = require("../schemas/user");

const REFRESH_COOKIE_NAME = "refreshToken";
const REFRESH_COOKIE_PATH = "/api/v1/auth";

async function register(req, res, next) {
    const validation = registerSchema.safeParse(req.body);
    if (!validation.success) {
        return res.status(400).json({
            error: validation.error.issues.map((issue) => ({
                path: issue.path.join(".") || "(root)",
                message: issue.message,
            })),
        });
    }

    try {
        const result = await service.register(validation.data);
        return res.status(201).json({
            "success": true,
            "message": "Created",
            "data": {
                "id": result.id,
                "name": result.name,
                "account": result.account
            }
        });
    } catch (error) {
        next(error);
    }
}

async function login(req, res, next) {
    const validation = loginSchema.safeParse(req.body);
    if (!validation.success) {
        return res.status(400).json({
            error: validation.error.issues.map((issue) => ({
                path: issue.path.join(".") || "(root)",
                message: issue.message,
            })),
        });
    }

    try {
        const { account, password } = validation.data;

        const { user, accessToken, refreshToken, refreshTtlSeconds } = await service.login(account, password);

        res.cookie(REFRESH_COOKIE_NAME, refreshToken, {
            httpOnly: true,
            secure: process.env.NODE_ENV === "production",
            sameSite: 'lax',
            maxAge: refreshTtlSeconds * 1000,
            path: REFRESH_COOKIE_PATH
        });
        
        return res.status(200).json({
            "success": true,
            accessToken,
            "user": {
                "id": user.id,
                "name": user.name,
                "account": user.account
            },
        });
    } catch (error) {
        next(error);
    }
}

async function refresh(req, res, next) {
    const oldToken = req.cookies?.[REFRESH_COOKIE_NAME];
    if (!oldToken) {
        return res.status(401).json({
            error: "Refresh token is required"
        });
    }

    try {
        const { newToken, accessToken, refreshTtlSeconds } = await service.refresh(oldToken);
        res.cookie(REFRESH_COOKIE_NAME, newToken, {
            httpOnly: true,
            secure: process.env.NODE_ENV === "production",
            sameSite: "lax",
            path: REFRESH_COOKIE_PATH,
            maxAge: refreshTtlSeconds * 1000,
        });
 
        return res.status(200).json({
            success: true,
            accessToken,
        });
    } catch (error) {
        next(error);
    }
}

async function logout(req, res, next) {
    const refreshToken = req.cookies?.[REFRESH_COOKIE_NAME];

    try {
        if (refreshToken) {
            await service.logout(refreshToken);
        }
        res.clearCookie(REFRESH_COOKIE_NAME, {
            httpOnly: true,
            secure: process.env.NODE_ENV === "production",
            sameSite: "lax",
            path: REFRESH_COOKIE_PATH,
        });

        return res.status(204).end();
    } catch (error) {
        return next(error);
    }
}

module.exports = {
    login,
    register,
    logout,
    refresh
};