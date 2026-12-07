declare global {
  namespace Cloudflare {
    interface Env {
      BETTER_AUTH_SECRET: string;
      REQUEST_STATE_SECRET?: string;
      EMBEDDER_MODE?: string;
      POLICY_SIMILARITY_THRESHOLD?: string;
    }
  }
  interface Env {
    BETTER_AUTH_SECRET: string;
    REQUEST_STATE_SECRET?: string;
    EMBEDDER_MODE?: string;
    POLICY_SIMILARITY_THRESHOLD?: string;
  }
}

export {};
