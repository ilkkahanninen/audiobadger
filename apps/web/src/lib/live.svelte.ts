/**
 * A self-reconnecting WebSocket that keeps the latest server snapshot in reactive state.
 */
export class Live<T> {
  state = $state<T | null>(null);
  connected = $state(false);
  /** serverTime - Date.now(), so server timestamps can be compared with the local clock. */
  clockOffset = $state(0);
  kicked = $state(false);

  private ws: WebSocket | null = null;
  private retry = 0;
  private stopped = false;

  constructor(
    private readonly path: string,
    private readonly stateType: string,
  ) {}

  start(): () => void {
    this.stopped = false;
    this.connect();
    const onVisible = () => {
      if (document.visibilityState === 'visible' && !this.connected) this.connect();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      this.stopped = true;
      document.removeEventListener('visibilitychange', onVisible);
      this.ws?.close();
    };
  }

  /** Reconnect so the server re-reads our cookie (after joining). */
  reconnect(): void {
    this.ws?.close();
  }

  private connect(): void {
    if (this.stopped || this.kicked) return;
    this.ws?.close();
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}${this.path}`);
    this.ws = ws;
    ws.onopen = () => {
      this.connected = true;
      this.retry = 0;
    };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.type === this.stateType) {
        this.state = msg.state;
        const serverTime = msg.state.serverTime ?? msg.state.party?.serverTime;
        if (typeof serverTime === 'number') this.clockOffset = serverTime - Date.now();
      } else if (msg.type === 'kicked') {
        this.kicked = true;
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.connected = false;
      if (this.stopped || this.kicked) return;
      const delay = Math.min(10_000, 500 * 2 ** this.retry++);
      setTimeout(() => this.connect(), delay);
    };
  }
}
