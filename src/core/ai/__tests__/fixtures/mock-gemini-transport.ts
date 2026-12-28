export interface RecordedMockRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  bodyText: string | null;
  bodyJson: unknown;
}

export type MockTransportReply =
  | {
      status: number;
      json?: unknown;
      text?: string;
      headers?: Record<string, string>;
      delayMs?: number;
    }
  | {
      networkError: string;
    };

/**
 * Deterministic scripted `fetch` mock for Gemini REST testing and chaos fault injection.
 * Captures every outbound request (URL, headers, parsed JSON body) for strict security & contract assertions.
 */
export class MockGeminiTransport {
  readonly requests: RecordedMockRequest[] = [];
  private readonly queue: MockTransportReply[] = [];

  enqueue(...replies: MockTransportReply[]): this {
    this.queue.push(...replies);
    return this;
  }

  reset(): void {
    this.requests.length = 0;
    this.queue.length = 0;
  }

  readonly fetchImpl: typeof fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? 'GET';

    const headers: Record<string, string> = {};
    if (init?.headers) {
      if (init.headers instanceof Headers) {
        init.headers.forEach((v, k) => {
          headers[k.toLowerCase()] = v;
        });
      } else if (Array.isArray(init.headers)) {
        for (const [k, v] of init.headers) {
          headers[k.toLowerCase()] = v;
        }
      } else {
        for (const [k, v] of Object.entries(init.headers)) {
          if (v !== undefined) headers[k.toLowerCase()] = String(v);
        }
      }
    }

    const bodyText = typeof init?.body === 'string' ? init.body : null;
    let bodyJson: unknown = null;
    if (bodyText) {
      try {
        bodyJson = JSON.parse(bodyText);
      } catch {
        bodyJson = null;
      }
    }

    this.requests.push({ url, method, headers, bodyText, bodyJson });

    const reply = this.queue.shift();
    if (!reply) {
      throw new Error(`MockGeminiTransport queue exhausted on ${method} ${url}`);
    }

    if ('networkError' in reply) {
      throw new TypeError(reply.networkError);
    }

    if (reply.delayMs && reply.delayMs > 0) {
      await new Promise<void>((resolve, reject) => {
        const sig = init?.signal;
        if (sig?.aborted) {
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        const onAbort = () => {
          clearTimeout(t);
          reject(new DOMException('Aborted', 'AbortError'));
        };
        const t = setTimeout(() => {
          sig?.removeEventListener('abort', onAbort);
          resolve();
        }, reply.delayMs);
        sig?.addEventListener('abort', onAbort, { once: true });
      });
    }

    const responseText =
      reply.text !== undefined
        ? reply.text
        : reply.json !== undefined
          ? JSON.stringify(reply.json)
          : '';

    return new Response(responseText, {
      status: reply.status,
      headers: {
        'content-type': 'application/json',
        ...(reply.headers ?? {}),
      },
    });
  };
}