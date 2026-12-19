/** 每用户一个 Durable Object 实例：持有该账号的在线 WebSocket 连接并广播状态更新 */

declare const WebSocketPair: { new (): { 0: WebSocket; 1: WebSocket } };

export interface SyncHubStateLike {
  acceptWebSocket(ws: WebSocket): void;
  getWebSockets(): WebSocket[];
}

export class SyncHub {
  private readonly state: SyncHubStateLike;

  constructor(state: SyncHubStateLike) {
    this.state = state;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/broadcast') {
      if (request.method !== 'POST') {
        return new Response('Method Not Allowed', { status: 405 });
      }
      const message = await request.text();
      let delivered = 0;
      for (const ws of this.state.getWebSockets()) {
        try {
          ws.send(message);
          delivered += 1;
        } catch {
          // 忽略已断开的连接
        }
      }
      return new Response(JSON.stringify({ delivered }), {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    }

    if ((request.headers.get('Upgrade') ?? '').toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.state.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client } as ResponseInit & {
      webSocket: WebSocket;
    });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    try {
      const text = typeof message === 'string' ? message : new TextDecoder().decode(message);
      const data = JSON.parse(text) as { type?: string };
      if (data?.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong' }));
      }
    } catch {
      // 忽略无法解析的消息
    }
  }

  async webSocketClose(ws: WebSocket, code?: number): Promise<void> {
    try {
      ws.close(code && code !== 1005 ? code : 1000, 'closed');
    } catch {
      // 忽略重复关闭
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close(1011, 'error');
    } catch {
      // 忽略
    }
  }
}
