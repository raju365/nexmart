const exprss = require("express");

const app = exprss();
app.get("/", (req, res) => {
  res.status(200).json({
    message: "Ai service is running smoothly.",
  });
});

module.exports = app;
