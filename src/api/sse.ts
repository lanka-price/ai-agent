import { Response } from "express";

export interface SSEClient {
  id: string;
  res: Response;
  heartbeat: NodeJS.Timeout;
}

export class SSEManager {
  private clients: Map<string, SSEClient[]> = new Map();

  public register(runId: string, res: Response): string {
    const clientId = `client_${Math.random().toString(36).slice(2, 10)}`;

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(`event: heartbeat\ndata: ${JSON.stringify({ timestamp: new Date().toISOString() })}\n\n`);
    }, 15_000);
    heartbeat.unref();
    const clientList = this.clients.get(runId) || [];
    clientList.push({ id: clientId, res, heartbeat });
    this.clients.set(runId, clientList);

    // Send connection established event
    this.sendEvent(res, "connected", { runId, clientId });

    res.on("close", () => {
      this.removeClient(runId, clientId);
    });

    return clientId;
  }

  public broadcast(runId: string, event: string, data: any) {
    const clientList = this.clients.get(runId);
    if (!clientList) return;

    for (const client of clientList) {
      this.sendEvent(client.res, event, data);
    }
  }

  private sendEvent(res: Response, event: string, data: any) {
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  }

  private removeClient(runId: string, clientId: string) {
    const clientList = this.clients.get(runId);
    if (!clientList) return;

    const removed = clientList.find((client) => client.id === clientId);
    if (removed) clearInterval(removed.heartbeat);
    const filtered = clientList.filter((c) => c.id !== clientId);
    if (filtered.length === 0) {
      this.clients.delete(runId);
    } else {
      this.clients.set(runId, filtered);
    }
  }
}

export const sseManager = new SSEManager();
