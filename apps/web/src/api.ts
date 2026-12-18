import type {
  Activity,
  ActivityCreate,
  AdditionCreate,
  Agreement,
  AgreementAddition,
  AgreementCreate,
  AgreementDetail,
  AgreementServiceReport,
  AgreementUpdate,
  BillingMilestone,
  BillingRun,
  BillingRunPreview,
  Company,
  CompanyNote,
  CompanyNoteCreate,
  CompanyOverview,
  CompanyPlatform,
  CompanyPlatformInput,
  CompanyUpdate,
  Contact,
  ContactInput,
  CreditMemo,
  CreditMemoCreate,
  DispatchBoard,
  ExternalEntityType,
  ExternalRef,
  ExternalRefCreate,
  Invoice,
  InvoiceEmail,
  InvoiceEmailInput,
  InvoiceEmailList,
  InvoiceLineUpdate,
  InvoiceUpdate,
  MilestoneInput,
  Opportunity,
  OpportunityCreate,
  OpportunityUpdate,
  OrderConvert,
  OrderLineInput,
  PayPeriod,
  Payment,
  PaymentCreate,
  PayrollRow,
  Phase,
  PhaseCreate,
  PhaseUpdate,
  Product,
  ProductChoice,
  ProductCreate,
  ProductOptions,
  ProductUpdate,
  Project,
  ProjectBilling,
  ProjectBillingMode,
  ProjectCreate,
  ProjectMarginReport,
  ProjectUpdate,
  PurchaseOrder,
  PurchaseOrderCreate,
  PurchaseOrderLine,
  PurchaseOrderLineInput,
  PurchaseOrderUpdate,
  Receipt,
  ReceiptCreate,
  RmrGrouping,
  RmrReport,
  SalesOrder,
  SalesOrderCreate,
  SalesOrderLine,
  SalesOrderUpdate,
  SalesStage,
  ScheduleEntry,
  ScheduleEntryCreate,
  ScheduleEntryUpdate,
  Site,
  SiteInput,
  Ticket,
  TicketCharge,
  TicketNote,
  TimeEntry,
  TimeEntryCreate,
  TimeEntryUpdate,
} from "@hoosier/shared";

export interface ListResponse<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

// Only used when the API runs with AUTH_MODE=dev (local development).
const DEV_MEMBER_ID = import.meta.env.VITE_DEV_MEMBER_ID ?? "1";
/** Who the app acts as when the API runs with dev sign-in (no real login): the member id baked into the build. */
export const devMemberId: number | null = Number(DEV_MEMBER_ID) > 0 ? Number(DEV_MEMBER_ID) : null;

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  // x-dev-member-id only matters when the API runs with AUTH_MODE=dev; x-requested-with is the CSRF
  // header the API demands on every state-changing request when real sign-in is on.
  const headers: Record<string, string> = {
    "x-dev-member-id": DEV_MEMBER_ID,
    "x-requested-with": "hoosier-psa",
  };
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  if (res.status === 401 && !path.startsWith("/api/v1/auth/")) {
    window.dispatchEvent(new Event("psa:unauthorized"));
  }
  if (!res.ok) {
    let title = res.statusText;
    try {
      const p = (await res.json()) as { title?: string; detail?: string };
      title = p.detail ?? p.title ?? title;
    } catch {
      /* body was not JSON */
    }
    throw new ApiError(res.status, title);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

const get = <T>(path: string, signal?: AbortSignal) => request<T>("GET", path, undefined, signal);

/** Sort order a list asks the server for (the column key and direction the user clicked). */
export interface SortParam {
  sort?: string;
  dir?: "asc" | "desc";
}
const withSort = (params: URLSearchParams, s?: SortParam) => {
  if (s?.sort) {
    params.set("sort", s.sort);
    params.set("dir", s.dir ?? "asc");
  }
};

export function listCompanies(
  q: string,
  signal?: AbortSignal,
  sort?: SortParam,
  active?: "active" | "inactive" | "all",
): Promise<ListResponse<Company>> {
  const params = new URLSearchParams({ limit: "100" });
  withSort(params, sort);
  if (active && active !== "all") params.set("active", active);
  if (q.trim()) params.set("q", q.trim());
  return get(`/api/v1/companies?${params}`, signal);
}

export interface SavedTableView {
  key: string;
  columns: string[] | null;
  sort: string | null;
  dir: "asc" | "desc" | null;
}
export const listMyViews = (signal?: AbortSignal) =>
  get<{ items: SavedTableView[] }>("/api/v1/me/views", signal);
export const saveMyView = (key: string, body: Omit<SavedTableView, "key">) =>
  request<void>("PUT", `/api/v1/me/views/${encodeURIComponent(key)}`, body);

export interface SystemStatus {
  environment: "development" | "test" | "uat" | "shadow" | "production";
  writeMode: "read_only" | "read_write";
}

export function getSystemStatus(signal?: AbortSignal): Promise<SystemStatus> {
  return get("/api/v1/system/status", signal);
}

export interface Lookups {
  boards: Array<{
    id: number;
    name: string;
    statuses: Array<{ id: number; name: string; isClosed: boolean; isDefault: boolean }>;
  }>;
  priorities: Array<{ id: number; name: string; color: string | null }>;
  workRoles: Array<{ id: number; name: string }>;
  workTypes: Array<{ id: number; name: string; billTime: string }>;
  members: Array<{ id: number; identifier: string; name: string; isFieldTech: boolean }>;
  companyStatuses: Array<{ id: number; name: string }>;
  territories: Array<{ id: number; name: string }>;
  agreementTypes: Array<{
    id: number;
    name: string;
    billCycle: string;
    coverage: string;
    autoRenew: boolean;
  }>;
}

export const getLookups = () => get<Lookups>("/api/v1/lookups");

export function listTickets(
  p: {
    q: string;
    state: "open" | "closed" | "all";
    boardId?: number;
    companyId?: number;
    siteId?: number;
    contactId?: number;
    /** Leave project tickets out; they are listed under their project. */
    excludeProjectTickets?: boolean;
    ownerMemberId?: number;
    limit?: number;
    sort?: SortParam;
  },
  signal?: AbortSignal,
): Promise<ListResponse<Ticket>> {
  const params = new URLSearchParams({ limit: String(p.limit ?? 100), state: p.state });
  if (p.ownerMemberId) params.set("ownerMemberId", String(p.ownerMemberId));
  if (p.q.trim()) params.set("q", p.q.trim());
  if (p.boardId) params.set("boardId", String(p.boardId));
  if (p.excludeProjectTickets) params.set("projectTickets", "exclude");
  if (p.companyId) params.set("companyId", String(p.companyId));
  if (p.siteId) params.set("siteId", String(p.siteId));
  if (p.contactId) params.set("contactId", String(p.contactId));
  withSort(params, p.sort);
  return get(`/api/v1/tickets?${params}`, signal);
}

export const getTicket = (id: number, signal?: AbortSignal) =>
  get<Ticket>(`/api/v1/tickets/${id}`, signal);

export const createTicket = (body: {
  summary: string;
  companyId: number;
  siteId?: number;
  contactId?: number;
  boardId: number;
  description?: string;
  projectId?: number;
  phaseId?: number;
}) => request<Ticket>("POST", "/api/v1/tickets", body);

export const updateTicket = (
  id: number,
  body: {
    statusId?: number;
    priorityId?: number;
    companyId?: number;
    siteId?: number | null;
    agreementId?: number | null;
    contactId?: number | null;
    billingMethod?: Ticket["billingMethod"];
    billingAmount?: number | null;
  },
) => request<Ticket>("PATCH", `/api/v1/tickets/${id}`, body);

export const listNotes = (id: number, signal?: AbortSignal) =>
  get<{ items: TicketNote[] }>(`/api/v1/tickets/${id}/notes`, signal);

export const addNote = (id: number, body: { kind: string; body: string }) =>
  request<TicketNote>("POST", `/api/v1/tickets/${id}/notes`, body);

export const getTimer = (signal?: AbortSignal) =>
  get<{ timer: TimeEntry | null }>("/api/v1/time-entries/timer", signal);

export const startTimer = (body: {
  ticketId: number;
  workRoleId: number;
  workTypeId: number;
  notes?: string;
}) => request<TimeEntry>("POST", "/api/v1/time-entries/timer/start", body);

export const stopTimer = (notes?: string) =>
  request<TimeEntry>("POST", "/api/v1/time-entries/timer/stop", { notes });

export const logTime = (body: {
  ticketId: number;
  workRoleId: number;
  workTypeId: number;
  workDate: string;
  hours: number;
  notes?: string;
}) => request<TimeEntry>("POST", "/api/v1/time-entries", body);

export type AuthStage = "password_change" | "mfa_enroll" | "mfa_required" | "ok";
export interface AuthView {
  stage: AuthStage;
  member: { id: number; identifier: string; email: string; firstName: string; lastName: string };
  /** What this member may do; empty until they are fully signed in. */
  permissions: string[];
}

export const authMe = () => get<AuthView>("/api/v1/auth/me");
export const authLogin = (identifier: string, password: string) =>
  request<AuthView>("POST", "/api/v1/auth/login", { identifier, password });
export const authLogout = () => request<undefined>("POST", "/api/v1/auth/logout").catch(() => {});
export const authVerifyMfa = (code: string) =>
  request<AuthView>("POST", "/api/v1/auth/mfa/verify", { code });
export const authChangePassword = (currentPassword: string, newPassword: string) =>
  request<AuthView>("POST", "/api/v1/auth/password", { currentPassword, newPassword });
export const authMfaSetup = () =>
  request<{ secret: string; otpauthUri: string }>("POST", "/api/v1/auth/mfa/setup");
export const authMfaEnable = (code: string) =>
  request<AuthView & { recoveryCodes: string[] }>("POST", "/api/v1/auth/mfa/enable", { code });

// ---- Administration (iam.manage) ----
export interface AdminRole {
  id: number;
  name: string;
  description: string | null;
  isSystem: boolean;
  customized: boolean;
  permissions: string[];
  memberCount: number;
}
export interface AdminMember {
  id: number;
  identifier: string;
  firstName: string;
  lastName: string;
  email: string;
  isActive: boolean;
  hasLogin: boolean;
  mfaEnabled: boolean;
  roleIds: number[];
}
export interface PermissionInfo {
  key: string;
  description: string;
}
export const adminPermissions = () => get<{ items: PermissionInfo[] }>("/api/v1/admin/permissions");
export const adminRoles = () => get<{ items: AdminRole[] }>("/api/v1/admin/roles");
export const adminMembers = () => get<{ items: AdminMember[] }>("/api/v1/admin/members");
export const adminCreateRole = (body: {
  name: string;
  description?: string;
  permissions: string[];
}) => request<AdminRole>("POST", "/api/v1/admin/roles", body);
export const adminUpdateRole = (
  id: number,
  body: { name?: string; description?: string | null; permissions?: string[] },
) => request<AdminRole>("PATCH", `/api/v1/admin/roles/${id}`, body);
export const adminResetRole = (id: number) =>
  request<AdminRole>("POST", `/api/v1/admin/roles/${id}/reset`);
export const adminDeleteRole = (id: number) =>
  request<undefined>("DELETE", `/api/v1/admin/roles/${id}`);
export const adminSetMemberRoles = (id: number, roleIds: number[]) =>
  request<{ memberId: number; roleIds: number[] }>("PUT", `/api/v1/admin/members/${id}/roles`, {
    roleIds,
  });
export const adminSetMemberActive = (id: number, isActive: boolean) =>
  request<{ id: number; isActive: boolean }>("PATCH", `/api/v1/admin/members/${id}`, { isActive });

// ---- Ticket resources and attachments ----
export interface TicketResource {
  memberId: number;
  identifier: string;
  name: string;
  addedAt: string;
}
export interface TicketAttachment {
  id: number;
  ticketId: number;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  uploadedByMemberId: number | null;
  createdAt: string;
}
export const listResources = (ticketId: number) =>
  get<{ items: TicketResource[] }>(`/api/v1/tickets/${ticketId}/resources`);
export const addResource = (ticketId: number, memberId: number) =>
  request<{ items: TicketResource[] }>("POST", `/api/v1/tickets/${ticketId}/resources`, {
    memberId,
  });
export const removeResource = (ticketId: number, memberId: number) =>
  request<{ items: TicketResource[] }>(
    "DELETE",
    `/api/v1/tickets/${ticketId}/resources/${memberId}`,
  );
export const listAttachments = (ticketId: number) =>
  get<{ items: TicketAttachment[] }>(`/api/v1/tickets/${ticketId}/attachments`);
export const listCharges = (ticketId: number) =>
  get<{ items: TicketCharge[] }>(`/api/v1/tickets/${ticketId}/charges`);
export const addCharge = (
  ticketId: number,
  body: {
    kind: "product" | "expense";
    productId?: number;
    description?: string;
    quantity: number;
    unitPrice?: number;
    unitCost?: number;
    taxable?: boolean;
    billable?: TicketCharge["billable"];
    incurredOn?: string;
  },
) => request<TicketCharge>("POST", `/api/v1/tickets/${ticketId}/charges`, body);
export const deleteCharge = (ticketId: number, id: number) =>
  request<undefined>("DELETE", `/api/v1/tickets/${ticketId}/charges/${id}`);
export const listProducts = (params: URLSearchParams, signal?: AbortSignal) =>
  get<ListResponse<Product>>(`/api/v1/products?${params}`, signal);
export const getProductOptions = () => get<ProductOptions>("/api/v1/products/options");
export const getProduct = (id: number, signal?: AbortSignal) =>
  get<Product>(`/api/v1/products/${id}`, signal);
export const createProduct = (body: ProductCreate) =>
  request<Product>("POST", "/api/v1/products", body);
export const updateProduct = (id: number, body: ProductUpdate) =>
  request<Product>("PATCH", `/api/v1/products/${id}`, body);
export const searchProducts = (q: string) =>
  get<{ items: ProductChoice[] }>(`/api/v1/lookups/products?q=${encodeURIComponent(q)}`);

export const deleteAttachment = (ticketId: number, id: number) =>
  request<undefined>("DELETE", `/api/v1/tickets/${ticketId}/attachments/${id}`);

/** The file itself is the request body; the API reads its name from the query string. */
export async function uploadAttachment(ticketId: number, file: File): Promise<TicketAttachment> {
  const res = await fetch(
    `/api/v1/tickets/${ticketId}/attachments?filename=${encodeURIComponent(file.name)}`,
    {
      method: "POST",
      headers: {
        "x-dev-member-id": DEV_MEMBER_ID,
        "x-requested-with": "hoosier-psa",
        "content-type": file.type || "application/octet-stream",
      },
      body: file,
    },
  );
  if (res.status === 401) window.dispatchEvent(new Event("psa:unauthorized"));
  if (!res.ok) {
    let message = res.status === 413 ? "That file is too large (25 MB limit)" : res.statusText;
    try {
      const p = (await res.json()) as { title?: string; detail?: string };
      if (res.status !== 413) message = p.detail ?? p.title ?? message;
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, message);
  }
  return (await res.json()) as TicketAttachment;
}

/** Fetches with the same headers as every other call, then hands the bytes to the browser as a download. */
export async function downloadAttachment(att: TicketAttachment): Promise<void> {
  const res = await fetch(`/api/v1/tickets/${att.ticketId}/attachments/${att.id}/download`, {
    headers: { "x-dev-member-id": DEV_MEMBER_ID },
  });
  if (!res.ok) throw new ApiError(res.status, res.statusText);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = att.fileName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ---- Inbound email (service.mailbox.manage) ----
export interface MailboxView {
  id: number;
  address: string;
  boardId: number;
  board: string;
  priorityId: number | null;
  fallbackCompanyId: number;
  fallbackCompany: string;
  reopenOnReply: boolean;
  isActive: boolean;
  pollFrom: string;
  lastReceivedAt: string | null;
  lastPolledAt: string | null;
  lastError: string | null;
}
export interface InboundMessage {
  id: number;
  mailbox: string;
  fromAddress: string;
  fromName: string | null;
  subject: string;
  receivedAt: string;
  outcome: "created" | "created_unmatched" | "appended" | "ignored" | "error";
  reason: string | null;
  ticketId: number | null;
  attachmentsStored: number;
  attachmentsSkipped: number;
}
export const listMailboxes = () => get<{ items: MailboxView[] }>("/api/v1/mailboxes");
export const createMailbox = (body: {
  address: string;
  boardId: number;
  fallbackCompanyId: number;
}) => request<MailboxView>("POST", "/api/v1/mailboxes", body);
export const updateMailbox = (
  id: number,
  body: {
    isActive?: boolean;
    reopenOnReply?: boolean;
    boardId?: number;
    fallbackCompanyId?: number;
  },
) => request<MailboxView>("PATCH", `/api/v1/mailboxes/${id}`, body);
export const listInboundMessages = (outcome?: string) =>
  get<{ items: InboundMessage[] }>(
    `/api/v1/mailboxes/messages${outcome ? `?outcome=${outcome}` : ""}`,
  );

// ---- CRM records ------------------------------------------------------------------------------

export const getCompanyOverview = (id: number, signal?: AbortSignal) =>
  get<CompanyOverview>(`/api/v1/companies/${id}/overview`, signal);
export const createCompany = (body: {
  identifier: string;
  name: string;
  statusId: number;
  phone?: string;
  website?: string;
}) => request<Company>("POST", "/api/v1/companies", body);
export const updateCompany = (id: number, body: CompanyUpdate) =>
  request<Company>("PATCH", `/api/v1/companies/${id}`, body);

export const listCompanyPlatforms = (companyId: number, signal?: AbortSignal) =>
  get<{ items: CompanyPlatform[] }>(`/api/v1/companies/${companyId}/platforms`, signal);
export const createCompanyPlatform = (companyId: number, body: CompanyPlatformInput) =>
  request<CompanyPlatform>("POST", `/api/v1/companies/${companyId}/platforms`, body);
export const updateCompanyPlatform = (
  companyId: number,
  platformId: number,
  body: Partial<CompanyPlatformInput>,
) =>
  request<CompanyPlatform>("PATCH", `/api/v1/companies/${companyId}/platforms/${platformId}`, body);
export const deleteCompanyPlatform = (companyId: number, platformId: number) =>
  request<undefined>("DELETE", `/api/v1/companies/${companyId}/platforms/${platformId}`);

export const createSite = (companyId: number, body: SiteInput) =>
  request<Site>("POST", `/api/v1/companies/${companyId}/sites`, body);
export const updateSite = (companyId: number, siteId: number, body: Partial<SiteInput>) =>
  request<Site>("PATCH", `/api/v1/companies/${companyId}/sites/${siteId}`, body);
export const deleteSite = (companyId: number, siteId: number) =>
  request<undefined>("DELETE", `/api/v1/companies/${companyId}/sites/${siteId}`);

export const createContact = (companyId: number, body: ContactInput) =>
  request<Contact>("POST", `/api/v1/companies/${companyId}/contacts`, body);
export const updateContact = (companyId: number, contactId: number, body: Partial<ContactInput>) =>
  request<Contact>("PATCH", `/api/v1/companies/${companyId}/contacts/${contactId}`, body);
export const deleteContact = (companyId: number, contactId: number) =>
  request<undefined>("DELETE", `/api/v1/companies/${companyId}/contacts/${contactId}`);

export const listCompanyNotes = (companyId: number, signal?: AbortSignal) =>
  get<{ items: CompanyNote[] }>(`/api/v1/companies/${companyId}/notes`, signal);
export const addCompanyNote = (companyId: number, body: CompanyNoteCreate) =>
  request<CompanyNote>("POST", `/api/v1/companies/${companyId}/notes`, body);

export const listCompanyTime = (companyId: number, signal?: AbortSignal) =>
  get<ListResponse<TimeEntry>>(`/api/v1/time-entries?companyId=${companyId}&limit=25`, signal);

// ---- Time: timesheet, approvals, pay periods ----
export const listTimeEntries = (
  from: string,
  to: string,
  memberId?: number,
  signal?: AbortSignal,
) =>
  get<ListResponse<TimeEntry>>(
    `/api/v1/time-entries?from=${from}&to=${to}&limit=200${memberId ? `&memberId=${memberId}` : ""}`,
    signal,
  );
export const createTimeEntry = (body: TimeEntryCreate) =>
  request<TimeEntry>("POST", "/api/v1/time-entries", body);
export const updateTimeEntry = (id: number, body: TimeEntryUpdate) =>
  request<TimeEntry>("PATCH", `/api/v1/time-entries/${id}`, body);
export const deleteTimeEntry = (id: number) =>
  request<undefined>("DELETE", `/api/v1/time-entries/${id}`);

export const submitTimesheet = (from: string, to: string) =>
  request<{ submitted: number }>("POST", "/api/v1/timesheets/submit", { from, to });
export const recallTimesheet = (from: string, to: string) =>
  request<{ recalled: number }>("POST", "/api/v1/timesheets/recall", { from, to });
export const approveTimesheet = (memberId: number, from: string, to: string) =>
  request<{ approved: number }>("POST", "/api/v1/timesheets/approve", { memberId, from, to });

export interface TimesheetSummaryRow {
  memberId: number;
  identifier: string;
  status: string;
  entries: number;
  hours: number;
}
export const timesheetSummary = (from: string, to: string, signal?: AbortSignal) =>
  get<{ items: TimesheetSummaryRow[] }>(`/api/v1/timesheets/summary?from=${from}&to=${to}`, signal);

export interface PayrollPreview {
  period: PayPeriod;
  unsubmittedEntries: number;
  items: PayrollRow[];
  warnings: string[];
}
export const listPayPeriods = (signal?: AbortSignal) =>
  get<{ items: PayPeriod[] }>("/api/v1/pay-periods", signal);
export const generatePayPeriods = (year: number, month: number) =>
  request<{ items: PayPeriod[] }>("POST", "/api/v1/pay-periods/generate", { year, month });
export const getPayrollPreview = (id: number, signal?: AbortSignal) =>
  get<PayrollPreview>(`/api/v1/pay-periods/${id}/payroll`, signal);
export const lockPayPeriod = (id: number) =>
  request<PayPeriod>("POST", `/api/v1/pay-periods/${id}/lock`);

/** The first export marks the period exported; the file itself is handed to the browser as a download. */
export async function exportPayPeriodCsv(id: number): Promise<void> {
  const res = await fetch(`/api/v1/pay-periods/${id}/export?format=csv`, {
    method: "POST",
    headers: { "x-dev-member-id": DEV_MEMBER_ID, "x-requested-with": "hoosier-psa" },
  });
  if (!res.ok) {
    let message = res.statusText;
    try {
      const p = (await res.json()) as { title?: string; detail?: string };
      message = p.detail ?? p.title ?? message;
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, message);
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1];
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = name ?? `payroll-${id}.csv`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ---- Agreements ----
export const listAgreements = (
  p: { q?: string; status?: string; companyId?: number; typeId?: number; sort?: SortParam },
  signal?: AbortSignal,
) => {
  const params = new URLSearchParams({ limit: "200", status: p.status ?? "active" });
  if (p.q?.trim()) params.set("q", p.q.trim());
  if (p.companyId) params.set("companyId", String(p.companyId));
  if (p.typeId) params.set("typeId", String(p.typeId));
  withSort(params, p.sort);
  return get<ListResponse<Agreement>>(`/api/v1/agreements?${params}`, signal);
};
export const getAgreement = (id: number, signal?: AbortSignal) =>
  get<AgreementDetail>(`/api/v1/agreements/${id}`, signal);
export const createAgreement = (body: AgreementCreate) =>
  request<Agreement>("POST", "/api/v1/agreements", body);
export const updateAgreement = (id: number, body: AgreementUpdate) =>
  request<Agreement>("PATCH", `/api/v1/agreements/${id}`, body);
export const cancelAgreement = (id: number, date: string, reason: string) =>
  request<Agreement>("POST", `/api/v1/agreements/${id}/cancel`, { date, reason });
export const addAddition = (id: number, body: AdditionCreate) =>
  request<AgreementAddition>("POST", `/api/v1/agreements/${id}/additions`, body);
export const changeAddition = (
  id: number,
  additionId: number,
  body: { effectiveFrom: string; quantity?: number; unitPrice?: number; unitCost?: number },
) =>
  request<AgreementAddition>(
    "POST",
    `/api/v1/agreements/${id}/additions/${additionId}/change`,
    body,
  );
export const endAddition = (id: number, additionId: number, date: string) =>
  request<AgreementAddition>("POST", `/api/v1/agreements/${id}/additions/${additionId}/end`, {
    date,
  });
export const createAgreementType = (body: {
  name: string;
  billCycle: string;
  coverage: string;
  autoRenew: boolean;
}) => request<{ id: number }>("POST", "/api/v1/agreements/types", body);

// ---- Billing ----
export const listBillingRuns = (signal?: AbortSignal) =>
  get<{ items: BillingRun[] }>("/api/v1/billing/runs", signal);
export const getBillingRun = (id: number, signal?: AbortSignal) =>
  get<BillingRun>(`/api/v1/billing/runs/${id}`, signal);
/** An agreement run bills a month; a ticket run bills approved time through a date. */
export type RunTarget =
  | { kind: "agreement"; month: string }
  | { kind: "ticket"; throughDate: string }
  | {
      kind: "project";
      projectId: number;
      phaseId?: number;
      mode: ProjectBillingMode;
      throughDate?: string;
      amount?: number;
      percent?: number;
      description?: string;
      milestoneId?: number;
    };
export const previewBillingRun = (target: RunTarget, invoiceDate: string) =>
  request<BillingRunPreview>("POST", "/api/v1/billing/runs", {
    ...target,
    invoiceDate,
    preview: true,
  });
export const createBillingRun = (target: RunTarget, invoiceDate: string, notes?: string) =>
  request<BillingRun>("POST", "/api/v1/billing/runs", { ...target, invoiceDate, notes });
export const discardBillingRun = (id: number) =>
  request<BillingRun>("POST", `/api/v1/billing/runs/${id}/discard`);
export const postBillingRun = (id: number) =>
  request<BillingRun>("POST", `/api/v1/billing/runs/${id}/post`);
export const listInvoices = (
  p: { q?: string; status?: string; companyId?: number; sort?: SortParam },
  signal?: AbortSignal,
) => {
  const params = new URLSearchParams({ limit: "200", status: p.status ?? "all" });
  withSort(params, p.sort);
  if (p.q?.trim()) params.set("q", p.q.trim());
  if (p.companyId) params.set("companyId", String(p.companyId));
  return get<ListResponse<Invoice>>(`/api/v1/billing/invoices?${params}`, signal);
};
export const getInvoice = (id: number, signal?: AbortSignal) =>
  get<Invoice>(`/api/v1/billing/invoices/${id}`, signal);
export const updateInvoice = (id: number, body: InvoiceUpdate) =>
  request<Invoice>("PATCH", `/api/v1/billing/invoices/${id}`, body);
export const deleteInvoice = (id: number) =>
  request<void>("DELETE", `/api/v1/billing/invoices/${id}`);
export const updateInvoiceLine = (id: number, lineId: number, body: InvoiceLineUpdate) =>
  request<Invoice>("PATCH", `/api/v1/billing/invoices/${id}/lines/${lineId}`, body);
export const deleteInvoiceLine = (id: number, lineId: number) =>
  request<Invoice>("DELETE", `/api/v1/billing/invoices/${id}/lines/${lineId}`);
export const voidInvoice = (id: number, reason: string) =>
  request<Invoice>("POST", `/api/v1/billing/invoices/${id}/void`, { reason });

export const listPayments = (
  p: { state?: string; companyId?: number; invoiceId?: number },
  signal?: AbortSignal,
) => {
  const params = new URLSearchParams({ limit: "200", state: p.state ?? "posted" });
  if (p.companyId) params.set("companyId", String(p.companyId));
  if (p.invoiceId) params.set("invoiceId", String(p.invoiceId));
  return get<ListResponse<Payment>>(`/api/v1/payments?${params}`, signal);
};
export const createPayment = (body: PaymentCreate) =>
  request<Payment>("POST", "/api/v1/payments", body);
export const applyPayment = (id: number, invoiceId: number, amount: number) =>
  request<Payment>("POST", `/api/v1/payments/${id}/apply`, { invoiceId, amount });
export const unapplyPayment = (id: number, applicationId: number) =>
  request<Payment>("DELETE", `/api/v1/payments/${id}/applications/${applicationId}`);
export const voidPayment = (id: number, reason: string) =>
  request<Payment>("POST", `/api/v1/payments/${id}/void`, { reason });

// ---- QuickBooks test connection ----
export interface QbCheckGroup {
  what: string;
  found: string[];
  missing: string[];
}
export interface QbStatus {
  enabled: boolean;
  companyFile: string | null;
  userName: string | null;
  appUrl: string | null;
  counts: Record<string, number>;
  lastCheck: { id: string; finishedAt: string; result: { groups: QbCheckGroup[] } } | null;
}
export interface QbExport {
  id: string;
  kind: "preflight" | "customer" | "invoice";
  subjectId: string | null;
  label: string;
  status: "pending" | "in_progress" | "done" | "error";
  step: string;
  adopted: boolean;
  qbListId: string | null;
  qbTxnId: string | null;
  errorCode: number | null;
  errorMessage: string | null;
  attempts: number;
  createdAt: string;
  finishedAt: string | null;
}
export const getQbStatus = (signal?: AbortSignal) =>
  get<QbStatus>("/api/v1/accounting/qb/status", signal);
export const listQbExports = (signal?: AbortSignal) =>
  get<{ items: QbExport[] }>("/api/v1/accounting/exports", signal);
export const queueQbExport = (
  body: { kind: "preflight" } | { kind: "customer" | "invoice"; subjectId: number },
) => request<{ id: number }>("POST", "/api/v1/accounting/exports", body);
export const retryQbExport = (id: string) =>
  request<{ id: number }>("POST", `/api/v1/accounting/exports/${id}/retry`);
/** Saves the Web Connector setup file. */
export async function downloadQwc(): Promise<void> {
  const res = await fetch("/api/v1/accounting/qb/qwc", {
    headers: { "x-dev-member-id": DEV_MEMBER_ID, "x-requested-with": "hoosier-psa" },
  });
  if (!res.ok) {
    let detail = res.statusText;
    try {
      detail = ((await res.json()) as { detail?: string }).detail ?? detail;
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, detail);
  }
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = "Hoosier-PSA-TEST.qwc";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export const listInvoiceEmails = (id: number, signal?: AbortSignal) =>
  request<InvoiceEmailList>("GET", `/api/v1/billing/invoices/${id}/emails`, undefined, signal);
export const emailInvoice = (id: number, body: InvoiceEmailInput) =>
  request<InvoiceEmail>("POST", `/api/v1/billing/invoices/${id}/email`, body);

/** Fetches the invoice PDF with the same headers as every other call, then opens it in a new tab. */
export async function openInvoicePdf(id: number): Promise<void> {
  const res = await fetch(`/api/v1/billing/invoices/${id}/pdf`, {
    headers: { "x-dev-member-id": DEV_MEMBER_ID, "x-requested-with": "hoosier-psa" },
  });
  if (!res.ok) throw new ApiError(res.status, res.statusText);
  const url = URL.createObjectURL(await res.blob());
  window.open(url, "_blank", "noopener");
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Opens the AIA-style G702/G703 printout of a billed application in a new tab. */
export async function openAiaPdf(projectId: number, applicationId: number): Promise<void> {
  const res = await fetch(`/api/v1/projects/${projectId}/aia/applications/${applicationId}/pdf`, {
    headers: { "x-dev-member-id": DEV_MEMBER_ID, "x-requested-with": "hoosier-psa" },
  });
  if (!res.ok) throw new ApiError(res.status, res.statusText);
  const url = URL.createObjectURL(await res.blob());
  window.open(url, "_blank", "noopener");
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
export const listCreditMemos = (
  p: { state?: string; companyId?: number; invoiceId?: number },
  signal?: AbortSignal,
) => {
  const params = new URLSearchParams({ limit: "200", state: p.state ?? "posted" });
  if (p.companyId) params.set("companyId", String(p.companyId));
  if (p.invoiceId) params.set("invoiceId", String(p.invoiceId));
  return get<ListResponse<CreditMemo>>(`/api/v1/credit-memos?${params}`, signal);
};
export const createCreditMemo = (body: CreditMemoCreate) =>
  request<CreditMemo>("POST", "/api/v1/credit-memos", body);
export const applyCreditMemo = (id: number, invoiceId: number, amount: number) =>
  request<CreditMemo>("POST", `/api/v1/credit-memos/${id}/apply`, { invoiceId, amount });
export const unapplyCreditMemo = (id: number, applicationId: number) =>
  request<CreditMemo>("DELETE", `/api/v1/credit-memos/${id}/applications/${applicationId}`);
export const voidCreditMemo = (id: number, reason: string) =>
  request<CreditMemo>("POST", `/api/v1/credit-memos/${id}/void`, { reason });

// ---- Projects ----
export const listProjects = (
  p: { q?: string; state?: "active" | "closed" | "all"; companyId?: number; sort?: SortParam },
  signal?: AbortSignal,
) => {
  const params = new URLSearchParams({ limit: "200", state: p.state ?? "active" });
  withSort(params, p.sort);
  if (p.q) params.set("q", p.q);
  if (p.companyId) params.set("companyId", String(p.companyId));
  return get<ListResponse<Project>>(`/api/v1/projects?${params}`, signal);
};
export const getProject = (id: number, signal?: AbortSignal) =>
  get<Project>(`/api/v1/projects/${id}`, signal);
export const createProject = (body: ProjectCreate) =>
  request<Project>("POST", "/api/v1/projects", body);
export const updateProject = (id: number, body: ProjectUpdate) =>
  request<Project>("PATCH", `/api/v1/projects/${id}`, body);
export const createPhase = (projectId: number, body: PhaseCreate) =>
  request<Phase>("POST", `/api/v1/projects/${projectId}/phases`, body);
export const updatePhase = (projectId: number, phaseId: number, body: PhaseUpdate) =>
  request<Phase>("PATCH", `/api/v1/projects/${projectId}/phases/${phaseId}`, body);
export const deletePhase = (projectId: number, phaseId: number) =>
  request<void>("DELETE", `/api/v1/projects/${projectId}/phases/${phaseId}`);
export const getProjectBilling = (id: number, signal?: AbortSignal) =>
  get<ProjectBilling>(`/api/v1/projects/${id}/billing`, signal);
export interface ProjectTicketRow {
  id: number;
  summary: string;
  status: string;
  isClosed: boolean;
  phaseId: number | null;
  phase: string | null;
  owner: string | null;
  billingMethod: string;
  hours: string;
}
export const listProjectTickets = (id: number, signal?: AbortSignal) =>
  get<{ items: ProjectTicketRow[] }>(`/api/v1/projects/${id}/tickets`, signal);

// ---- Sales ----
export interface SalesPipeline {
  id: number;
  name: string;
  sortOrder: number;
  isDefault: boolean;
  isActive: boolean;
  openCount: number;
  openAmount: string;
}
export const listSalesStages = (pipelineId?: number) =>
  get<{ items: SalesStage[] }>(
    `/api/v1/sales/stages${pipelineId ? `?pipelineId=${pipelineId}` : ""}`,
  );
export const listSalesPipelines = () => get<{ items: SalesPipeline[] }>("/api/v1/sales/pipelines");
export const createSalesPipeline = (body: {
  name: string;
  stages: Array<{ name: string; probability: number }>;
}) => request<{ id: number }>("POST", "/api/v1/sales/pipelines", body);
export const updateSalesPipeline = (
  id: number,
  body: { name?: string; isActive?: boolean; sortOrder?: number },
) => request<{ id: number }>("PATCH", `/api/v1/sales/pipelines/${id}`, body);
export const addPipelineStage = (id: number, body: { name: string; probability: number }) =>
  request<{ id: number }>("POST", `/api/v1/sales/pipelines/${id}/stages`, body);
export const updateSalesStage = (
  id: number,
  body: { name?: string; probability?: number; sortOrder?: number; isActive?: boolean },
) => request<{ id: number }>("PATCH", `/api/v1/sales/stages/${id}`, body);
export const getPipeline = (signal?: AbortSignal, pipelineId?: number) =>
  get<{
    items: Array<{
      stageId: number;
      stage: string;
      count: number;
      amount: string;
      weightedAmount: string;
    }>;
  }>(`/api/v1/sales/pipeline${pipelineId ? `?pipelineId=${pipelineId}` : ""}`, signal);
export const listOpportunities = (
  p: {
    q?: string;
    state?: "open" | "won" | "lost" | "all";
    stageId?: number;
    pipelineId?: number;
    companyId?: number;
    sort?: SortParam;
  },
  signal?: AbortSignal,
) => {
  const params = new URLSearchParams({ limit: "200", state: p.state ?? "open" });
  withSort(params, p.sort);
  if (p.q) params.set("q", p.q);
  if (p.stageId) params.set("stageId", String(p.stageId));
  if (p.pipelineId) params.set("pipelineId", String(p.pipelineId));
  if (p.companyId) params.set("companyId", String(p.companyId));
  return get<ListResponse<Opportunity>>(`/api/v1/sales/opportunities?${params}`, signal);
};
export const getOpportunity = (id: number, signal?: AbortSignal) =>
  get<Opportunity>(`/api/v1/sales/opportunities/${id}`, signal);
export const createOpportunity = (body: OpportunityCreate) =>
  request<Opportunity>("POST", "/api/v1/sales/opportunities", body);
export const updateOpportunity = (id: number, body: OpportunityUpdate) =>
  request<Opportunity>("PATCH", `/api/v1/sales/opportunities/${id}`, body);
export const listActivities = (id: number, signal?: AbortSignal) =>
  get<{ items: Activity[] }>(`/api/v1/sales/opportunities/${id}/activities`, signal);
export const createActivity = (id: number, body: ActivityCreate) =>
  request<Activity>("POST", `/api/v1/sales/opportunities/${id}/activities`, body);
export const updateActivity = (
  id: number,
  activityId: number,
  body: { completed?: boolean; subject?: string },
) => request<Activity>("PATCH", `/api/v1/sales/opportunities/${id}/activities/${activityId}`, body);
export const deleteActivity = (id: number, activityId: number) =>
  request<void>("DELETE", `/api/v1/sales/opportunities/${id}/activities/${activityId}`);
export const listExternalRefs = (
  entityType: ExternalEntityType,
  entityId: number,
  signal?: AbortSignal,
) =>
  get<{ items: ExternalRef[] }>(
    `/api/v1/sales/external-refs?entityType=${entityType}&entityId=${entityId}`,
    signal,
  );
export const createExternalRef = (
  entityType: ExternalEntityType,
  entityId: number,
  body: ExternalRefCreate,
) =>
  request<ExternalRef>(
    "POST",
    `/api/v1/sales/external-refs?entityType=${entityType}&entityId=${entityId}`,
    body,
  );
export const deleteExternalRef = (id: number) =>
  request<void>("DELETE", `/api/v1/sales/external-refs/${id}`);

// ---- Sales orders and billing milestones ----
export const listOrders = (
  p: { opportunityId?: number; status?: string; sort?: SortParam },
  signal?: AbortSignal,
) => {
  const params = new URLSearchParams({ status: p.status ?? "all" });
  withSort(params, p.sort);
  if (p.opportunityId) params.set("opportunityId", String(p.opportunityId));
  return get<{ items: SalesOrder[] }>(`/api/v1/sales/orders?${params}`, signal);
};
export const getOrder = (id: number, signal?: AbortSignal) =>
  get<SalesOrder>(`/api/v1/sales/orders/${id}`, signal);
export const createOrder = (body: SalesOrderCreate) =>
  request<SalesOrder>("POST", "/api/v1/sales/orders", body);
export const updateOrder = (id: number, body: SalesOrderUpdate) =>
  request<SalesOrder>("PATCH", `/api/v1/sales/orders/${id}`, body);
export const convertOrder = (id: number, body: OrderConvert) =>
  request<{ order: SalesOrder; projectId: number }>(
    "POST",
    `/api/v1/sales/orders/${id}/convert`,
    body,
  );
export const listOrderLines = (id: number, signal?: AbortSignal) =>
  get<{ items: SalesOrderLine[] }>(`/api/v1/sales/orders/${id}/lines`, signal);
export const addOrderLine = (id: number, body: OrderLineInput) =>
  request<SalesOrderLine>("POST", `/api/v1/sales/orders/${id}/lines`, body);
export const deleteOrderLine = (id: number, lineId: number) =>
  request<void>("DELETE", `/api/v1/sales/orders/${id}/lines/${lineId}`);
export type MilestoneOwner = { orderId: number } | { projectId: number };
export const listMilestonesFor = (owner: MilestoneOwner, signal?: AbortSignal) =>
  get<{ items: BillingMilestone[] }>(
    "orderId" in owner
      ? `/api/v1/sales/orders/${owner.orderId}/milestones`
      : `/api/v1/projects/${owner.projectId}/milestones`,
    signal,
  );
export const addMilestone = (owner: MilestoneOwner, body: MilestoneInput) =>
  request<BillingMilestone>(
    "POST",
    "orderId" in owner
      ? `/api/v1/sales/orders/${owner.orderId}/milestones`
      : `/api/v1/projects/${owner.projectId}/milestones`,
    body,
  );
export const deleteMilestone = (id: number) =>
  request<void>("DELETE", `/api/v1/sales/milestones/${id}`);

// ---- Dispatch ----
export const getDispatchBoard = (from: string, to: string, signal?: AbortSignal) =>
  get<DispatchBoard>(
    `/api/v1/dispatch/board?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    signal,
  );
export type ScheduleResult = { entry: ScheduleEntry; conflicts: ScheduleEntry[] };
export const createScheduleEntry = (body: ScheduleEntryCreate) =>
  request<ScheduleResult>("POST", "/api/v1/dispatch/entries", body);
export const updateScheduleEntry = (id: number, body: ScheduleEntryUpdate) =>
  request<ScheduleResult>("PATCH", `/api/v1/dispatch/entries/${id}`, body);
export const deleteScheduleEntry = (id: number) =>
  request<void>("DELETE", `/api/v1/dispatch/entries/${id}`);

// ---- Reports ----
export const getRmrReport = (
  p: { asOf?: string; groupBy: RmrGrouping; floorPct: number },
  signal?: AbortSignal,
) => {
  const params = new URLSearchParams({ groupBy: p.groupBy, floorPct: String(p.floorPct) });
  if (p.asOf) params.set("asOf", p.asOf);
  return get<RmrReport>(`/api/v1/reports/rmr?${params}`, signal);
};
export const getAgreementServiceReport = (
  p: { months: number; asOf?: string },
  signal?: AbortSignal,
) => {
  const params = new URLSearchParams({ months: String(p.months) });
  if (p.asOf) params.set("asOf", p.asOf);
  return get<AgreementServiceReport>(`/api/v1/reports/agreement-service?${params}`, signal);
};
export const getProjectMarginReport = (status: "active" | "closed" | "all", signal?: AbortSignal) =>
  get<ProjectMarginReport>(`/api/v1/reports/projects?status=${status}`, signal);

// ---- Purchasing ----
export interface PurchaseOrderDetail {
  order: PurchaseOrder;
  lines: PurchaseOrderLine[];
  receipts: Receipt[];
}
export const listPurchaseOrders = (
  p: { status?: string; projectId?: number; vendorId?: number; sort?: SortParam },
  signal?: AbortSignal,
) => {
  const params = new URLSearchParams({ status: p.status ?? "open" });
  withSort(params, p.sort);
  if (p.projectId) params.set("projectId", String(p.projectId));
  if (p.vendorId) params.set("vendorId", String(p.vendorId));
  return get<{ items: PurchaseOrder[] }>(`/api/v1/procurement/orders?${params}`, signal);
};
export const getPurchaseOrder = (id: number, signal?: AbortSignal) =>
  get<PurchaseOrderDetail>(`/api/v1/procurement/orders/${id}`, signal);
export const createPurchaseOrder = (body: PurchaseOrderCreate) =>
  request<PurchaseOrder>("POST", "/api/v1/procurement/orders", body);
export const updatePurchaseOrder = (id: number, body: PurchaseOrderUpdate) =>
  request<PurchaseOrder>("PATCH", `/api/v1/procurement/orders/${id}`, body);
export const addPurchaseOrderLine = (id: number, body: PurchaseOrderLineInput) =>
  request<PurchaseOrderLine>("POST", `/api/v1/procurement/orders/${id}/lines`, body);
export const deletePurchaseOrderLine = (lineId: number) =>
  request<void>("DELETE", `/api/v1/procurement/lines/${lineId}`);
export const purchaseOrderAction = (id: number, action: "place" | "cancel" | "close") =>
  request<PurchaseOrder>("POST", `/api/v1/procurement/orders/${id}/${action}`);
export const receivePurchaseOrder = (id: number, body: ReceiptCreate) =>
  request<{ order: PurchaseOrder; receipts: Receipt[] }>(
    "POST",
    `/api/v1/procurement/orders/${id}/receipts`,
    body,
  );
export const deleteReceipt = (id: number) =>
  request<void>("DELETE", `/api/v1/procurement/receipts/${id}`);

export interface AuditEntry {
  id: number;
  at: string;
  by: string | null;
  what: string;
  rowId: string;
  action: "INSERT" | "UPDATE" | "DELETE";
  label: string | null;
  changes: Array<{ field: string; from: string | null; to: string | null }>;
}
export type AuditEntity =
  | "product"
  | "company"
  | "ticket"
  | "project"
  | "opportunity"
  | "order"
  | "purchaseOrder"
  | "agreement"
  | "invoice";
export const getAudit = (entity: AuditEntity, id: number, signal?: AbortSignal) =>
  get<{ items: AuditEntry[] }>(`/api/v1/audit/${entity}/${id}`, signal);

// --- Automation (prototype) ---
export interface AutomationStatus {
  captureEvents: boolean;
  paused: boolean;
  pendingEvents: number;
  workflows: number;
  enabledWorkflows: number;
  pendingSteps: number;
}
export interface AutomationCatalog {
  events: { type: string; description: string; fields: string[] }[];
  conditionOps: string[];
  actions: { type: string; external: boolean }[];
}
export interface AutomationCondition {
  field: string;
  op: string;
  value?: unknown;
}
export interface AutomationWorkflow {
  id: number;
  name: string;
  description: string | null;
  triggerEvent: string;
  conditions: AutomationCondition[];
  actions: Record<string, unknown>[];
  isEnabled: boolean;
  mode: "dry_run" | "live";
  maxRunsPerDay: number | null;
  runCount?: number;
  updatedAt: string;
}
export interface AutomationWorkflowInput {
  name: string;
  description?: string | null;
  triggerEvent: string;
  conditions: AutomationCondition[];
  actions: Record<string, unknown>[];
  isEnabled?: boolean;
  mode?: "dry_run" | "live";
  maxRunsPerDay?: number | null;
}
export interface AutomationRun {
  id: number;
  workflowId: number;
  workflow: string;
  eventType: string;
  companyId: number | null;
  mode: string;
  status: string;
  createdAt: string;
  completedAt: string | null;
  steps: number;
  pendingSteps: number;
}
export interface AutomationRunDetail {
  id: number;
  workflow: string;
  mode: string;
  status: string;
  eventType: string;
  eventPayload: Record<string, unknown>;
  eventAt: string;
  steps: {
    stepIndex: number;
    actionType: string;
    description?: string;
    status: string;
    dueAt: string;
    error: string | null;
    result: unknown;
  }[];
}
export interface AutomationTest {
  matched: boolean;
  conditions: unknown;
  steps: unknown;
}
export const getAutomationStatus = (signal?: AbortSignal) =>
  get<AutomationStatus>("/api/v1/automation/status", signal);
export const getAutomationCatalog = (signal?: AbortSignal) =>
  get<AutomationCatalog>("/api/v1/automation/catalog", signal);
export const setAutomationCapture = (captureEvents: boolean) =>
  request<{ captureEvents: boolean; paused: boolean }>("PUT", "/api/v1/automation/settings", {
    captureEvents,
  });
export const setAutomationPaused = (paused: boolean) =>
  request<{ captureEvents: boolean; paused: boolean }>("PUT", "/api/v1/automation/settings", {
    paused,
  });
export const listAutomationWorkflows = (signal?: AbortSignal) =>
  get<{ items: AutomationWorkflow[] }>("/api/v1/automation/workflows", signal);
export const createAutomationWorkflow = (body: AutomationWorkflowInput) =>
  request<AutomationWorkflow>("POST", "/api/v1/automation/workflows", body);
export const updateAutomationWorkflow = (id: number, body: Partial<AutomationWorkflowInput>) =>
  request<AutomationWorkflow>("PATCH", `/api/v1/automation/workflows/${id}`, body);
export const testAutomationWorkflow = (id: number, payload: Record<string, unknown>) =>
  request<AutomationTest>("POST", `/api/v1/automation/workflows/${id}/test`, { payload });
export const tickAutomation = () =>
  request<{ planned: Record<string, number>; executed: Record<string, number> }>(
    "POST",
    "/api/v1/automation/tick",
    {},
  );
export const listAutomationRuns = (signal?: AbortSignal) =>
  get<ListResponse<AutomationRun>>("/api/v1/automation/runs?limit=50", signal);
export const getAutomationRun = (id: number, signal?: AbortSignal) =>
  get<AutomationRunDetail>(`/api/v1/automation/runs/${id}`, signal);

// --- CRM engagement (prototype) ---
export interface LifecycleStage {
  id: number;
  name: string;
  sortOrder: number;
  isCustomer: boolean;
}
export interface TimelineItem {
  recordSource: string;
  id: number;
  contactId: number | null;
  opportunityId: number | null;
  kind: string;
  direction: string | null;
  subject: string;
  body: string | null;
  occurredAt: string;
  dueDate: string | null;
  completedAt: string | null;
  assigned: string | null;
  origin: string | null;
}
export interface ActivityInput {
  kind: "note" | "call" | "email" | "meeting" | "task";
  direction?: "inbound" | "outbound" | null;
  subject: string;
  body?: string | null;
  dueDate?: string | null;
}
export interface SegmentFilter {
  field: string;
  op: string;
  value?: string | number | boolean;
}
export interface Segment {
  id: number;
  name: string;
  description: string | null;
  entity: "company" | "contact";
  kind: "dynamic" | "static";
  filter: SegmentFilter[];
  savedMembers: number;
}
export interface SegmentInput {
  name: string;
  description?: string | null;
  entity: "company" | "contact";
  kind?: "dynamic" | "static";
  filter: SegmentFilter[];
}
export const listLifecycleStages = (signal?: AbortSignal) =>
  get<{ items: LifecycleStage[] }>("/api/v1/crm/lifecycle-stages", signal);
export const setCompanyLifecycle = (
  id: number,
  body: { lifecycleStageId: number | null; leadScore?: number },
) =>
  request<{ lifecycleStageId: number | null; lifecycleStage: string | null; leadScore: number }>(
    "PUT",
    `/api/v1/crm/companies/${id}/lifecycle`,
    body,
  );
export const getCompanyTimeline = (id: number, signal?: AbortSignal) =>
  get<{ items: TimelineItem[] }>(`/api/v1/crm/companies/${id}/timeline`, signal);
export const addCompanyActivity = (id: number, body: ActivityInput) =>
  request<unknown>("POST", `/api/v1/crm/companies/${id}/activities`, body);
export const completeCompanyActivity = (id: number) =>
  request<unknown>("POST", `/api/v1/crm/activities/${id}/complete`, {});
export const listSegments = (signal?: AbortSignal) =>
  get<{ items: Segment[] }>("/api/v1/crm/segments", signal);
export const createSegment = (body: SegmentInput) =>
  request<{ id: number }>("POST", "/api/v1/crm/segments", body);
export const getSegmentMembers = (id: number, signal?: AbortSignal) =>
  get<{ entity: string; total: number; items: { id: number; label: string | null }[] }>(
    `/api/v1/crm/segments/${id}/members`,
    signal,
  );
export const getCompanyLifecycle = (id: number, signal?: AbortSignal) =>
  get<{ lifecycleStageId: number | null; lifecycleStage: string | null; leadScore: number }>(
    `/api/v1/crm/companies/${id}/lifecycle`,
    signal,
  );

// --- Sequences (prototype) ---
export interface SequenceSummary {
  id: number;
  name: string;
  description: string | null;
  isActive: boolean;
  steps: number;
  active: number;
  completed: number;
}
export interface SequenceStepInput {
  kind: "task" | "call" | "email_draft";
  delayDays: number;
  subject: string;
  body?: string | null;
}
export interface SequenceDetail {
  id: number;
  name: string;
  description: string | null;
  steps: (SequenceStepInput & { stepIndex: number })[];
  enrollments: {
    id: number;
    contactId: number;
    contact: string | null;
    status: string;
    nextStepIndex: number;
    nextDueAt: string | null;
    stopReason: string | null;
  }[];
}
export const listSequences = (signal?: AbortSignal) =>
  get<{ items: SequenceSummary[] }>("/api/v1/crm/sequences", signal);
export const getSequence = (id: number, signal?: AbortSignal) =>
  get<SequenceDetail>(`/api/v1/crm/sequences/${id}`, signal);
export const createSequence = (body: {
  name: string;
  description?: string | null;
  steps: SequenceStepInput[];
}) => request<{ id: number }>("POST", "/api/v1/crm/sequences", body);
export const enrollInSequence = (id: number, contactId: number) =>
  request<{ id: number }>("POST", `/api/v1/crm/sequences/${id}/enroll`, { contactId });
export const stopEnrollment = (id: number, reason?: string) =>
  request<{ stopped: boolean }>("POST", `/api/v1/crm/enrollments/${id}/stop`, { reason });

// --- Email campaigns (record-only) ---
export interface EmailTemplate {
  id: number;
  name: string;
  subject: string;
  body: string;
  isActive: boolean;
}
export interface CampaignSummary {
  id: number;
  name: string;
  status: "draft" | "prepared" | "recorded";
  template: string;
  segment: string;
  sender: string | null;
  queued: number;
  recorded: number;
  skipped: number;
}
export interface CampaignDetail {
  id: number;
  name: string;
  description: string | null;
  status: "draft" | "prepared" | "recorded";
  templateId: number;
  segmentId: number;
  sender: string | null;
  preparedAt: string | null;
  recordedAt: string | null;
  counts: Record<string, number>;
  recipients: {
    id: number;
    contactId: number;
    contact: string | null;
    email: string | null;
    status: string;
    subject: string | null;
  }[];
}
export const listEmailTemplates = (signal?: AbortSignal) =>
  get<{ items: EmailTemplate[] }>("/api/v1/crm/email-templates", signal);
export const createEmailTemplate = (body: { name: string; subject: string; body: string }) =>
  request<{ id: number }>("POST", "/api/v1/crm/email-templates", body);
export const listCampaigns = (signal?: AbortSignal) =>
  get<{ items: CampaignSummary[] }>("/api/v1/crm/campaigns", signal);
export const getCampaign = (id: number, signal?: AbortSignal) =>
  get<CampaignDetail>(`/api/v1/crm/campaigns/${id}`, signal);
export const createCampaign = (body: { name: string; templateId: number; segmentId: number }) =>
  request<{ id: number }>("POST", "/api/v1/crm/campaigns", body);
export const prepareCampaign = (id: number) =>
  request<{ queued: number; skippedOptOut: number; skippedNoEmail: number }>(
    "POST",
    `/api/v1/crm/campaigns/${id}/prepare`,
  );
export const recordCampaign = (id: number) =>
  request<{ recorded: number }>("POST", `/api/v1/crm/campaigns/${id}/record`);

export type Methodology = "simple" | "waterfall" | "agile" | "hybrid" | "pmi";
export interface PlanSettings {
  planEnabled: boolean;
  methodology: Methodology;
  pmiTools: boolean;
}
export interface PlanTask {
  id: number;
  projectId: number;
  phaseId: number | null;
  name: string;
  notes: string | null;
  sortOrder: number;
  startDate: string | null;
  endDate: string | null;
  percentComplete: number;
  isMilestone: boolean;
  assigneeMemberId: number | null;
}
export interface PlanDependency {
  id: number;
  taskId: number;
  dependsOnTaskId: number;
  lagDays: number;
}
export interface ProjectPlan {
  settings: PlanSettings;
  tasks: PlanTask[];
  dependencies: PlanDependency[];
}
export interface PlanTaskInput {
  name?: string;
  phaseId?: number | null;
  startDate?: string | null;
  endDate?: string | null;
  percentComplete?: number;
  isMilestone?: boolean;
}
export const getProjectPlan = (id: number, signal?: AbortSignal) =>
  get<ProjectPlan>(`/api/v1/projects/${id}/plan`, signal);
export const setProjectPlanSettings = (id: number, body: Partial<PlanSettings>) =>
  request<PlanSettings>("PUT", `/api/v1/projects/${id}/plan/settings`, body);
export const createPlanTask = (id: number, body: PlanTaskInput & { name: string }) =>
  request<PlanTask>("POST", `/api/v1/projects/${id}/tasks`, body);
export const updatePlanTask = (id: number, taskId: number, body: PlanTaskInput) =>
  request<PlanTask>("PATCH", `/api/v1/projects/${id}/tasks/${taskId}`, body);
export const deletePlanTask = (id: number, taskId: number) =>
  request<void>("DELETE", `/api/v1/projects/${id}/tasks/${taskId}`);
export const createPlanDependency = (
  id: number,
  body: { taskId: number; dependsOnTaskId: number; lagDays?: number },
) => request<PlanDependency>("POST", `/api/v1/projects/${id}/dependencies`, body);
export const deletePlanDependency = (id: number, depId: number) =>
  request<void>("DELETE", `/api/v1/projects/${id}/dependencies/${depId}`);
export const reschedulePlan = (id: number) =>
  request<{ moved: number; tasks: PlanTask[] }>(
    "POST",
    `/api/v1/projects/${id}/plan/reschedule`,
    {},
  );

export interface AutopayMethod {
  id: number;
  companyId: number;
  company: string;
  provider: string;
  kind: "card" | "ach";
  brand: string | null;
  lastFour: string | null;
  expMonth: number | null;
  expYear: number | null;
  status: string;
  isDefault: boolean;
}
export interface AutopayEnrolment {
  id: number;
  companyId: number;
  company: string;
  paymentMethodId: number;
  kind: "card" | "ach";
  brand: string | null;
  lastFour: string | null;
  timing: "on_posting" | "on_due_date" | "days_before_due";
  daysBefore: number | null;
  maxAmount: number | null;
  status: "active" | "paused" | "canceled";
  pausedReason: string | null;
  authorizedByName: string;
  authorizedAt: string;
  authorizationSource: string;
  authorizationNote: string | null;
}
export interface AutopayCharge {
  id: number;
  companyId: number;
  company: string;
  invoiceId: number;
  invoiceNumber: number | null;
  attempt: number;
  scheduledFor: string;
  amount: number;
  status: string;
  failureCode: string | null;
  failureMessage: string | null;
  paymentId: number | null;
}
export const listAutopayMethods = (signal?: AbortSignal) =>
  get<{ items: AutopayMethod[] }>("/api/v1/autopay/methods", signal);
export const listAutopayEnrolments = (signal?: AbortSignal) =>
  get<{ items: AutopayEnrolment[] }>("/api/v1/autopay/enrolments", signal);
export const listAutopayCharges = (signal?: AbortSignal) =>
  get<{ items: AutopayCharge[] }>("/api/v1/autopay/charges?limit=200", signal);
export const createAutopayMethod = (body: Record<string, unknown>) =>
  request<{ id: number }>("POST", "/api/v1/autopay/methods", body);
export const createAutopayEnrolment = (body: Record<string, unknown>) =>
  request<{ id: number }>("POST", "/api/v1/autopay/enrolments", body);
export const updateAutopayEnrolment = (id: number, body: Record<string, unknown>) =>
  request<{ id: number }>("PATCH", `/api/v1/autopay/enrolments/${id}`, body);
export const planAutopay = () =>
  request<{ scheduled: number; held: number; canceled: number }>(
    "POST",
    "/api/v1/autopay/plan",
    {},
  );

export interface AiaLineFigures {
  sovLineId: number;
  description: string;
  scheduledValue: string;
  previouslyBilled: string;
  work: string;
  stored: string;
  thisPeriod: string;
  completedToDate: string;
  percentComplete: number;
  balanceToFinish: string;
}
export interface AiaOverview {
  settings: { aiaBilling: boolean; retainagePct: number; billingMethod: string };
  contractSum: string | null;
  originalContract: string | null;
  netChangeOrders: string;
  changeOrders: {
    id: number;
    number: number;
    title: string;
    amount: string;
    approvedOn: string;
    sovLineNo: number;
    addedLine: boolean;
    changeRequestId: number | null;
  }[];
  sovTotal: string;
  sovMatchesContract: boolean;
  retainageHeld: string;
  current: {
    lines: AiaLineFigures[];
    thisPeriod: string;
    grossToDate: string;
    retainageEarned: string;
    retainageReleased: string;
    retainageHeld: string;
    currentDue: string;
    errors: string[];
  };
  draft: {
    id: number;
    appNo: number;
    periodTo: string;
    retainageRelease: string;
    notes: string | null;
  } | null;
  applications: {
    id: number;
    appNo: number;
    periodTo: string;
    invoiceId: number;
    invoiceNumber: number | null;
    invoiceStatus: string;
    grossToDate: string;
    retainageReleased: string;
    retainageHeld: string;
    currentDue: string;
  }[];
}
export const getAia = (id: number, signal?: AbortSignal) =>
  get<AiaOverview>(`/api/v1/projects/${id}/aia`, signal);
export const setAiaSettings = (id: number, body: { aiaBilling?: boolean; retainagePct?: number }) =>
  request<AiaOverview>("PUT", `/api/v1/projects/${id}/aia/settings`, body);
export const addSovLine = (id: number, body: { description: string; scheduledValue: number }) =>
  request<AiaOverview>("POST", `/api/v1/projects/${id}/aia/sov`, body);
export const addChangeOrder = (
  id: number,
  body: {
    title: string;
    amount: number;
    sovLineId?: number;
    approvedOn?: string;
    changeRequestId?: number;
  },
) => request<AiaOverview>("POST", `/api/v1/projects/${id}/aia/change-orders`, body);
export const deleteSovLine = (id: number, lineId: number) =>
  request<AiaOverview>("DELETE", `/api/v1/projects/${id}/aia/sov/${lineId}`);
export const saveAiaDraft = (
  id: number,
  body: {
    periodTo: string;
    retainageRelease: number;
    lines: { sovLineId: number; workThisPeriod: number; storedThisPeriod: number }[];
  },
) => request<AiaOverview>("PUT", `/api/v1/projects/${id}/aia/draft`, body);
export const discardAiaDraft = (id: number) =>
  request<AiaOverview>("DELETE", `/api/v1/projects/${id}/aia/draft`);
export const billAiaDraft = (id: number) =>
  request<AiaOverview & { invoiceId: number }>("POST", `/api/v1/projects/${id}/aia/draft/bill`, {});

// ---- Lead forms and landing pages -------------------------------------------------------------------------------
export interface LeadFormField {
  key: "first_name" | "last_name" | "email" | "phone" | "company_name" | "message";
  required: boolean;
}
export interface LeadForm {
  id: number;
  slug: string;
  name: string;
  heading: string | null;
  intro: string | null;
  fields: LeadFormField[];
  sourceTag: string;
  lifecycleStageId: number | null;
  ownerMemberId: number | null;
  successMessage: string;
  isActive: boolean;
  submissions?: number;
  lastSubmission?: string | null;
}
export interface FormSubmission {
  id: number;
  status: "processed" | "duplicate" | "spam" | "error";
  companyId: number | null;
  contactId: number | null;
  companyName: string | null;
  createdAt: string;
  error: string | null;
  email: string | null;
}
export const listLeadForms = (signal?: AbortSignal) =>
  get<{ items: LeadForm[]; acceptSubmissions: boolean }>("/api/v1/forms", signal);
export const setAcceptSubmissions = (acceptSubmissions: boolean) =>
  request<{ acceptSubmissions: boolean }>("PUT", "/api/v1/forms/settings", { acceptSubmissions });
export const createLeadForm = (body: Record<string, unknown>) =>
  request<LeadForm>("POST", "/api/v1/forms", body);
export const updateLeadForm = (id: number, body: Record<string, unknown>) =>
  request<LeadForm>("PATCH", `/api/v1/forms/${id}`, body);
export const listFormSubmissions = (id: number, signal?: AbortSignal) =>
  get<{ items: FormSubmission[] }>(`/api/v1/forms/${id}/submissions`, signal);

// ---- Project risk register and change control (PMI extras) -----------------------------------------------------
export interface ProjectRisk {
  id: number;
  title: string;
  description: string | null;
  probability: number;
  impact: number;
  score: number;
  status: "open" | "mitigating" | "occurred" | "closed";
  mitigation: string | null;
  ownerMemberId: number | null;
  reviewDate: string | null;
}
export interface ProjectChange {
  id: number;
  number: number;
  title: string;
  description: string | null;
  reason: string | null;
  costImpact: string;
  scheduleImpactDays: number;
  status: "draft" | "submitted" | "approved" | "rejected" | "implemented";
  requestedBy: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
}
export interface ProjectPmi {
  enabled: boolean;
  risks: ProjectRisk[];
  changes: ProjectChange[];
  summary: {
    openRisks: number;
    highRisks: number;
    pendingChanges: number;
    approvedCostImpact: string;
    approvedScheduleDays: number;
  };
}
export const getProjectPmi = (projectId: number, signal?: AbortSignal) =>
  get<ProjectPmi>(`/api/v1/projects/${projectId}/pmi`, signal);
export const addProjectRisk = (projectId: number, body: Record<string, unknown>) =>
  request<{ id: number }>("POST", `/api/v1/projects/${projectId}/risks`, body);
export const updateProjectRisk = (
  projectId: number,
  riskId: number,
  body: Record<string, unknown>,
) => request<{ id: number }>("PATCH", `/api/v1/projects/${projectId}/risks/${riskId}`, body);
export const deleteProjectRisk = (projectId: number, riskId: number) =>
  request<undefined>("DELETE", `/api/v1/projects/${projectId}/risks/${riskId}`);
export const addProjectChange = (projectId: number, body: Record<string, unknown>) =>
  request<{ id: number }>("POST", `/api/v1/projects/${projectId}/changes`, body);
export const projectChangeAction = (
  projectId: number,
  changeId: number,
  action: "submit" | "decide" | "implement",
  body: Record<string, unknown> = {},
) =>
  request<{ id: number }>(
    "POST",
    `/api/v1/projects/${projectId}/changes/${changeId}/${action}`,
    body,
  );
