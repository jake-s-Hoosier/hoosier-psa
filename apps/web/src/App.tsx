import type { TimeEntry } from "@hoosier/shared";
import { useCallback, useEffect, useState } from "react";
import { AdminPage } from "./AdminPage";
import { AgreementsPage } from "./AgreementsPage";
import { AutomationPage } from "./AutomationPage";
import { AutopayPage } from "./AutopayPage";
import { BillingPage } from "./BillingPage";
import { Brand, brandForPage } from "./Brand";
import { CampaignsPage } from "./CampaignsPage";
import { CatalogPage } from "./CatalogPage";
import { CompaniesPage } from "./CompaniesPage";
import { CompanyPage } from "./CompanyPage";
import { DispatchPage } from "./DispatchPage";
import { FormsPage } from "./FormsPage";
import { HomePage } from "./HomePage";
import { Icon } from "./Icons";
import { LoginPage } from "./LoginPage";
import { LookPicker, useSavedLook } from "./LookPicker";
import { MailPage } from "./MailPage";
import { MyDayPage } from "./MyDayPage";
import { OpportunitiesPage } from "./OpportunitiesPage";
import { ProjectsPage } from "./ProjectsPage";
import { PurchasingPage } from "./PurchasingPage";
import { QuickBooksPage } from "./QuickBooksPage";
import { ReportsPage } from "./ReportsPage";
import { SegmentsPage } from "./SegmentsPage";
import { SequencesPage } from "./SequencesPage";
import { TicketsPage } from "./TicketsPage";
import { TimePage } from "./TimePage";
import { TimerBar } from "./TimerBar";
import {
  ApiError,
  type AuthView,
  type Lookups,
  type SystemStatus,
  authLogout,
  authMe,
  devMemberId,
  getLookups,
  getSystemStatus,
  getTimer,
} from "./api";
import { useLook } from "./look";
import { navigate, useRoute } from "./router";
import { useTheme } from "./theme";

const NAV = [
  { id: "home", label: "Home", ready: true },
  { id: "companies", label: "Companies", ready: true, perm: "crm.company.read" },
  { id: "segments", label: "Lists", ready: true, perm: "crm.company.read" },
  { id: "sequences", label: "Follow-up tracks", ready: true, perm: "crm.company.read" },
  { id: "campaigns", label: "Email campaigns", ready: true, perm: "crm.company.read" },
  { id: "forms", label: "Lead forms", ready: true, perm: "crm.company.read" },
  { id: "opportunities", label: "Opportunities", ready: true, perm: "sales.opportunity.read" },
  { id: "tickets", label: "Service tickets", ready: true, perm: "service.ticket.read" },
  { id: "time", label: "Time", ready: true, perm: "timekeeping.time.read_own" },
  { id: "myday", label: "My day", ready: true, perm: "dispatch.read" },
  { id: "dispatch", label: "Dispatch", ready: true, perm: "dispatch.read" },
  { id: "projects", label: "Projects", ready: true, perm: "project.read" },
  { id: "catalog", label: "Products", ready: true, perm: "catalog.product.read" },
  { id: "purchasing", label: "Purchasing", ready: true, perm: "procurement.read" },
  { id: "agreements", label: "Agreements", ready: true, perm: "billing.agreement.read" },
  { id: "billing", label: "Billing", ready: true, perm: "billing.invoice.read" },
  { id: "autopay", label: "Autopay", ready: true, perm: "billing.payment.read" },
  { id: "reports", label: "Reports", ready: true, perm: "reports.read" },
  { id: "quickbooks", label: "QuickBooks", ready: true, perm: "accounting.export" },
  { id: "automation", label: "Automation rules", ready: true, perm: "automation.read" },
  { id: "mail", label: "Email", ready: true, perm: "service.mailbox.manage" },
  { id: "admin", label: "Access", ready: true, perm: "iam.manage" },
] as const;

type PageId = (typeof NAV)[number]["id"];

/**
 * The side menu is a short list of groups; a group opens a slide-out with its tools. Administration holds what is
 * set up once by an administrator. A tool not listed here still shows, under "More", so nothing can go missing.
 */
const GROUPS: { id: string; label: string; icon: string; items: PageId[] }[] = [
  { id: "home", label: "Home", icon: "home", items: ["home"] },
  {
    id: "crm",
    label: "CRM & Sales",
    icon: "companies",
    items: ["companies", "segments", "sequences", "campaigns", "forms", "opportunities"],
  },
  {
    id: "service",
    label: "Service & Field",
    icon: "tickets",
    items: ["tickets", "dispatch", "myday", "time"],
  },
  {
    id: "projects",
    label: "Projects & Purchasing",
    icon: "projects",
    items: ["projects", "purchasing", "catalog"],
  },
  {
    id: "finance",
    label: "Billing & Finance",
    icon: "billing",
    items: ["agreements", "billing", "autopay", "quickbooks"],
  },
  { id: "reports", label: "Reports", icon: "reports", items: ["reports"] },
  {
    id: "admin",
    label: "Administration",
    icon: "admin",
    items: ["automation", "mail", "admin"],
  },
];

const ENV_LABEL: Record<SystemStatus["environment"], string> = {
  development: "DEVELOPMENT: local test data",
  test: "TEST: automated test data",
  uat: "UAT: test data, safe to experiment",
  shadow: "SHADOW: read-only copy of ConnectWise data",
  production: "PRODUCTION",
};

/** Always shows which environment you are in; production is only called out when it is read-only. */
function EnvironmentBanner() {
  const [status, setStatus] = useState<SystemStatus | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    getSystemStatus(controller.signal)
      .then(setStatus)
      .catch(() => {});
    return () => controller.abort();
  }, []);
  if (!status) return null;
  const readOnly = status.writeMode === "read_only";
  if (status.environment === "production" && !readOnly) return null;
  return (
    <output className={`env-banner env-${status.environment}`}>
      <strong>{ENV_LABEL[status.environment]}</strong>
      {readOnly
        ? " · READ-ONLY: changes are disabled"
        : " · changes are saved to this environment only"}
    </output>
  );
}

type Auth =
  | { state: "checking" }
  | { state: "signed_out"; partial: AuthView | null }
  | { state: "in"; me: AuthView | null };

const NAV_COLLAPSED_KEY = "hoosier.nav.collapsed";

/** Whether the side menu is shrunk to icons; remembered per browser, never required. */
function useNavCollapsed(): [boolean, () => void] {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(NAV_COLLAPSED_KEY) === "1";
    } catch {
      return false;
    }
  });
  const toggle = () =>
    setCollapsed((c) => {
      try {
        localStorage.setItem(NAV_COLLAPSED_KEY, c ? "0" : "1");
      } catch {
        // storage unavailable: the choice just lasts until reload
      }
      return !c;
    });
  return [collapsed, toggle];
}

export function App() {
  const [auth, setAuth] = useState<Auth>({ state: "checking" });
  const checkAuth = useCallback(() => {
    authMe()
      .then((me) =>
        setAuth(me.stage === "ok" ? { state: "in", me } : { state: "signed_out", partial: me }),
      )
      .catch((e) => {
        // 404: the API runs with AUTH_MODE=dev (local development), so there is no sign-in screen.
        if (e instanceof ApiError && e.status === 404) setAuth({ state: "in", me: null });
        else setAuth({ state: "signed_out", partial: null });
      });
  }, []);
  useEffect(() => {
    checkAuth();
    const onUnauthorized = () => setAuth({ state: "signed_out", partial: null });
    window.addEventListener("psa:unauthorized", onUnauthorized);
    return () => window.removeEventListener("psa:unauthorized", onUnauthorized);
  }, [checkAuth]);

  if (auth.state === "checking") return <div className="state">Loading…</div>;
  if (auth.state === "signed_out") {
    return (
      <>
        <EnvironmentBanner />
        <LoginPage initial={auth.partial} onSignedIn={checkAuth} />
      </>
    );
  }
  return (
    <Shell
      me={auth.me}
      onSignOut={() => {
        void authLogout().then(() => setAuth({ state: "signed_out", partial: null }));
      }}
    />
  );
}

function Shell({ me, onSignOut }: { me: AuthView | null; onSignOut: () => void }) {
  const memberId = me?.member.id ?? devMemberId;
  const [navCollapsed, toggleNav] = useNavCollapsed();
  const [theme, toggleTheme] = useTheme();
  const look = useLook();
  const [pickingLook, setPickingLook] = useState(false);
  useSavedLook();
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  // In local dev mode there is no sign-in, so the UI cannot know; it shows everything and the API decides.
  const held = me ? new Set(me.permissions) : null;
  const can = (key: string) => held === null || held.has(key);
  const visible = (item: (typeof NAV)[number]) => !("perm" in item) || can(item.perm);
  const firstReady = NAV.find((n) => n.ready && visible(n));
  const route = useRoute();
  const known = NAV.find((n) => n.id === route.page && n.ready && visible(n));
  const page: PageId | undefined = known?.id ?? firstReady?.id;
  const menu = (() => {
    const placed = new Set<string>();
    const out = GROUPS.map((g) => {
      const items = g.items.flatMap((id) => {
        const n = NAV.find((x) => x.id === id);
        return n?.ready && visible(n) ? [n] : [];
      });
      for (const i of items) placed.add(i.id);
      return { ...g, items };
    }).filter((g) => g.items.length > 0);
    const rest = NAV.filter((n) => n.ready && visible(n) && !placed.has(n.id));
    if (rest.length > 0) out.push({ id: "more", label: "More", icon: "admin", items: [...rest] });
    return out;
  })();
  const openMenu = menu.find((g) => g.id === openGroup && g.items.length > 1) ?? null;
  useEffect(() => {
    if (!openGroup) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenGroup(null);
    };
    const onDown = (e: MouseEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest(".nav, .flyout")) setOpenGroup(null);
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [openGroup]);
  const [lookups, setLookups] = useState<Lookups | null>(null);
  useEffect(() => {
    getLookups()
      .then(setLookups)
      .catch(() => {});
  }, []);
  const filters = {
    companyId: Number(route.params.get("companyId")) || undefined,
    siteId: Number(route.params.get("siteId")) || undefined,
    contactId: Number(route.params.get("contactId")) || undefined,
  };
  const [timer, setTimer] = useState<TimeEntry | null>(null);
  const refreshTimer = useCallback(() => {
    getTimer()
      .then((r) => setTimer(r.timer))
      .catch(() => {});
  }, []);
  const canTime = held === null || held.has("timekeeping.time.write_own");
  useEffect(() => {
    if (canTime) refreshTimer();
  }, [refreshTimer, canTime]);

  return (
    <div className="shell" data-collapsed={navCollapsed ? "true" : "false"}>
      <nav className="nav" aria-label="Main">
        <Brand
          id={brandForPage(
            Math.max(
              0,
              NAV.findIndex((n) => n.id === page),
            ),
          )}
          collapsed={navCollapsed}
        />
        <div className="nav-items">
          {menu.map((g) => {
            const only = g.items.length === 1 ? g.items[0] : undefined;
            return only ? (
              <button
                key={g.id}
                type="button"
                aria-current={page === only.id ? "page" : undefined}
                aria-label={only.label}
                title={navCollapsed ? only.label : undefined}
                onClick={() => {
                  setOpenGroup(null);
                  navigate(`/${only.id}`);
                }}
              >
                <Icon name={only.id} />
                <span className="nav-label">{only.label}</span>
              </button>
            ) : (
              <button
                key={g.id}
                type="button"
                aria-haspopup="true"
                aria-expanded={openGroup === g.id}
                aria-current={g.items.some((i) => i.id === page) ? "true" : undefined}
                aria-label={g.label}
                title={navCollapsed ? g.label : undefined}
                onClick={() => setOpenGroup((cur) => (cur === g.id ? null : g.id))}
              >
                <Icon name={g.icon} />
                <span className="nav-label">{g.label}</span>
                <span className="nav-chevron nav-label" aria-hidden="true">
                  ›
                </span>
              </button>
            );
          })}
        </div>
        <div className="nav-user">
          {me && (
            <button
              type="button"
              onClick={onSignOut}
              aria-label="Sign out"
              title={navCollapsed ? `Sign out ${me.member.firstName}` : undefined}
            >
              <Icon name="signout" />
              <span className="nav-label">
                Sign out <span className="muted">{me.member.firstName}</span>
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setPickingLook(true)}
            aria-label="Choose a look"
            title={navCollapsed ? "Choose a look" : undefined}
          >
            <Icon name="look" />
            <span className="nav-label">Look</span>
          </button>
          {look === "standard" && (
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
              title={navCollapsed ? (theme === "dark" ? "Light mode" : "Dark mode") : undefined}
            >
              <Icon name={theme === "dark" ? "sun" : "moon"} />
              <span className="nav-label">{theme === "dark" ? "Light mode" : "Dark mode"}</span>
            </button>
          )}
          <button
            type="button"
            className="nav-toggle"
            onClick={toggleNav}
            aria-label={navCollapsed ? "Expand menu" : "Collapse menu"}
            aria-expanded={!navCollapsed}
            title={navCollapsed ? "Expand menu" : "Collapse menu"}
          >
            <Icon name={navCollapsed ? "expand" : "collapse"} />
            <span className="nav-label">Collapse</span>
          </button>
        </div>
      </nav>
      {openMenu && (
        <nav className="flyout" aria-label={openMenu.label}>
          <div className="flyout-title">{openMenu.label}</div>
          {openMenu.items.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-current={page === item.id ? "page" : undefined}
              onClick={() => {
                setOpenGroup(null);
                navigate(`/${item.id}`);
              }}
            >
              <Icon name={item.id} />
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
      )}
      {pickingLook && <LookPicker onClose={() => setPickingLook(false)} />}
      <div className="content">
        <EnvironmentBanner />
        {timer && <TimerBar timer={timer} onStopped={refreshTimer} />}
        <main className="main">
          {page === "home" && (
            <HomePage
              can={can}
              memberId={memberId}
              firstName={
                me?.member.firstName ??
                lookups?.members.find((m) => m.id === memberId)?.name.split(" ")[0] ??
                null
              }
            />
          )}
          {page === "companies" && can("crm.company.read") && route.id === null && (
            <CompaniesPage canWrite={can("crm.company.write")} />
          )}
          {page === "companies" && can("crm.company.read") && route.id !== null && (
            <CompanyPage key={route.id} id={route.id} can={can} lookups={lookups} />
          )}
          {page === "tickets" && can("service.ticket.read") && (
            <TicketsPage
              onTimerChange={refreshTimer}
              can={can}
              memberId={memberId}
              routeTicketId={route.id}
              filters={filters}
            />
          )}
          {page === "time" && can("timekeeping.time.read_own") && (
            <TimePage
              can={can}
              lookups={lookups}
              memberId={memberId}
              onTimerChange={refreshTimer}
            />
          )}
          {page === "agreements" && can("billing.agreement.read") && (
            <AgreementsPage can={can} lookups={lookups} routeId={route.id} />
          )}
          {page === "billing" && can("billing.invoice.read") && (
            <BillingPage can={can} routeId={route.id} />
          )}
          {page === "catalog" && can("catalog.product.read") && (
            <CatalogPage can={can} routeId={route.id} />
          )}
          {page === "purchasing" && can("procurement.read") && (
            <PurchasingPage
              route={route}
              canWrite={can("procurement.write")}
              canReceive={can("procurement.receive")}
              canAudit={can("system.audit.read")}
            />
          )}
          {page === "reports" && can("reports.read") && <ReportsPage />}
          {page === "myday" && can("dispatch.read") && <MyDayPage memberId={memberId} can={can} />}
          {page === "dispatch" && can("dispatch.read") && (
            <DispatchPage can={can} lookups={lookups} />
          )}
          {page === "opportunities" && can("sales.opportunity.read") && (
            <OpportunitiesPage can={can} lookups={lookups} routeId={route.id} />
          )}
          {page === "projects" && can("project.read") && (
            <ProjectsPage can={can} lookups={lookups} routeId={route.id} />
          )}
          {page === "quickbooks" && can("accounting.export") && <QuickBooksPage />}
          {page === "autopay" && can("billing.payment.read") && (
            <AutopayPage canManage={can("billing.payment.write")} />
          )}
          {page === "sequences" && can("crm.company.read") && (
            <SequencesPage
              canManage={can("automation.manage")}
              canWrite={can("crm.company.write")}
            />
          )}
          {page === "forms" && can("crm.company.read") && (
            <FormsPage canManage={can("crm.company.write")} />
          )}
          {page === "campaigns" && can("crm.company.read") && (
            <CampaignsPage canManage={can("automation.manage")} />
          )}
          {page === "segments" && can("crm.company.read") && (
            <SegmentsPage canWrite={can("crm.company.write")} />
          )}
          {page === "automation" && can("automation.read") && (
            <AutomationPage canManage={can("automation.manage")} />
          )}
          {page === "mail" && can("service.mailbox.manage") && <MailPage />}
          {page === "admin" && can("iam.manage") && <AdminPage />}
          {!firstReady && (
            <div className="state">
              Your account has no access yet. Ask an administrator for a role.
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
