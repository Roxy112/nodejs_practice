const express = require("express");
const router = express.Router();
const { authMiddleware } = require("../middlewares/authMiddleware");
const controller = require("../controllers/authController");

router.post("/refresh", controller.refresh);

router.post("/register", controller.register);

router.post("/login", controller.login);

router.post("/logout", controller.logout);

router.use(authMiddleware);

module.exports = router;