export class ApiClient {
  private token: string | null = null;

  setToken(token: string | null): void {
    this.token = token;
  }

  getToken(): string | null {
    return this.token;
  }

  async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    if (this.token) {
      headers.set('Authorization', `Bearer ${this.token}`);
    }
    if (!(init.body instanceof FormData) && !headers.has('Content-Type') && init.body !== undefined) {
      headers.set('Content-Type', 'application/json');
    }

    const res = await fetch(path, { ...init, headers });
    const contentType = res.headers.get('content-type') || '';
    const isJson = contentType.includes('application/json');
    const data = isJson ? await res.json() : null;

    if (!res.ok) {
      const msg = (data && typeof data.error === 'string' && data.error) || `Erro HTTP ${res.status}`;
      throw new Error(msg);
    }

    return data as T;
  }

  async fetchBlobUrl(path: string): Promise<string> {
    const headers = new Headers();
    if (this.token) {
      headers.set('Authorization', `Bearer ${this.token}`);
    }
    const res = await fetch(path, { headers });
    if (!res.ok) {
      throw new Error(`Falha ao carregar mídia (${res.status})`);
    }
    const blob = await res.blob();
    return URL.createObjectURL(blob);
  }
}

export const api = new ApiClient();
