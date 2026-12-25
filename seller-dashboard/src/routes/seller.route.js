
const express = require("express");
const createAuthMiddleware = require("../middlewares/auth.middleware");
const controller = require("../controllers/seller.controller");

const router = express.Router();

const sellerOnly = createAuthMiddleware(["seller"]);

router.get("/metrics", sellerOnly, controller.getMetrics);

router.get("/orders", sellerOnly, controller.getOrders);

router.get("/products", sellerOnly, controller.getProducts);

module.exports = router;
