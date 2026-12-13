import { useState, type ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Snowflake,
  House,
  BookOpen,
  PencilRuler,
  Layers,
  Library,
  ChartNoAxesColumn,
  PanelLeft,
  Settings,
  Plus,
  Files,
  ChevronRight,
  FileText,
  History,
  LogOut,
  Filter,
  CheckCheck,
  MessageSquare,
  ArrowUpRight,
} from "lucide-react";
import { auth } from "./features/auth/client";
import { useDocuments, type DocumentRow } from "./features/documents/data";
import { threads } from "./features/learn/data";
import { usePanel } from "./components/Resize";
const modules = [
  { name: "Home", path: "/", icon: House },
  { name: "Learn", path: "/learn", icon: BookOpen },
  { name: "Practice", path: "/practice", icon: PencilRuler },
  { name: "Recall", path: "/recall", icon: Layers },
  { name: "Courses", path: "/courses", icon: Library },
  { name: "Progress", path: "/progress", icon: ChartNoAxesColumn },
];
const menus = {
  Home: [["Home", "/", House]],
  Learn: [
    ["New Chat", "/learn", Plus],
    ["My Documents", "/learn/documents", Files],
  ],
  Practice: [
    ["New Assessment", "/practice", Plus],
    ["Past Assessments", "/practice/history", History],
    ["Results", "/practice/results", Filter],
  ],
  Recall: [
    ["New Session", "/recall", Plus],
    ["Session History", "/recall/history", History],
    ["Past Feedback", "/recall/feedback", CheckCheck],
  ],
  Courses: [
    ["Add Course", "/courses", Plus],
    ["Active Courses", "/courses/active", Library],
    ["Completed Courses", "/courses/completed", CheckCheck],
  ],
  Progress: [["Learning Progress", "/progress", ChartNoAxesColumn]],
} as const;
function Group({
  doc,
  active,
  close,
}: {
  doc: DocumentRow;
  active: boolean;
  close: () => void;
}) {
  const [open, setOpen] = useState(active);
  const q = useQuery({ ...threads(doc.id), enabled: open });
  return (
    <div className="history-group">
      <button
        className="group-btn"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <ChevronRight size={13} className={open ? "turned" : ""} />
        <FileText size={15} />
        <span>{doc.name}</span>
      </button>
      {open && (
        <div className="thread-list">
          {q.isPending ? (
            "Loading chats…"
          ) : q.isError ? (
            <button onClick={() => void q.refetch()}>
              Retry loading chats
            </button>
          ) : !q.data.length ? (
            "No conversations yet"
          ) : (
            q.data.map((t) => (
              <NavLink
                onClick={close}
                key={t.id}
                to={"/learn/chat/" + doc.id + "/" + t.id}
              >
                <MessageSquare size={12} />
                {t.title}
              </NavLink>
            ))
          )}
        </div>
      )}
    </div>
  );
}
function Groups({ close }: { close: () => void }) {
  const docs = useDocuments();
  const { pathname } = useLocation();
  return (
    <>
      <h3>Chat history</h3>
      {docs.isError ? (
        <button onClick={() => void docs.refetch()}>
          Retry loading history
        </button>
      ) : docs.isPending ? (
        <small>Loading documents…</small>
      ) : (
        docs.data.map((d) => (
          <Group
            key={d.id}
            doc={d}
            active={pathname.includes(d.id)}
            close={close}
          />
        ))
      )}
    </>
  );
}
export default function Shell({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const mod =
    modules.find((m) => m.path !== "/" && pathname.startsWith(m.path)) ??
    modules[0];
  const menu = menus[mod.name as keyof typeof menus],
    item =
      menu.find(([, path]) => path === pathname)?.[0] ??
      (mod.name === "Practice"
        ? pathname.startsWith("/practice/results/")
          ? "Results"
          : "Assessment"
        : mod.name === "Recall"
          ? pathname.startsWith("/recall/feedback/")
            ? "Feedback"
            : "Live session"
          : "Conversation");
  const [open, setOpen] = useState(() => window.innerWidth > 760),
    [profile, setProfile] = useState(false),
    [error, setError] = useState("");
  const { data } = auth.useSession();
  const panel = usePanel(230, 180, 340, "Navigation width");
  const mobileClose = () => {
    if (window.innerWidth <= 760) setOpen(false);
  };
  return (
    <div className="shell">
      <nav className="rail" aria-label="Modules">
        <Link className="logo" to="/" title="SnowCode home">
          <Snowflake />
        </Link>
        <div className="module-list">
          {modules.filter(({name})=>name !== "Courses" && name !== "Progress").map(({ name, path, icon: Icon }) => (
            <NavLink
              end={path === "/"}
              key={name}
              to={path}
              title={name}
              aria-label={name}
              onClick={() => {
                if (window.innerWidth <= 760) setOpen(true);
              }}
            >
              <Icon size={19} />
              <span className="tooltip">{name}</span>
            </NavLink>
          ))}
        </div>
        <div className="rail-bottom">
          <button
            aria-label="Account settings"
            title="Account settings"
            onClick={() => setProfile(!profile)}
          >
            <Settings size={18} />
          </button>
          <button
            className="avatar"
            aria-label="User profile"
            title="User profile"
            onClick={() => setProfile(!profile)}
          >
            {data?.user.name?.[0]?.toUpperCase()}
          </button>
        </div>
      </nav>
      {profile && (
        <section className="account-menu">
          <button
            className="close"
            onClick={() => setProfile(false)}
            aria-label="Close account settings"
          >
            ×
          </button>
          <h3>Account settings</h3>
          <strong>{data?.user.name}</strong>
          <p>{data?.user.email}</p>
          <button
            onClick={async () => {
              try {
                const r = await auth.signOut();
                if (r.error) throw Error(r.error.message);
                location.assign("/sign-in");
              } catch {
                setError("Sign out failed. Try again.");
              }
            }}
          >
            <LogOut size={15} /> Sign out
          </button>
          {error && <small role="alert">{error}</small>}
        </section>
      )}
      {open && (
        <>
          <button
            className="mobile-scrim"
            aria-label="Close navigation"
            onClick={() => setOpen(false)}
          />
          <aside className="sidebar" style={{ width: panel.width }}>
            <div className="workspace-name">
              LearnMaxxing <span>Workspace</span>
            </div>
            <div className="side-content">
              <h2>{mod.name}</h2>
              <nav aria-label={mod.name + " navigation"}>
                {menu.map(([name, path, Icon]) => (
                  <NavLink
                    end={
                      path !== "/practice/results" &&
                      path !== "/recall/feedback"
                    }
                    key={path}
                    to={path}
                    onClick={mobileClose}
                  >
                    <Icon size={16} />
                    {name}
                  </NavLink>
                ))}
              </nav>
              {mod.name === "Learn" && <Groups close={mobileClose} />}
            </div>
            {panel.handle}
          </aside>
        </>
      )}
      <main className="main">
        <header className="topbar">
          <button
            title="Toggle navigation"
            aria-label="Toggle navigation"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <PanelLeft size={17} />
          </button>
          <span>{mod.name}</span>
          {item !== mod.name && (
            <>
              <ChevronRight size={12} />
              <strong>{item}</strong>
            </>
          )}
          {pathname.startsWith("/learn/chat") && (
            <Link className="top-link" to="/learn/documents">
              <Files size={14} /> Library <ArrowUpRight size={12} />
            </Link>
          )}
        </header>
        {children}
      </main>
    </div>
  );
}
