const express = require("express");
const cookieParser = require("cookie-parser");
const app = express();

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

app.get('/',(req,res)=>{
    res.status(200).json({
        message:"Cart service is running."
    })
})
const cartRoutes = require("./routes/cart.routes");

app.use("/api/cart", cartRoutes);

module.exports = app;