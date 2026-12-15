const crypto = require("crypto");

const sha = (value) =>
  crypto.createHash("sha256").update(String(value)).digest();

// sirf dusri services ke liye: user token se nahi, shared key se
const internalOnly = (req, res, next) => {
  const expected = process.env.INTERNAL_API_KEY;
  const provided = req.headers["x-internal-key"];

  // key set nahi hai to bhi band rahe (fail closed)
  if (!expected || typeof provided !== "string") {
    return res.status(401).json({ message: "Unauthorized" });
  }

  if (!crypto.timingSafeEqual(sha(expected), sha(provided))) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  next();
};

module.exports = internalOnly;