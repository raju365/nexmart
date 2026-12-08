const { body, param, query, validationResult } = require("express-validator");

const handleValidation = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ errors: errors.array() });
  }
  next();
};

const variantRules = [
  body("variants").optional().isArray().withMessage("Variants must be an array"),
  body("variants.*.sku").trim().notEmpty().withMessage("Each variant needs a sku"),
  body("variants.*.stock")
    .optional()
    .isInt({ min: 0 })
    .withMessage("Variant stock must be an integer >= 0"),
];

const validateCreateProduct = [
  body("title").trim().notEmpty().withMessage("Title is required"),
  body("description").optional().isString().trim(),
  body("category").optional().isString().trim().notEmpty(),
  body("price.amount")
    .isFloat({ min: 0 })
    .withMessage("Price amount must be a number >= 0"),
  body("price.currency")
    .optional()
    .isIn(["USD", "INR"])
    .withMessage("Currency must be USD or INR"),
  body("stock")
    .optional()
    .isInt({ min: 0 })
    .withMessage("Stock must be an integer >= 0"),
  ...variantRules,
  handleValidation,
];

const validateUpdateProduct = [
  param("id").isMongoId().withMessage("Invalid product id"),
  body("title").optional().trim().notEmpty().withMessage("Title is required"),
  body("description").optional().isString().trim(),
  body("category").optional().isString().trim().notEmpty(),
  body("price.amount")
    .optional()
    .isFloat({ min: 0 })
    .withMessage("Price amount must be a number >= 0"),
  body("price.currency")
    .optional()
    .isIn(["USD", "INR"])
    .withMessage("Currency must be USD or INR"),
  ...variantRules,
  body("images").optional().isArray().withMessage("Images must be an array"),
  body("images.*.url").isURL().withMessage("Each image needs a valid url"),
  handleValidation,
];

const validateProductId = [
  param("id").isMongoId().withMessage("Invalid product id"),
  handleValidation,
];

const validateListQuery = [
  query("page").optional().isInt({ min: 1 }).withMessage("Invalid page"),
  query("limit")
    .optional()
    .isInt({ min: 1, max: 50 })
    .withMessage("Limit must be between 1 and 50"),
  query("minPrice").optional().isFloat({ min: 0 }),
  query("maxPrice").optional().isFloat({ min: 0 }),
  query("sort")
    .optional()
    .isIn(["newest", "price_asc", "price_desc"])
    .withMessage("Sort must be newest, price_asc or price_desc"),
  handleValidation,
];

module.exports = {
  validateCreateProduct,
  validateUpdateProduct,
  validateProductId,
  validateListQuery,
};