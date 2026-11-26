import type { NextApiRequest } from "next";
import type { NextApiResponseServerIO } from "@/types/next";
import { getIO, initIO } from "@/lib/realtime";

export const config = {
  api: {
    bodyParser: false,
  },
};

export default function handler(_req: NextApiRequest, res: NextApiResponseServerIO) {
  let io = getIO();
  if (!io && res.socket?.server) {
    io = initIO(res.socket.server);
  }
  if (io && res.socket?.server && !res.socket.server.io) {
    res.socket.server.io = io;
  }
  res.status(200).json({ ok: true, ready: true });
}
