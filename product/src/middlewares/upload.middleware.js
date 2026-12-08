const multer = require("multer");

const MAX_FILES = 5;
const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5MB
const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp"];

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE, files: MAX_FILES },
  fileFilter: (req, file, cb) => {
    if (!ALLOWED_TYPES.includes(file.mimetype)) {
      const err = new Error("Only JPEG, PNG and WEBP images are allowed");
      err.code = "INVALID_FILE_TYPE";
      return cb(err);
    }
    cb(null, true);
  },
});

const multerMessages = {
  LIMIT_FILE_SIZE: "Each image must be 5MB or smaller",
  LIMIT_FILE_COUNT: `You can upload at most ${MAX_FILES} images`,
  LIMIT_UNEXPECTED_FILE: `Send up to ${MAX_FILES} images in the "images" field`,
};

const uploadProductImages = (req, res, next) => {
  upload.array("images", MAX_FILES)(req, res, (err) => {
    if (!err) return next();

    if (err instanceof multer.MulterError) {
      return res
        .status(400)
        .json({ message: multerMessages[err.code] || err.message });
    }
    if (err.code === "INVALID_FILE_TYPE") {
      return res.status(400).json({ message: err.message });
    }
    return next(err);
  });
};

module.exports = { uploadProductImages };