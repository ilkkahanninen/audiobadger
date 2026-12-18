import { CLOSE_LOGIN_NEEDED, CLOSE_PARTY_OFFLINE } from '@badger/relay/protocol';

/**
 * A self-reconnecting WebSocket that keeps the latest server snapshot in reactive state.
 */
export class Live<T> {
  state = $state<T | null>(null);
  connected = $state(false);
  /** serverTime - Date.now(), so server timestamps can be compared with the local clock. */
  clockOffset = $state(0);
  kicked = $state(false);
  /** Over the Internet: the relay is up, but the party's laptop isn't connected to it. */
  partyOffline = $state(false);

  private ws: WebSocket | null = null;
  private retry = 0;
  private stopped = false;
  /** The build of the web pages the server served first (see reloadOnUpdate). */
  private build: string | null = null;

  /** With `reloadOnUpdate`, the page reloads itself once the server serves a new build of the web pages (after an update). */
  constructor(
    private readonly path: string,
    private readonly stateType: string,
    private readonly options: { reloadOnUpdate?: boolean } = {},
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
      this.partyOffline = false;
      this.retry = 0;
    };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (this.options.reloadOnUpdate && typeof msg.build === 'string') {
        if (this.build !== null && msg.build !== this.build) return location.reload();
        this.build = msg.build;
      }
      if (msg.type === this.stateType) {
        this.state = msg.state;
        const serverTime = msg.state.serverTime ?? msg.state.party?.serverTime;
        if (typeof serverTime === 'number') this.clockOffset = serverTime - Date.now();
      } else if (msg.type === 'kicked') {
        this.kicked = true;
      }
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.connected = false;
      // Over the Internet, after the party's password changed: the relay's login page asks for the new one.
      if (ev.code === CLOSE_LOGIN_NEEDED) return location.reload();
      if (ev.code === CLOSE_PARTY_OFFLINE) this.partyOffline = true;
      if (this.stopped || this.kicked) return;
      const delay = Math.min(10_000, 500 * 2 ** this.retry++);
      setTimeout(() => this.connect(), delay);
    };
  }
}
