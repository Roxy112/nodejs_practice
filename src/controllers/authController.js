const service = require("../services/authService");

const { registerSchema, loginSchema } = require("../schemas/user");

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

        res.cookie("refreshToken", refreshToken, {
            httpOnly: true,
            secure: process.env.NODE_ENV === "production",
            sameSite: 'lax',
            maxAge: refreshTtlSeconds * 1000,
            path: '/api/v1/auth/'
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

async function logout(req, res, next) {

}

module.exports = {
    login,
    register,
    logout
};