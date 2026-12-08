const express = require("express");
const router = express.Router();
const controller = require("../controllers/product.controller");
const createAuthMiddleware = require("../middlewares/auth.middleware");
const { uploadProductImages } = require("../middlewares/upload.middleware");
const {
  validateCreateProduct,
  validateUpdateProduct,
  validateProductId,
  validateListQuery,
} = require("../validators/product.validator");

const sellerOnly = createAuthMiddleware(["seller"]);

router.post(
  "/",
  sellerOnly,
  uploadProductImages,
  validateCreateProduct,
  controller.createProduct,
);
router.get("/", validateListQuery, controller.listProducts);
router.get("/seller", sellerOnly, controller.listSellerProducts);
router.get("/:id", validateProductId, controller.getProduct);
router.patch(
  "/:id",
  sellerOnly,
  validateUpdateProduct,
  controller.updateProduct,
);
router.delete(
  "/:id",
  sellerOnly,
  validateProductId,
  controller.deleteProduct,
);

module.exports = router;