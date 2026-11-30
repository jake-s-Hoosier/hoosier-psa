export interface OutgoingMail {
  /** The mailbox the message is sent from (a user principal name or address). */
  from: string;
  to: string[];
  subject: string;
  text: string;
  attachments: Array<{ name: string; contentType: string; bytes: Buffer }>;
}

/** Sends mail. Injected so tests and non-production environments never touch the network. */
export interface MailSender {
  send(mail: OutgoingMail): Promise<void>;
}

export interface GraphSendOptions {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  fetchImpl?: typeof fetch;
}

const GRAPH = "https://graph.microsoft.com/v1.0";

/**
 * Sends through Microsoft Graph with application permissions (client credentials). Needs Mail.Send on the app
 * registration, and the tenant should restrict the app to the one billing mailbox with an application access
 * policy. It saves a copy in the mailbox's Sent Items.
 */
export class GraphMailSender implements MailSender {
  private token: { value: string; expiresAt: number } | null = null;
  private readonly http: typeof fetch;

  constructor(private readonly opts: GraphSendOptions) {
    this.http = opts.fetchImpl ?? fetch;
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 60_000) return this.token.value;
    const res = await this.http(
      `https://login.microsoftonline.com/${encodeURIComponent(this.opts.tenantId)}/oauth2/v2.0/token`,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: this.opts.clientId,
          client_secret: this.opts.clientSecret,
          scope: "https://graph.microsoft.com/.default",
          grant_type: "client_credentials",
        }),
      },
    );
    if (!res.ok) throw new Error(`Microsoft sign-in failed (${res.status})`);
    const json = (await res.json()) as { access_token: string; expires_in: number };
    this.token = { value: json.access_token, expiresAt: Date.now() + json.expires_in * 1000 };
    return json.access_token;
  }

  async send(mail: OutgoingMail): Promise<void> {
    const res = await this.http(`${GRAPH}/users/${encodeURIComponent(mail.from)}/sendMail`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${await this.accessToken()}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        message: {
          subject: mail.subject,
          body: { contentType: "Text", content: mail.text },
          toRecipients: mail.to.map((address) => ({ emailAddress: { address } })),
          attachments: mail.attachments.map((a) => ({
            "@odata.type": "#microsoft.graph.fileAttachment",
            name: a.name,
            contentType: a.contentType,
            contentBytes: a.bytes.toString("base64"),
          })),
        },
        saveToSentItems: true,
      }),
    });
    if (res.status !== 202 && !res.ok) {
      const detail = (await res.text()).slice(0, 300);
      throw new Error(`Microsoft refused the message (${res.status}): ${detail}`);
    }
  }
}
