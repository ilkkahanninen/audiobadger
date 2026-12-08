import type { CollectionView } from '@badger/shared';

/** What adding a song answers. */
export interface AddResponse {
  itemId: number;
  /** The song was already waiting. */
  duplicate: boolean;
  /** …and the request counted as a vote for it. */
  voted?: boolean;
  title: string;
}

/** A link was added as a song, or it's an album or playlist to pick songs from. */
export type SubmitResponse = AddResponse | { collection: CollectionView };

/** Over the Internet, the relay asks for the party's password again: its login page does that. */
function loginAgain(status: number, data: unknown): boolean {
  if (status !== 401 || !(data as { relayLogin?: boolean }).relayLogin) return false;
  location.reload();
  return true;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok && loginAgain(res.status, data)) return new Promise<T>(() => {});
  if (!res.ok) throw new ApiError((data as { error?: string }).error ?? `Request failed (${res.status})`, res.status);
  return data as T;
}

export const api = {
  get: <T>(url: string) => request<T>('GET', url),
  post: <T>(url: string, body: unknown = {}) => request<T>('POST', url, body),
  patch: <T>(url: string, body: unknown) => request<T>('PATCH', url, body),
  delete: <T>(url: string) => request<T>('DELETE', url),
};

/** Upload with progress (fetch can't report upload progress). */
export function uploadFile<T>(url: string, file: File, onProgress: (fraction: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let data: { error?: string } = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {}
      if (loginAgain(xhr.status, data)) return;
      if (xhr.status >= 200 && xhr.status < 300) resolve(data as T);
      else reject(new ApiError(data.error ?? `Upload failed (${xhr.status})`, xhr.status));
    };
    xhr.onerror = () => reject(new ApiError('Upload failed. Check your connection.', 0));
    const form = new FormData();
    form.append('file', file);
    xhr.send(form);
  });
}
