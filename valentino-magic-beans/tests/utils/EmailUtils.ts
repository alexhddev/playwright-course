type Inbox = {
    id: string;
    emailAddress: string;
}

type EmailMessage = {
    id: string;
    subject: string;
    body: string;
    text: string;
}

const BASE_URL = 'https://api.mail.tm';
const POLL_INTERVAL_MS = 5000;
const DEFAULT_TIMEOUT_MS = 30000;

// mail.tm allows about 10 requests per minute per IP. Extra requests get a
// 429 response with an EMPTY body, so we wait and retry instead of parsing it.
const RATE_LIMIT_RETRY_MS = 5000;
const MAX_RATE_LIMIT_RETRIES = 6;

export class EmailUtils {

    // Maps an inbox's account id to the auth token needed to read its mail.
    private tokens: Map<string, string> = new Map();

    public async createInbox(): Promise<Inbox> {
        const domain = await this.getAvailableDomain();
        const address = this.generateAddress(domain);
        const password = this.generatePassword();

        const account = await this.createAccount(address, password);
        const token = await this.requestAuthToken(address, password);
        this.tokens.set(account.id, token);

        return { id: account.id, emailAddress: address };
    }

    public async waitForLatestEmail(inboxId: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<EmailMessage> {
        const token = this.getTokenOrThrow(inboxId);
        const deadline = Date.now() + timeoutMs;

        while (Date.now() < deadline) {
            const latestMessageId = await this.getLatestMessageId(token);
            if (latestMessageId) {
                return this.fetchMessage(latestMessageId, token);
            }
            await this.sleep(POLL_INTERVAL_MS);
        }

        throw new Error(`No email received in inbox ${inboxId} within ${timeoutMs}ms`);
    }

    private async getAvailableDomain(): Promise<string> {
        const data = await this.request<any>('/domains');
        return data['hydra:member'][0].domain;
    }

    private generateAddress(domain: string): string {
        return `test${Date.now()}${Math.floor(Math.random() * 1000)}@${domain}`;
    }

    private generatePassword(): string {
        return `Pw${Math.random().toString(36).slice(2)}!`;
    }

    private async createAccount(address: string, password: string): Promise<{ id: string }> {
        return this.request<{ id: string }>('/accounts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ address, password }),
        });
    }

    private async requestAuthToken(address: string, password: string): Promise<string> {
        const data = await this.request<{ token: string }>('/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ address, password }),
        });
        return data.token;
    }

    private getTokenOrThrow(inboxId: string): string {
        const token = this.tokens.get(inboxId);
        if (!token) throw new Error(`No token found for inbox ${inboxId}. Did you call createInbox()?`);
        return token;
    }

    private async getLatestMessageId(token: string): Promise<string | undefined> {
        const data = await this.request<any>('/messages', {
            headers: { Authorization: `Bearer ${token}` },
        });
        const messages = data['hydra:member'];
        return messages?.[0]?.id;
    }

    private async fetchMessage(messageId: string, token: string): Promise<EmailMessage> {
        const full = await this.request<any>(`/messages/${messageId}`, {
            headers: { Authorization: `Bearer ${token}` },
        });
        return {
            id: full.id,
            subject: full.subject,
            body: full.html?.[0] ?? full.text,
            text: full.text,
        };
    }

    // Calls the mail.tm API and returns the parsed JSON response.
    // Retries when rate limited (429) and fails with a readable error otherwise.
    private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
        let res = await fetch(`${BASE_URL}${path}`, init);
        for (let retry = 1; res.status === 429 && retry <= MAX_RATE_LIMIT_RETRIES; retry++) {
            await this.sleep(RATE_LIMIT_RETRY_MS);
            res = await fetch(`${BASE_URL}${path}`, init);
        }
        if (!res.ok) {
            throw new Error(`mail.tm ${init.method ?? 'GET'} ${path} failed: ${res.status} ${await res.text()}`);
        }
        return res.json();
    }

    private sleep(ms: number): Promise<void> {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
}
