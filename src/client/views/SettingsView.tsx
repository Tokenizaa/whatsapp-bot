import { useEffect, useState, type FormEvent } from 'react';
import { Download, HardDrive, Plus } from 'lucide-react';
import type {
  AuditLogDTO,
  DiagnosticsDTO,
  InstanceDTO,
  SystemLogDTO,
  UserDTO,
  UserRole,
} from '../../shared/types.ts';
import { api } from '../api.ts';

interface SettingsViewProps {
  currentUser: UserDTO;
  instances: InstanceDTO[];
}

interface BackupItem {
  filename: string;
  sizeBytes: number;
  createdAt: string;
}

export function SettingsView({ currentUser, instances }: SettingsViewProps) {
  const isAdmin = currentUser.role === 'admin';
  const [subTab, setSubTab] = useState<'general' | 'users' | 'diagnostics' | 'logs'>('general');

  // General Settings
  const [settings, setSettings] = useState({
    workspaceName: 'WA Connect',
    autoReconnect: true,
    maxMediaMb: 16,
    retentionDays: 90,
  });
  const [savingSettings, setSavingSettings] = useState(false);

  // Users
  const [users, setUsers] = useState<UserDTO[]>([]);
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [newUserRole, setNewUserRole] = useState<UserRole>('operator');

  // Diagnostics & Backups
  const [diagnostics, setDiagnostics] = useState<DiagnosticsDTO | null>(null);
  const [backups, setBackups] = useState<BackupItem[]>([]);
  const [creatingBackup, setCreatingBackup] = useState(false);

  // Logs & Audit
  const [systemLogs, setSystemLogs] = useState<SystemLogDTO[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogDTO[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Instance access
  const [selectedInstanceForAccess, setSelectedInstanceForAccess] = useState<string>(instances[0]?.id || '');
  const [members, setMembers] = useState<Array<{ userId: string; name: string; email: string; role: UserRole; permission: 'operate' | 'view' }>>([]);
  const [assignUserId, setAssignUserId] = useState('');
  const [assignPermission, setAssignPermission] = useState<'operate' | 'view'>('operate');

  const loadData = async () => {
    setError(null);
    try {
      const sRes = await api.request<{ settings: typeof settings }>('/api/settings');
      setSettings(sRes.settings);

      if (isAdmin) {
        const uRes = await api.request<{ users: UserDTO[] }>('/api/users');
        setUsers(uRes.users);
        const bRes = await api.request<{ backups: BackupItem[] }>('/api/operations/backups');
        setBackups(bRes.backups);
        const aRes = await api.request<{ auditLogs: AuditLogDTO[] }>('/api/operations/audit');
        setAuditLogs(aRes.auditLogs);
      }

      if (currentUser.role !== 'viewer') {
        const dRes = await api.request<{ diagnostics: DiagnosticsDTO }>('/api/operations/diagnostics');
        setDiagnostics(dRes.diagnostics);
        const lRes = await api.request<{ logs: SystemLogDTO[] }>('/api/operations/logs');
        setSystemLogs(lRes.logs);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar configurações.');
    }
  };

  useEffect(() => {
    void loadData();
  }, [subTab]);

  useEffect(() => {
    if (isAdmin && selectedInstanceForAccess) {
      api
        .request<{ members: typeof members }>(`/api/instances/${selectedInstanceForAccess}/members`)
        .then((res) => setMembers(res.members))
        .catch(() => setMembers([]));
    }
  }, [selectedInstanceForAccess, isAdmin]);

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    setFeedback(null);
    setError(null);
    try {
      const res = await api.request<{ settings: typeof settings }>('/api/settings', {
        method: 'PUT',
        body: JSON.stringify(settings),
      });
      setSettings(res.settings);
      setFeedback('Configurações atualizadas.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar configurações.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleCreateUser = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      await api.request('/api/users', {
        method: 'POST',
        body: JSON.stringify({
          name: newUserName,
          email: newUserEmail,
          password: newUserPassword,
          role: newUserRole,
        }),
      });
      setNewUserName('');
      setNewUserEmail('');
      setNewUserPassword('');
      setFeedback('Usuário criado com sucesso.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar usuário.');
    }
  };

  const handleToggleUserActive = async (u: UserDTO) => {
    setError(null);
    try {
      await api.request(`/api/users/${u.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ active: !u.active }),
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar usuário.');
    }
  };

  const handleAssignMember = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedInstanceForAccess || !assignUserId) return;
    setError(null);
    try {
      const res = await api.request<{ members: typeof members }>(`/api/instances/${selectedInstanceForAccess}/members`, {
        method: 'POST',
        body: JSON.stringify({ userId: assignUserId, permission: assignPermission }),
      });
      setMembers(res.members);
      setFeedback('Permissão de instância atualizada.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atribuir permissão.');
    }
  };

  const handleRemoveMember = async (userId: string) => {
    if (!selectedInstanceForAccess) return;
    const res = await api.request<{ members: typeof members }>(`/api/instances/${selectedInstanceForAccess}/members`, {
      method: 'POST',
      body: JSON.stringify({ userId, permission: 'remove' }),
    });
    setMembers(res.members);
  };

  const handleCreateBackup = async () => {
    setCreatingBackup(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await api.request<{ backup: BackupItem }>('/api/operations/backups', { method: 'POST' });
      setFeedback(`Backup gerado: ${res.backup.filename}`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar backup.');
    } finally {
      setCreatingBackup(false);
    }
  };

  const handleDownloadBackup = async (filename: string) => {
    try {
      const url = await api.fetchBlobUrl(`/api/operations/backups/${encodeURIComponent(filename)}`);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao baixar backup.');
    }
  };

  return (
    <div className="space-y-6">
      {/* Segmented Sub-navigation */}
      <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 dark:bg-slate-800/70 rounded-lg">
        <button
          type="button"
          onClick={() => setSubTab('general')}
          className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
            subTab === 'general' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm' : 'text-slate-600 dark:text-slate-400'
          }`}
        >
          Geral
        </button>
        {isAdmin && (
          <button
            type="button"
            onClick={() => setSubTab('users')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
              subTab === 'users' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm' : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            Usuários e Acesso
          </button>
        )}
        {currentUser.role !== 'viewer' && (
          <>
            <button
              type="button"
              onClick={() => setSubTab('diagnostics')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                subTab === 'diagnostics' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm' : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Diagnóstico e Backups
            </button>
            <button
              type="button"
              onClick={() => setSubTab('logs')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                subTab === 'logs' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm' : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Logs e Auditoria
            </button>
          </>
        )}
      </div>

      {feedback && (
        <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-700 dark:text-emerald-300">
          {feedback}
        </div>
      )}
      {error && (
        <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {subTab === 'general' && (
        <form
          onSubmit={handleSaveSettings}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 max-w-2xl space-y-5"
        >
          <div>
            <h2 className="text-base font-semibold">Parâmetros do Workspace</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Políticas operacionais aplicadas às sessões Baileys e retenção histórica.
            </p>
          </div>
          <div>
            <label className="block text-xs font-medium mb-1.5">Nome do Workspace</label>
            <input
              type="text"
              disabled={!isAdmin}
              value={settings.workspaceName}
              onChange={(e) => setSettings({ ...settings, workspaceName: e.target.value })}
              className="w-full px-3.5 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 disabled:opacity-60"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium mb-1.5">Limite de anexo (MB)</label>
              <input
                type="number"
                min={1}
                max={50}
                disabled={!isAdmin}
                value={settings.maxMediaMb}
                onChange={(e) => setSettings({ ...settings, maxMediaMb: Number(e.target.value) })}
                className="w-full px-3.5 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono tabular-nums disabled:opacity-60"
              />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1.5">Retenção de logs (dias)</label>
              <input
                type="number"
                min={7}
                max={3650}
                disabled={!isAdmin}
                value={settings.retentionDays}
                onChange={(e) => setSettings({ ...settings, retentionDays: Number(e.target.value) })}
                className="w-full px-3.5 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono tabular-nums disabled:opacity-60"
              />
            </div>
          </div>
          <label className="flex items-center gap-2.5 text-sm cursor-pointer">
            <input
              type="checkbox"
              disabled={!isAdmin}
              checked={settings.autoReconnect}
              onChange={(e) => setSettings({ ...settings, autoReconnect: e.target.checked })}
              className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-600"
            />
            <span>Recuperar sessões conectadas automaticamente ao reiniciar servidor</span>
          </label>
          {isAdmin && (
            <button
              type="submit"
              disabled={savingSettings}
              className="px-4 py-2 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer"
            >
              {savingSettings ? 'Salvando...' : 'Salvar configurações'}
            </button>
          )}
        </form>
      )}

      {subTab === 'users' && isAdmin && (
        <div className="space-y-6">
          <form
            onSubmit={handleCreateUser}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end"
          >
            <div>
              <label className="block text-xs font-medium mb-1">Nome</label>
              <input
                type="text"
                required
                value={newUserName}
                onChange={(e) => setNewUserName(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">E-mail</label>
              <input
                type="email"
                required
                value={newUserEmail}
                onChange={(e) => setNewUserEmail(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Senha inicial</label>
              <input
                type="password"
                required
                minLength={8}
                value={newUserPassword}
                onChange={(e) => setNewUserPassword(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Função</label>
              <select
                value={newUserRole}
                onChange={(e) => setNewUserRole(e.target.value as UserRole)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              >
                <option value="operator">Operador</option>
                <option value="viewer">Observador</option>
                <option value="admin">Administrador</option>
              </select>
            </div>
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Criar usuário</span>
            </button>
          </form>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                  <th className="py-3 px-5 font-medium">Usuário</th>
                  <th className="py-3 px-4 font-medium">E-mail</th>
                  <th className="py-3 px-4 font-medium">Função</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                  <th className="py-3 px-5 font-medium text-right">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-sm">
                {users.map((u) => (
                  <tr key={u.id}>
                    <td className="py-3 px-5 font-medium">{u.name}</td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-500">{u.email}</td>
                    <td className="py-3 px-4 text-xs font-medium">{u.role}</td>
                    <td className="py-3 px-4 text-xs">{u.active ? 'Ativo' : 'Desativado'}</td>
                    <td className="py-3 px-5 text-right">
                      {u.id !== currentUser.id && (
                        <button
                          type="button"
                          onClick={() => handleToggleUserActive(u)}
                          className="px-2.5 py-1 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          {u.active ? 'Desativar' : 'Reativar'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {instances.length > 0 && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
              <h3 className="text-sm font-semibold">Isolamento de acesso por instância</h3>
              <form onSubmit={handleAssignMember} className="flex flex-col sm:flex-row gap-3">
                <select
                  value={selectedInstanceForAccess}
                  onChange={(e) => setSelectedInstanceForAccess(e.target.value)}
                  className="px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                >
                  {instances.map((i) => (
                    <option key={i.id} value={i.id}>{i.name}</option>
                  ))}
                </select>
                <select
                  value={assignUserId}
                  onChange={(e) => setAssignUserId(e.target.value)}
                  className="flex-1 px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                >
                  <option value="">Selecionar usuário...</option>
                  {users.filter((u) => u.role !== 'admin').map((u) => (
                    <option key={u.id} value={u.id}>{u.name} ({u.email})</option>
                  ))}
                </select>
                <select
                  value={assignPermission}
                  onChange={(e) => setAssignPermission(e.target.value as 'operate' | 'view')}
                  className="px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                >
                  <option value="operate">Operar (enviar e gerenciar)</option>
                  <option value="view">Somente leitura</option>
                </select>
                <button type="submit" className="px-4 py-2 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer">
                  Atribuir
                </button>
              </form>

              {members.length > 0 && (
                <div className="divide-y divide-slate-200 dark:divide-slate-800 border-t border-slate-200 dark:border-slate-800 pt-2">
                  {members.map((m) => (
                    <div key={m.userId} className="py-2 flex items-center justify-between text-xs">
                      <span>{m.name} · {m.email} · {m.permission}</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveMember(m.userId)}
                        className="text-red-600 hover:underline cursor-pointer"
                      >
                        Remover
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {subTab === 'diagnostics' && (
        <div className="space-y-6">
          {diagnostics && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
                <div className="text-xs text-slate-500">Tempo ativo</div>
                <div className="mt-1 font-mono text-lg font-semibold tabular-nums">{diagnostics.uptimeSec}s</div>
              </div>
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
                <div className="text-xs text-slate-500">Memória RSS / Heap</div>
                <div className="mt-1 font-mono text-lg font-semibold tabular-nums">
                  {diagnostics.memoryRssMb} / {diagnostics.memoryHeapUsedMb} MB
                </div>
              </div>
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
                <div className="text-xs text-slate-500">Sockets Baileys / WS</div>
                <div className="mt-1 font-mono text-lg font-semibold tabular-nums">
                  {diagnostics.activeSocketsCount} WA · {diagnostics.wsClientsCount} Web
                </div>
              </div>
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
                <div className="text-xs text-slate-500">Banco SQLite / Sessões</div>
                <div className="mt-1 font-mono text-lg font-semibold tabular-nums">
                  {Math.round(diagnostics.databaseSizeBytes / 1024)} KB · {diagnostics.sessionsCount} sessões
                </div>
              </div>
            </div>
          )}

          {isAdmin && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold">Backups do banco relacional</h3>
                  <p className="text-xs text-slate-500 mt-0.5">Cópias consistentes geradas online via SQLite Backup API</p>
                </div>
                <button
                  type="button"
                  onClick={handleCreateBackup}
                  disabled={creatingBackup}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer"
                >
                  <HardDrive className="w-3.5 h-3.5" />
                  <span>{creatingBackup ? 'Gerando...' : 'Gerar backup agora'}</span>
                </button>
              </div>
              {backups.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">Nenhum backup gerado ainda.</div>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-slate-800">
                  {backups.map((b) => (
                    <div key={b.filename} className="px-5 py-3 flex items-center justify-between text-xs">
                      <div>
                        <div className="font-mono font-medium">{b.filename}</div>
                        <div className="text-slate-500 mt-0.5 tabular-nums">
                          {Math.round(b.sizeBytes / 1024)} KB · {new Date(b.createdAt).toLocaleString('pt-BR')}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDownloadBackup(b.filename)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Baixar</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {subTab === 'logs' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-sm font-semibold">Logs operacionais do sistema</h3>
            </div>
            <div className="max-h-96 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800 font-mono text-xs">
              {systemLogs.length === 0 ? (
                <div className="p-6 text-slate-500">Sem logs registrados.</div>
              ) : (
                systemLogs.map((l) => (
                  <div key={l.id} className="px-4 py-2.5 space-y-0.5">
                    <div className="flex items-center justify-between text-slate-400">
                      <span>{l.domain} · {l.level}</span>
                      <span className="tabular-nums">{new Date(l.createdAt).toLocaleTimeString('pt-BR')}</span>
                    </div>
                    <div className="text-slate-700 dark:text-slate-300">{l.message}</div>
                  </div>
                ))
              )}
            </div>
          </div>

          {isAdmin && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
                <h3 className="text-sm font-semibold">Trilha de auditoria e segurança</h3>
              </div>
              <div className="max-h-96 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800 font-mono text-xs">
                {auditLogs.length === 0 ? (
                  <div className="p-6 text-slate-500">Sem eventos de auditoria.</div>
                ) : (
                  auditLogs.map((a) => (
                    <div key={a.id} className="px-4 py-2.5 space-y-0.5">
                      <div className="flex items-center justify-between text-slate-400">
                        <span>{a.action}</span>
                        <span className="tabular-nums">{new Date(a.createdAt).toLocaleString('pt-BR')}</span>
                      </div>
                      <div className="text-slate-700 dark:text-slate-300">
                        {a.actorEmail || 'sistema'} · {a.resourceType} {a.resourceId ? `(${a.resourceId.slice(0, 8)})` : ''}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
