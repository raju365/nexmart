const { Server } = require("socket.io");
const jwt = require("jsonwebtoken");
const { parseCookie } = require("cookie");
const agent = require("../agent/agent");


const textOf = (content) =>
  typeof content === "string"
    ? content
    : (content || []).map((part) => part.text || "").join("");

async function initSocketServer(httpServer) {
  const io = new Server(httpServer, {
    cors: {
      origin: process.env.CLIENT_ORIGIN || "http://localhost:5173",
      credentials: true,
    },
  });

  io.use((socket, next) => {
    const cookies = socket.handshake.headers?.cookie;
    const { token } = cookies ? parseCookie(cookies) : {};
    if (!token) return next(new Error("token not provided"));

    try {
      socket.user = jwt.verify(token, process.env.JWT_SECRET);
      socket.token = token;
      next();
    } catch (err) {
      next(new Error("Invalid token"));
    }
  });

  io.on("connection", (socket) => {
    console.log("User connected:", socket.user.id);
    let busy = false;

    socket.on("message", async (data) => {
      if (typeof data !== "string" || !data.trim() || data.length > 1000) {
        return socket.emit("ai-error", { message: "Invalid message." });
      }
      if (busy) {
        return socket.emit("ai-error", {
          message: "Please wait for the reply.",
        });
      }
      
      console.log("User message:", data);
      busy = true;
      try {
        const agentResponse = await agent.invoke(
          { messages: [{ role: "user", content: data }] },
          {
            configurable: { thread_id: socket.user.id }, // history yahin se
            metadata: { token: socket.token },
            recursionLimit: 12, // tool loop na ho
          },
        );

        const last = agentResponse.messages[agentResponse.messages.length - 1];
        socket.emit("ai-message", textOf(last.content));
        console.log("AI reply:", textOf(last.content));
      } catch (error) {
        console.error("AI Agent Error:", error.message);
        socket.emit("ai-error", {
          message: "Something went wrong while processing your message.",
        });
      } finally {
        busy = false;
      }
    });
  });
}

module.exports = { initSocketServer };
