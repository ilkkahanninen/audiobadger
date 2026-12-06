// Types for the parts of Roon's extension libraries (RoonLabs on GitHub) that AudioBadger uses.

declare module 'node-roon-api' {
  namespace RoonApi {
    interface Core {
      core_id: string;
      display_name: string;
      display_version: string;
      services: {
        RoonApiTransport: import('node-roon-api-transport').Service;
        RoonApiBrowse: import('node-roon-api-browse').Service;
        /** Optional: present when the Core provides it. */
        RoonApiImage?: import('node-roon-api-image').Service;
      };
    }
    interface Options {
      extension_id: string;
      display_name: string;
      display_version: string;
      publisher: string;
      email: string;
      website?: string;
      log_level?: string;
      get_persisted_state?: () => Record<string, unknown>;
      set_persisted_state?: (state: Record<string, unknown>) => void;
      core_paired?: (core: Core) => void;
      core_unpaired?: (core: Core) => void;
    }
  }
  class RoonApi {
    constructor(opts: RoonApi.Options);
    init_services(opts: { required_services?: unknown[]; optional_services?: unknown[]; provided_services?: unknown[] }): void;
    start_discovery(): void;
    stop_discovery(): void;
    disconnect_all(): void;
  }
  export = RoonApi;
}

declare module 'node-roon-api-transport' {
  namespace RoonApiTransport {
    /** `false` on success, otherwise the error's name. */
    type Result = false | string;
    interface Volume {
      type: string;
      min: number;
      max: number;
      value: number;
      step: number;
      is_muted?: boolean;
    }
    interface Output {
      output_id: string;
      zone_id: string;
      display_name: string;
      volume?: Volume;
    }
    interface NowPlaying {
      seek_position?: number | null;
      length?: number;
      one_line?: { line1: string };
      two_line?: { line1: string; line2?: string };
      three_line?: { line1: string; line2?: string; line3?: string };
    }
    interface Zone {
      zone_id: string;
      display_name: string;
      outputs: Output[];
      state: 'playing' | 'paused' | 'loading' | 'stopped';
      now_playing?: NowPlaying;
      settings?: { loop: 'loop' | 'loop_one' | 'disabled'; shuffle: boolean; auto_radio: boolean };
    }
    interface ZonesMessage {
      zones?: Zone[];
      zones_added?: Zone[];
      zones_changed?: Zone[];
      zones_removed?: string[];
      zones_seek_changed?: { zone_id: string; seek_position?: number | null; queue_time_remaining?: number }[];
    }
    interface Service {
      subscribe_zones(cb: (response: string, msg: ZonesMessage) => void): void;
      control(zone: string, control: 'play' | 'pause' | 'playpause' | 'stop' | 'previous' | 'next', cb?: (err: Result) => void): void;
      change_settings(
        zone: string,
        settings: { loop?: 'loop' | 'loop_one' | 'disabled'; shuffle?: boolean; auto_radio?: boolean },
        cb?: (err: Result) => void,
      ): void;
      change_volume(output: string, how: 'absolute' | 'relative' | 'relative_step', value: number, cb?: (err: Result) => void): void;
    }
  }
  class RoonApiTransport {}
  export = RoonApiTransport;
}

declare module 'node-roon-api-browse' {
  namespace RoonApiBrowse {
    interface Item {
      title: string;
      subtitle?: string | null;
      item_key?: string;
      image_key?: string | null;
      hint?: 'action' | 'action_list' | 'list' | 'header' | null;
      input_prompt?: { prompt: string; action: string };
    }
    interface BrowseOptions {
      hierarchy: string;
      multi_session_key?: string;
      item_key?: string;
      input?: string;
      zone_or_output_id?: string;
      pop_all?: boolean;
      pop_levels?: number;
    }
    interface BrowseResult {
      action: 'message' | 'none' | 'list' | 'replace_item' | 'remove_item';
      list?: { title: string; count: number; level: number };
      message?: string;
      is_error?: boolean;
    }
    interface LoadResult {
      items: Item[];
      offset: number;
      list: { title: string; count: number; level: number };
    }
    interface Service {
      browse(opts: BrowseOptions, cb: (err: false | string, body: BrowseResult) => void): void;
      load(
        opts: { hierarchy: string; multi_session_key?: string; offset?: number; count?: number },
        cb: (err: false | string, body: LoadResult) => void,
      ): void;
    }
  }
  class RoonApiBrowse {}
  export = RoonApiBrowse;
}

declare module 'node-roon-api-image' {
  namespace RoonApiImage {
    interface Service {
      get_image(
        image_key: string,
        opts: { scale: 'fit' | 'fill' | 'stretch'; width: number; height: number; format?: 'image/jpeg' | 'image/png' },
        cb: (err: string | false, contentType: string, image: Buffer) => void,
      ): void;
    }
  }
  class RoonApiImage {}
  export = RoonApiImage;
}
