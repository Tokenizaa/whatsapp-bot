import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BarChart3,
  BookUser,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  Moon,
  Server,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import type {
  ConversationDTO,
  DashboardMetricsDTO,
  DiagnosticsDTO,
  InstanceDTO,
  MessageDTO,
  UserDTO,
  WSEventPayload,
} from './shared/types.ts';
import { api } from './client/api.ts';
import { AuthGate } from './client/components/AuthGate.tsx';
import { ContactsView } from './client/views/ContactsView.tsx';
import { ConversationsView } from './client/views/ConversationsView.tsx';
import { InstancesView } from './client/views/InstancesView.tsx';
import { OverviewView } from './client/views/OverviewView.tsx';
import { ReportsView } from './client/views/ReportsView.tsx';
import { SettingsView } from './client/views/SettingsView.tsx';

type NavTab = 'overview' | 'conversations' | 'instances' | 'contacts' | 'reports' | 'settings';

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'Visão geral', icon: LayoutDashboard },
  { id: 'conversations', label: 'Conversas', icon: MessageSquare },
  { id: 'instances', label: 'Instâncias', icon: Server },
  { id: 'contacts', label: 'Contatos', icon: BookUser },
  { id: 'reports', label: 'Relatórios', icon: BarChart3 },
  { id: 'settings', label: 'Configurações', icon: Settings },
];

export default function App() {
  const [dark, setDark] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.localStorage.getItem('wa-connect-theme') === 'dark';
  });

  const [checkingAuth, setCheckingAuth] = useState(true);
  const [bootstrapRequired, setBootstrapRequired] = useState(false);
  const [user, setUser] = useState<UserDTO | null>(null);
  const [token, setToken] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [instances, setInstances] = useState<InstanceDTO[]>([]);
  const [conversations, setConversations] = useState<ConversationDTO[]>([]);
  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(null);
  const [messagesByConversation, setMessagesByConversation] = useState<Record<string, MessageDTO[]>>({});
  const [metrics, setMetrics] = useState<DashboardMetricsDTO | null>(null);
  const [diagnostics, setDiagnostics] = useState<DiagnosticsDTO | null>(null);
  const [loadingInitial, setLoadingInitial] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    window.localStorage.setItem('wa-connect-theme', dark ? 'dark' : 'light');
  }, [dark]);

  useEffect(() => {
    api
      .request<{ bootstrapRequired: boolean; authenticated: boolean; user: UserDTO | null }>('/api/auth/status')
      .then((res) => {
        setBootstrapRequired(res.bootstrapRequired);
      })
      .catch(() => {
        setBootstrapRequired(false);
      })
      .finally(() => {
        setCheckingAuth(false);
      });
  }, []);

  const refreshInstancesAndMetrics = useCallback(async () => {
    if (!token || !user) return;
    const [instRes, metricsRes] = await Promise.all([
      api.request<{ instances: InstanceDTO[] }>('/api/instances'),
      api.request<{ metrics: DashboardMetricsDTO }>('/api/dashboard/metrics'),
    ]);
    setInstances(instRes.instances);
    setMetrics(metricsRes.metrics);

    if (user.role !== 'viewer') {
      try {
        const diagRes = await api.request<{ diagnostics: DiagnosticsDTO }>('/api/operations/diagnostics');
        setDiagnostics(diagRes.diagnostics);
      } catch {
        // ignore if restricted
      }
    }
  }, [token, user]);

  const refreshConversations = useCallback(
    async (opts?: { instanceId?: string; search?: string }) => {
      if (!token) return;
      const qs = new URLSearchParams();
      if (opts?.instanceId) qs.set('instanceId', opts.instanceId);
      if (opts?.search) qs.set('search', opts.search);
      const res = await api.request<{ conversations: ConversationDTO[] }>(`/api/conversations?${qs.toString()}`);
      setConversations(res.conversations);
    },
    [token]
  );

  const handleMessagesLoaded = useCallback((conversationId: string, list: MessageDTO[]) => {
    setMessagesByConversation((prev) => ({
      ...prev,
      [conversationId]: list,
    }));
  }, []);

  useEffect(() => {
    if (!token || !user) return;
    setLoadingInitial(true);
    Promise.all([refreshInstancesAndMetrics(), refreshConversations()])
      .catch(() => undefined)
      .finally(() => setLoadingInitial(false));
  }, [token, user, refreshInstancesAndMetrics, refreshConversations]);

  // Real-time WebSocket connection
  useEffect(() => {
    if (!token) return;
    let disposed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const connect = () => {
      if (disposed) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'auth', token }));
      };

      ws.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data) as WSEventPayload;
          if (payload.type === 'ws:ready') {
            attempt = 0;
            setWsConnected(true);
            void refreshInstancesAndMetrics();
            void refreshConversations();
            return;
          }

          if (payload.type === 'instance:updated') {
            setInstances((prev) => {
              const exists = prev.some((i) => i.id === payload.instance.id);
              return exists
                ? prev.map((i) => (i.id === payload.instance.id ? payload.instance : i))
                : [payload.instance, ...prev];
            });
            void api
              .request<{ metrics: DashboardMetricsDTO }>('/api/dashboard/metrics')
              .then((r) => setMetrics(r.metrics))
              .catch(() => undefined);
            return;
          }

          if (payload.type === 'instance:qr') {
            setInstances((prev) =>
              prev.map((i) =>
                i.id === payload.instanceId
                  ? { ...i, status: 'qr_ready', healthStatus: 'pairing', qrCodeDataUrl: payload.qrCodeDataUrl }
                  : i
              )
            );
            return;
          }

          if (payload.type === 'conversation:updated') {
            setConversations((prev) => {
              const exists = prev.some((c) => c.id === payload.conversation.id);
              const next = exists
                ? prev.map((c) => (c.id === payload.conversation.id ? payload.conversation : c))
                : [payload.conversation, ...prev];
              return [...next].sort((a, b) => (b.lastMessageAt || b.updatedAt).localeCompare(a.lastMessageAt || a.updatedAt));
            });
            return;
          }

          if (payload.type === 'message:upsert') {
            setConversations((prev) => {
              const exists = prev.some((c) => c.id === payload.conversation.id);
              const next = exists
                ? prev.map((c) => (c.id === payload.conversation.id ? payload.conversation : c))
                : [payload.conversation, ...prev];
              return [...next].sort((a, b) => (b.lastMessageAt || b.updatedAt).localeCompare(a.lastMessageAt || a.updatedAt));
            });

            setMessagesByConversation((prev) => {
              const existing = prev[payload.message.conversationId] ?? [];
              if (existing.some((m) => m.id === payload.message.id)) {
                return prev;
              }
              return {
                ...prev,
                [payload.message.conversationId]: [...existing, payload.message],
              };
            });

            void api
              .request<{ metrics: DashboardMetricsDTO }>('/api/dashboard/metrics')
              .then((r) => setMetrics(r.metrics))
              .catch(() => undefined);
            return;
          }

          if (payload.type === 'message:status') {
            setMessagesByConversation((prev) => {
              const list = prev[payload.conversationId];
              if (!list) return prev;
              return {
                ...prev,
                [payload.conversationId]: list.map((m) =>
                  m.id === payload.messageId
                    ? { ...m, status: payload.status, failureReason: payload.failureReason }
                    : m
                ),
              };
            });
          }
        } catch {
          // ignore malformed event
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (disposed) return;
        attempt += 1;
        const delay = Math.min(1000 * Math.pow(2, attempt - 1), 15000);
        reconnectTimer = setTimeout(connect, delay);
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
      wsRef.current = null;
      setWsConnected(false);
    };
  }, [token, refreshInstancesAndMetrics, refreshConversations]);

  const handleAuthenticated = (authedUser: UserDTO, newToken: string) => {
    api.setToken(newToken);
    setBootstrapRequired(false);
    setUser(authedUser);
    setToken(newToken);
  };

  const handleLogout = async () => {
    try {
      await api.request('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    api.setToken(null);
    setToken(null);
    setUser(null);
    setInstances([]);
    setConversations([]);
    setMessagesByConversation({});
    setSelectedConversationId(null);
    setMetrics(null);
    setDiagnostics(null);
  };

  if (checkingAuth) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 text-xs text-slate-500">
        Inicializando WA Connect...
      </div>
    );
  }

  if (!user || !token) {
    return (
      <AuthGate
        bootstrapRequired={bootstrapRequired}
        dark={dark}
        onToggleTheme={() => setDark((d) => !d)}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  const currentNavLabel = NAV_ITEMS.find((n) => n.id === activeTab)?.label ?? 'Visão geral';
  const totalUnread = conversations.reduce((acc, c) => acc + c.unreadCount, 0);

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Compact Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 w-60 bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 flex flex-col transition-transform duration-150 lg:static lg:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-14 px-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-md bg-emerald-600 flex items-center justify-center text-white shrink-0">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
              </svg>
            </div>
            <span className="font-display font-semibold text-sm tracking-tight whitespace-nowrap">WA Connect</span>
          </div>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            aria-label="Fechar menu"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <nav className="flex-1 p-3 space-y-1" aria-label="Navegação principal">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveTab(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`w-full flex items-center justify-between px-3 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-400'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </span>
                {item.id === 'conversations' && totalUnread > 0 && (
                  <span className="font-mono text-xs tabular-nums text-emerald-700 dark:text-emerald-400">
                    {totalUnread}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
          <div className="px-3 py-2">
            <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">{user.name}</div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              {user.email} · {user.role}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setDark((d) => !d)}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              {dark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              <span>{dark ? 'Claro' : 'Escuro'}</span>
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 hover:bg-red-50 dark:hover:bg-red-950/40 text-red-600 dark:text-red-400 cursor-pointer"
              title="Encerrar sessão"
              aria-label="Sair"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-14 px-4 sm:px-6 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              aria-label="Abrir menu"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="text-sm font-medium text-slate-600 dark:text-slate-400 truncate">
              <span>WA Connect</span>
              <span className="mx-2 text-slate-300 dark:text-slate-700">/</span>
              <span className="text-slate-900 dark:text-slate-100 font-semibold">{currentNavLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            <span className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
              <span
                className={`w-2 h-2 rounded-full ${wsConnected ? 'bg-emerald-500' : 'bg-amber-500'}`}
                aria-hidden="true"
              />
              <span>{wsConnected ? 'Tempo real ativo' : 'Reconectando'}</span>
            </span>

            {activeTab !== 'instances' && user.role !== 'viewer' && (
              <button
                type="button"
                onClick={() => setActiveTab('instances')}
                className="px-3.5 py-1.5 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Gerenciar instâncias
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto">
          {activeTab === 'overview' && (
            <OverviewView
              metrics={metrics}
              diagnostics={diagnostics}
              instances={instances}
              loading={loadingInitial}
              onNavigate={(t) => setActiveTab(t)}
            />
          )}

          {activeTab === 'conversations' && (
            <ConversationsView
              instances={instances}
              conversations={conversations}
              selectedConversationId={selectedConversationId}
              onSelectConversation={setSelectedConversationId}
              onConversationsRefresh={refreshConversations}
              messagesByConversation={messagesByConversation}
              onMessagesLoaded={handleMessagesLoaded}
              currentUser={user}
            />
          )}

          {activeTab === 'instances' && (
            <InstancesView
              instances={instances}
              currentUser={user}
              onRefresh={refreshInstancesAndMetrics}
            />
          )}

          {activeTab === 'contacts' && (
            <ContactsView
              instances={instances}
              currentUser={user}
              onOpenConversation={(convId) => {
                setSelectedConversationId(convId);
                setActiveTab('conversations');
                void refreshConversations();
              }}
            />
          )}

          {activeTab === 'reports' && <ReportsView />}

          {activeTab === 'settings' && <SettingsView currentUser={user} instances={instances} />}
        </main>
      </div>
    </div>
  );
}
