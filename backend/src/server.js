import http from "http";

import app from "./app.js";
import { initSocket } from "./sockets/index.js";

const PORT = process.env.PORT || 5000;

const server = http.createServer(app);
initSocket(server);

server.listen(PORT, () => {
  console.log(`Connectly server running on port ${PORT}`);
});